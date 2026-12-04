import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { stripe } from '@server/stripe';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { SubscriptionCreditsService } from '@server/services/SubscriptionCredits';
import { serverEnv } from '@shared/config/env';
import { getPlanForPriceId, assertKnownPriceId } from '@shared/config/stripe';
import { getBasePriceIdByPlanKey } from '@shared/config/pricing-regions';
import { verifyApiAuth } from '@/lib/middleware/auth';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import {
  changeD1Subscription,
  D1PlanChangeConflict,
} from '@server/cloudflare/subscription-plan-change';

// SECURITY FIX: Zod schema for request body validation
const subscriptionChangeSchema = z.object({
  targetPriceId: z.string().min(1, 'targetPriceId is required'),
});

type ISubscriptionChangeRequest = z.infer<typeof subscriptionChangeSchema>;

export async function POST(request: NextRequest) {
  return handleSubscriptionChange(request);
}

/** Internal-only entry point for the retention flow's Stripe idempotency key. */
export async function postRetentionSubscriptionChange(
  request: NextRequest,
  retentionIdempotencyKey: string
) {
  return handleSubscriptionChange(request, retentionIdempotencyKey);
}

async function handleSubscriptionChange(
  request: NextRequest,
  internalRetentionIdempotencyKey?: string
) {
  try {
    // 1. Authenticate user
    const database = configuredApplicationDatabase('SUBSCRIPTION_PLAN_CHANGE_ON_D1');
    const auth = database ? await verifyApiAuth(request) : null;
    if (auth && 'error' in auth) return auth.error;
    const authHeader = request.headers.get('authorization');
    if (!auth && !authHeader) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing authorization header',
          },
        },
        { status: 401 }
      );
    }

    const {
      data: { user },
      error: authError,
    } = auth
      ? { data: auth, error: null }
      : await supabaseAdmin.auth.getUser(authHeader!.replace('Bearer ', ''));

    if (authError || !user) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid authentication token',
          },
        },
        { status: 401 }
      );
    }

    // 2. Parse and validate request body with Zod schema
    let body: ISubscriptionChangeRequest;
    try {
      const text = await request.text();
      const parsed = JSON.parse(text);
      // SECURITY FIX: Validate with Zod schema
      const validationResult = subscriptionChangeSchema.safeParse(parsed);
      if (!validationResult.success) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Invalid request body',
              details: validationResult.error.errors,
            },
          },
          { status: 400 }
        );
      }
      body = validationResult.data;
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'INVALID_JSON',
            message: 'Invalid JSON in request body',
          },
        },
        { status: 400 }
      );
    }

    // 3. Validate target price ID using unified resolver
    let targetPlan = null;
    let resolvedTarget = null;

    try {
      resolvedTarget = assertKnownPriceId(body.targetPriceId);
      if (resolvedTarget.type !== 'plan') {
        throw new Error(`Price ID ${body.targetPriceId} is not a subscription plan`);
      }
      // Still get legacy plan format for compatibility with existing code
      targetPlan = getPlanForPriceId(body.targetPriceId);
    } catch (error) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'INVALID_PRICE_ID',
            message: error instanceof Error ? error.message : 'Invalid or unsupported price ID',
          },
        },
        { status: 400 }
      );
    }

    // At this point, targetPlan is guaranteed to be non-null due to validation above
    if (!targetPlan) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to resolve target plan after validation',
          },
        },
        { status: 500 }
      );
    }

    if (database) {
      try {
        const data = await changeD1Subscription(database, user.id, targetPlan, body.targetPriceId);
        return NextResponse.json({ success: true, data });
      } catch (error) {
        if (!(error instanceof D1PlanChangeConflict)) throw error;
        return NextResponse.json(
          { success: false, error: { code: error.code, message: error.message } },
          { status: error.status }
        );
      }
    }

    // 4. Get user's current subscription
    const { data: currentSubscription, error: subError } = await supabaseAdmin
      .from('subscriptions')
      .select('*')
      .eq('user_id', user.id)
      .in('status', ['active', 'trialing'])
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    // 5. Check if this is actually a change
    if (!subError && currentSubscription && currentSubscription.price_id === body.targetPriceId) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'SAME_PLAN',
            message: 'Target plan is the same as current plan',
          },
        },
        { status: 400 }
      );
    }

    // 6. Get user's Stripe customer ID and subscription tier
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select(
        'stripe_customer_id, subscription_tier, subscription_credits_balance, purchased_credits_balance'
      )
      .eq('id', user.id)
      .single();

    if (profileError || !profile?.stripe_customer_id) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'STRIPE_CUSTOMER_NOT_FOUND',
            message: 'User has no Stripe customer ID',
          },
        },
        { status: 400 }
      );
    }

    // 7. Handle subscription change
    if (subError || !currentSubscription) {
      // No current subscription - create new one
      // This should go through the regular checkout flow instead
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'NO_ACTIVE_SUBSCRIPTION',
            message: 'No active subscription found. Use checkout endpoint instead.',
          },
        },
        { status: 400 }
      );
    }

    // Get current plan metadata for logging using unified resolver
    let currentPlan = null;
    let resolvedCurrent = null;
    let currentPlanCredits = 0;

    if (currentSubscription.price_id) {
      try {
        resolvedCurrent = assertKnownPriceId(currentSubscription.price_id);
        if (resolvedCurrent.type !== 'plan') {
          console.warn(
            '[PLAN_CHANGE] Current subscription price ID is not a plan:',
            currentSubscription.price_id
          );
        } else {
          // Still get legacy plan format for compatibility
          currentPlan = getPlanForPriceId(currentSubscription.price_id);
        }
      } catch (error) {
        console.error('[PLAN_CHANGE] Error resolving current plan:', {
          error: error instanceof Error ? error.message : error,
          priceId: currentSubscription.price_id,
        });
      }
    }

    currentPlanCredits =
      (resolvedCurrent?.type === 'plan' ? resolvedCurrent.credits : undefined) ??
      currentPlan?.creditsPerMonth ??
      0;

    if ((!currentPlan || resolvedCurrent?.type !== 'plan') && profile.subscription_tier) {
      const canonicalCurrentPriceId = getBasePriceIdByPlanKey(profile.subscription_tier);

      if (canonicalCurrentPriceId) {
        const existingPriceId = currentSubscription.price_id;
        currentPlan = getPlanForPriceId(canonicalCurrentPriceId);
        currentSubscription.price_id = canonicalCurrentPriceId;
        currentPlanCredits = currentPlan?.creditsPerMonth ?? 0;

        const { error: canonicalizeError } = await supabaseAdmin
          .from('subscriptions')
          .update({
            price_id: canonicalCurrentPriceId,
            updated_at: new Date().toISOString(),
          })
          .eq('id', currentSubscription.id);

        if (canonicalizeError) {
          console.error('[PLAN_CHANGE_CANONICALIZE_PRICE_ERROR]', {
            subscriptionId: currentSubscription.id,
            userId: user.id,
            existingPriceId,
            canonicalCurrentPriceId,
            error: canonicalizeError,
          });
        } else {
          console.log('[PLAN_CHANGE_CANONICALIZE_PRICE]', {
            subscriptionId: currentSubscription.id,
            userId: user.id,
            existingPriceId,
            canonicalCurrentPriceId,
            subscriptionTier: profile.subscription_tier,
          });
        }
      }
    }

    if (currentSubscription.price_id === body.targetPriceId) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'SAME_PLAN',
            message: 'Target plan is the same as current plan',
          },
        },
        { status: 400 }
      );
    }

    console.log('[PLAN_CHANGE_START]', {
      userId: user.id,
      subscriptionId: currentSubscription.id,
      currentPriceId: currentSubscription.price_id,
      currentPlan: currentPlan?.name,
      targetPriceId: body.targetPriceId,
      targetPlan: targetPlan.name,
      timestamp: new Date().toISOString(),
    });

    const retentionIdempotencyKey = internalRetentionIdempotencyKey;
    let retentionScheduleIdForCleanup: string | null = null;
    let retentionScheduleCommitted = false;

    // Existing subscription - modify it
    try {
      // Check if we're in test mode
      if (serverEnv.STRIPE_SECRET_KEY?.includes('dummy_key') || serverEnv.ENV === 'test') {
        // Mock subscription change for testing
        console.log(
          `[TEST MODE] Would change subscription ${currentSubscription.id} from ${currentPlan?.name || 'Unknown'} to ${targetPlan.name}`
        );

        // Update local database to simulate the change
        await supabaseAdmin
          .from('subscriptions')
          .update({
            price_id: body.targetPriceId,
            updated_at: new Date().toISOString(),
          })
          .eq('id', currentSubscription.id);

        // Update profile subscription tier
        // IMPORTANT: Use plan.key (e.g., 'pro') not plan.name (e.g., 'Professional')
        await supabaseAdmin
          .from('profiles')
          .update({
            subscription_tier: targetPlan.key,
          })
          .eq('id', user.id);

        // Note: Credit adjustment for plan changes happens in the webhook handler
        // when customer.subscription.updated event is received from Stripe.
        // Upgrades receive additional credits immediately, downgrades retain existing credits.

        return NextResponse.json({
          success: true,
          data: {
            subscription_id: currentSubscription.id,
            status: 'active',
            new_price_id: body.targetPriceId,
            effective_immediately: true,
            mock: true,
          },
        });
      }

      // CRITICAL-5 FIX: Fetch fresh subscription data immediately before update
      // This prevents using stale item IDs if subscription was modified in Stripe Portal
      const latestSubscription = await stripe.subscriptions.retrieve(currentSubscription.id);

      // Log full subscription object for debugging period fields
      console.log('[PLAN_CHANGE_STRIPE_FETCH]', {
        subscriptionId: currentSubscription.id,
        latestPriceId: latestSubscription.items.data[0]?.price.id,
        expectedPriceId: currentSubscription.price_id,
        billing_cycle_anchor: latestSubscription.billing_cycle_anchor,
        start_date: latestSubscription.start_date,
        created: latestSubscription.created,
        // Check if period info is nested or named differently
        rawSubscription: JSON.stringify(latestSubscription).slice(0, 500),
      });

      // Sync database with Stripe if price_id is out of sync
      const latestPriceId = latestSubscription.items.data[0]?.price.id;
      if (latestPriceId !== currentSubscription.price_id) {
        console.log(
          `[PLAN_CHANGE] Syncing price_id - DB had: ${currentSubscription.price_id}, Stripe has: ${latestPriceId}`
        );
        // Defer the local sync for retention downgrades until the schedule is fully committed.
        if (!retentionIdempotencyKey) {
          await supabaseAdmin
            .from('subscriptions')
            .update({ price_id: latestPriceId })
            .eq('id', currentSubscription.id);
        }
        currentSubscription.price_id = latestPriceId;
      }

      // Use the freshly observed Stripe price for downgrade classification. The
      // profile tier can lag behind a portal change or a webhook.
      try {
        const latestResolved = latestPriceId ? assertKnownPriceId(latestPriceId) : null;
        const latestPlan = latestPriceId ? getPlanForPriceId(latestPriceId) : null;
        if (!currentPlan && latestPlan) currentPlan = latestPlan;
        currentPlanCredits =
          (latestResolved?.type === 'plan' ? latestResolved.credits : undefined) ??
          latestPlan?.creditsPerMonth ??
          currentPlanCredits;
      } catch (error) {
        console.warn('[PLAN_CHANGE] Unable to resolve latest Stripe price for classification', {
          priceId: latestPriceId,
          error: error instanceof Error ? error.message : error,
        });
      }
      const isDowngradeChange = currentPlanCredits > targetPlan.creditsPerMonth;

      console.log('[PLAN_CHANGE] Downgrade check:', {
        currentTier: currentPlan?.key ?? resolvedCurrent?.key ?? profile.subscription_tier,
        currentTierCredits: currentPlanCredits,
        targetPlan: targetPlan.name,
        targetCredits: targetPlan.creditsPerMonth,
        isDowngrade: isDowngradeChange,
      });

      console.log('[PLAN_CHANGE_STRIPE_UPDATE]', {
        subscriptionId: currentSubscription.id,
        itemId: latestSubscription.items.data[0]?.id,
        oldPriceId: latestSubscription.items.data[0]?.price.id,
        newPriceId: body.targetPriceId,
        isDowngrade: isDowngradeChange,
      });

      // Access period timestamps from latestSubscription
      // Note: In newer Stripe API versions, these fields may not be in the SDK types
      // Cast to unknown to access them, with fallback calculation below
      const latestSubUnknown = latestSubscription as unknown as {
        current_period_start?: number;
        current_period_end?: number;
      };
      let periodStart = latestSubUnknown.current_period_start;
      let periodEnd = latestSubUnknown.current_period_end;

      // Fallback: Calculate period from billing_cycle_anchor if direct fields not available
      if (!periodEnd && latestSubscription.billing_cycle_anchor) {
        const anchor = latestSubscription.billing_cycle_anchor;
        const now = Math.floor(Date.now() / 1000);
        // Calculate how many billing cycles have passed
        const interval = latestSubscription.items.data[0]?.price?.recurring?.interval;
        const intervalCount =
          latestSubscription.items.data[0]?.price?.recurring?.interval_count || 1;

        let secondsPerInterval = 30 * 24 * 60 * 60; // Default to ~monthly
        if (interval === 'year') secondsPerInterval = 365 * 24 * 60 * 60;
        else if (interval === 'week') secondsPerInterval = 7 * 24 * 60 * 60;
        else if (interval === 'day') secondsPerInterval = 24 * 60 * 60;

        const totalSeconds = secondsPerInterval * intervalCount;
        const cyclesPassed = Math.floor((now - anchor) / totalSeconds);
        periodStart = anchor + cyclesPassed * totalSeconds;
        periodEnd = periodStart + totalSeconds;

        console.log('[PLAN_CHANGE_PERIOD_CALCULATED]', {
          billing_cycle_anchor: anchor,
          interval,
          intervalCount,
          cyclesPassed,
          periodStart: new Date(periodStart * 1000).toISOString(),
          periodEnd: new Date(periodEnd * 1000).toISOString(),
        });
      }

      if (isDowngradeChange) {
        // DOWNGRADE: Schedule change at end of billing period using Subscription Schedules

        // Validate we have period end timestamp
        if (!periodEnd) {
          console.error('[PLAN_CHANGE_DOWNGRADE_ERROR] Missing period end timestamp');
          return NextResponse.json(
            {
              success: false,
              error: {
                code: 'INVALID_SUBSCRIPTION_STATE',
                message: 'Could not determine billing period end date',
              },
            },
            { status: 500 }
          );
        }

        console.log('[PLAN_CHANGE_DOWNGRADE_SCHEDULED]', {
          userId: user.id,
          subscriptionId: currentSubscription.id,
          periodStart: periodStart ? new Date(periodStart * 1000).toISOString() : 'unknown',
          scheduledFor: new Date(periodEnd * 1000).toISOString(),
        });

        // Check if subscription already has a schedule attached
        let schedule;
        const existingScheduleId = latestSubscription.schedule;

        if (
          retentionIdempotencyKey &&
          existingScheduleId &&
          typeof existingScheduleId === 'string'
        ) {
          schedule = await stripe.subscriptionSchedules.retrieve(existingScheduleId);
          retentionScheduleIdForCleanup = existingScheduleId;
        } else if (existingScheduleId && typeof existingScheduleId === 'string') {
          // Release existing schedule first to avoid "phase already ended" errors
          // This converts the schedule back to a regular subscription
          console.log('[PLAN_CHANGE_RELEASING_EXISTING_SCHEDULE]', {
            scheduleId: existingScheduleId,
          });
          try {
            await stripe.subscriptionSchedules.release(existingScheduleId);
            console.log('[PLAN_CHANGE_SCHEDULE_RELEASED]', { scheduleId: existingScheduleId });
          } catch (releaseError) {
            // Schedule may already be released or in a state where release fails
            // Log and continue - we'll create a new schedule
            console.warn('[PLAN_CHANGE_SCHEDULE_RELEASE_FAILED]', {
              scheduleId: existingScheduleId,
              error: releaseError instanceof Error ? releaseError.message : releaseError,
            });
          }
        }

        if (!schedule) {
          schedule = await stripe.subscriptionSchedules.create(
            { from_subscription: currentSubscription.id },
            retentionIdempotencyKey
              ? { idempotencyKey: `${retentionIdempotencyKey}:create` }
              : undefined
          );
          retentionScheduleIdForCleanup = schedule.id;
        }

        // CRITICAL: Extract the existing phase's start_date - we MUST use this exact value
        // to avoid "cannot modify start_date of current phase" error while also satisfying
        // the "must have at least one phase with start_date to anchor end dates" requirement
        const existingPhaseStartDate = schedule.phases[0]?.start_date;
        if (!existingPhaseStartDate) {
          console.error('[PLAN_CHANGE_ERROR] Schedule created without phase start_date', {
            scheduleId: schedule.id,
            phases: schedule.phases,
          });
          return NextResponse.json(
            {
              success: false,
              error: {
                code: 'SCHEDULE_ERROR',
                message: 'Could not determine schedule phase start date',
              },
            },
            { status: 500 }
          );
        }

        console.log('[PLAN_CHANGE_NEW_SCHEDULE_CREATED]', {
          scheduleId: schedule.id,
          existingPhaseStartDate,
          existingPhaseEndDate: schedule.phases[0]?.end_date,
          targetPeriodEnd: periodEnd,
        });

        // Update the schedule with two phases:
        // 1. Current phase: keep current plan until period end
        // 2. Next phase: switch to new (lower) plan
        // CRITICAL: Use the EXACT same start_date from the existing phase
        schedule = await stripe.subscriptionSchedules.update(
          schedule.id,
          {
            end_behavior: 'release',
            phases: [
              {
                items: [{ price: currentSubscription.price_id!, quantity: 1 }],
                start_date: existingPhaseStartDate,
                end_date: periodEnd,
                proration_behavior: 'none',
              },
              {
                items: [{ price: body.targetPriceId, quantity: 1 }],
                start_date: periodEnd,
                proration_behavior: 'none',
              },
            ],
          },
          retentionIdempotencyKey
            ? { idempotencyKey: `${retentionIdempotencyKey}:update` }
            : undefined
        );

        // Store the scheduled downgrade in our database
        // The subscription keeps current price_id until the schedule executes
        const { data: scheduledState, error: scheduledStateError } = await supabaseAdmin
          .from('subscriptions')
          .update({
            price_id: currentSubscription.price_id,
            scheduled_price_id: body.targetPriceId,
            scheduled_change_date: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', currentSubscription.id)
          .eq('cancel_at_period_end', false)
          .select('id')
          .maybeSingle();
        if (scheduledStateError || !scheduledState) {
          throw new Error(
            scheduledStateError
              ? `Failed to persist scheduled downgrade: ${scheduledStateError.message}`
              : 'Cancellation superseded scheduled downgrade'
          );
        }
        retentionScheduleCommitted = true;

        console.log('[PLAN_CHANGE_DOWNGRADE_COMPLETE]', {
          userId: user.id,
          scheduleId: schedule.id,
          currentPlan: currentPlan?.name,
          scheduledPlan: targetPlan.name,
          effectiveDate: periodEnd ? new Date(periodEnd * 1000).toISOString() : 'unknown',
        });

        return NextResponse.json({
          success: true,
          data: {
            subscription_id: currentSubscription.id,
            schedule_id: schedule.id,
            status: 'scheduled',
            current_price_id: currentSubscription.price_id,
            scheduled_price_id: body.targetPriceId,
            effective_immediately: false,
            effective_date: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
          },
        });
      }

      // UPGRADE: Release any existing Stripe schedule before upgrading
      // Without this, a previously scheduled downgrade would fire at period end
      // and override the upgrade back to the lower plan
      const existingScheduleId = latestSubscription.schedule;
      if (existingScheduleId && typeof existingScheduleId === 'string') {
        console.log('[PLAN_CHANGE_UPGRADE_RELEASING_SCHEDULE]', {
          scheduleId: existingScheduleId,
          reason: 'Releasing scheduled downgrade before applying upgrade',
        });
        try {
          await stripe.subscriptionSchedules.release(existingScheduleId);
          console.log('[PLAN_CHANGE_UPGRADE_SCHEDULE_RELEASED]', {
            scheduleId: existingScheduleId,
          });
        } catch (releaseError) {
          // Schedule may already be released or completed
          console.warn('[PLAN_CHANGE_UPGRADE_SCHEDULE_RELEASE_FAILED]', {
            scheduleId: existingScheduleId,
            error: releaseError instanceof Error ? releaseError.message : releaseError,
          });
        }
      }

      // UPGRADE: Apply immediately with proration
      const updatedSubscription = await stripe.subscriptions.update(currentSubscription.id, {
        items: [
          {
            id: latestSubscription.items.data[0]?.id,
            price: body.targetPriceId,
          },
        ],
        metadata: {
          ...(latestSubscription.metadata ?? {}),
          plan_key: targetPlan.key,
        },
        proration_behavior: 'always_invoice',
        payment_behavior: 'error_if_incomplete',
      });

      // Access updated period timestamps
      const updatedSubUnknown = updatedSubscription as unknown as {
        current_period_start?: number;
        current_period_end?: number;
      };
      const updatedPeriodStart = updatedSubUnknown.current_period_start;
      const updatedPeriodEnd = updatedSubUnknown.current_period_end;
      const previousPriceIdForCredits =
        latestSubscription.items.data[0]?.price.id || currentSubscription.price_id || '';
      const effectivePeriodStart =
        (updatedPeriodStart && new Date(updatedPeriodStart * 1000).toISOString()) ||
        currentSubscription.current_period_start ||
        null;

      // Update local database with new price ID
      const updateData: {
        price_id: string;
        updated_at: string;
        current_period_start?: string;
        current_period_end?: string;
        scheduled_price_id?: null;
        scheduled_change_date?: null;
      } = {
        price_id: body.targetPriceId,
        updated_at: new Date().toISOString(),
        scheduled_price_id: null, // Clear any scheduled changes
        scheduled_change_date: null,
      };

      if (updatedPeriodStart) {
        updateData.current_period_start = new Date(updatedPeriodStart * 1000).toISOString();
      }
      if (updatedPeriodEnd) {
        updateData.current_period_end = new Date(updatedPeriodEnd * 1000).toISOString();
      }

      const { error: subscriptionUpdateError } = await supabaseAdmin
        .from('subscriptions')
        .update(updateData)
        .eq('id', currentSubscription.id);

      if (subscriptionUpdateError) {
        throw new Error(
          `Failed to update local subscription record: ${subscriptionUpdateError.message}`
        );
      }

      // Update profile subscription tier
      // IMPORTANT: Use plan.key (e.g., 'pro') not plan.name (e.g., 'Professional')
      const { error: profileUpdateError } = await supabaseAdmin
        .from('profiles')
        .update({
          subscription_tier: targetPlan.key,
        })
        .eq('id', user.id);

      if (profileUpdateError) {
        throw new Error(
          `Failed to update profile subscription tier: ${profileUpdateError.message}`
        );
      }

      const previousTierCredits = currentPlanCredits;

      if (previousTierCredits > 0 && targetPlan.creditsPerMonth > previousTierCredits) {
        const currentBalance =
          (profile.subscription_credits_balance ?? 0) + (profile.purchased_credits_balance ?? 0);
        const calculation = SubscriptionCreditsService.calculateUpgradeCredits({
          currentBalance,
          previousTierCredits,
          newTierCredits: targetPlan.creditsPerMonth,
        });
        const creditRefId = SubscriptionCreditsService.buildPlanChangeCreditRefId({
          subscriptionId: currentSubscription.id,
          previousPriceId: previousPriceIdForCredits,
          newPriceId: body.targetPriceId,
          periodStart: effectivePeriodStart,
        });

        if (calculation.creditsToAdd > 0) {
          const { data: existingCredit } = await supabaseAdmin
            .from('credit_transactions')
            .select('id')
            .eq('reference_id', creditRefId)
            .limit(1)
            .maybeSingle();

          if (existingCredit) {
            console.log('[PLAN_CHANGE_CREDITS_SKIP]', {
              userId: user.id,
              subscriptionId: currentSubscription.id,
              creditRefId,
              reason: 'Credits already applied for this plan change',
            });
          } else {
            const { error: creditError } = await supabaseAdmin.rpc('add_subscription_credits', {
              target_user_id: user.id,
              amount: calculation.creditsToAdd,
              ref_id: creditRefId,
              description: `Plan upgrade - ${currentPlan?.name || profile.subscription_tier || 'current'} -> ${targetPlan.name} - ${calculation.creditsToAdd} credits`,
            });

            if (creditError) {
              throw new Error(
                `Failed to apply immediate upgrade credits: ${creditError.message || 'unknown error'}`
              );
            }

            console.log('[PLAN_CHANGE_CREDITS_APPLIED]', {
              userId: user.id,
              subscriptionId: currentSubscription.id,
              previousPriceId: previousPriceIdForCredits,
              newPriceId: body.targetPriceId,
              creditsAdded: calculation.creditsToAdd,
              creditRefId,
            });
          }
        }
      }

      // Apply the critical state locally so the user sees the upgrade immediately.
      // The webhook path now acts as an idempotent fallback instead of being the only
      // place where upgrade credits can converge.

      return NextResponse.json({
        success: true,
        data: {
          subscription_id: updatedSubscription.id,
          status: updatedSubscription.status,
          new_price_id: body.targetPriceId,
          effective_immediately: true,
          ...(updatedPeriodStart && {
            current_period_start: new Date(updatedPeriodStart * 1000).toISOString(),
          }),
          ...(updatedPeriodEnd && {
            current_period_end: new Date(updatedPeriodEnd * 1000).toISOString(),
          }),
        },
      });
    } catch (stripeError: unknown) {
      if (retentionIdempotencyKey && retentionScheduleIdForCleanup && !retentionScheduleCommitted) {
        try {
          await stripe.subscriptionSchedules.release(retentionScheduleIdForCleanup);
        } catch (cleanupError) {
          console.error('[RETENTION_SCHEDULE_CLEANUP_FAILED]', cleanupError);
        }
      }
      console.error('Stripe subscription change error:', stripeError);
      const errorMessage = stripeError instanceof Error ? stripeError.message : 'Unknown error';

      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'STRIPE_ERROR',
            message: `Failed to change subscription: ${errorMessage}`,
          },
        },
        { status: 500 }
      );
    }
  } catch (error: unknown) {
    console.error('Subscription change error:', error);
    const errorMessage = error instanceof Error ? error.message : 'An error occurred';

    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: errorMessage,
        },
      },
      { status: 500 }
    );
  }
}
