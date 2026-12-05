import { trackServerEvent } from '@server/analytics';
import { stripe } from '@server/stripe';
import { serverEnv } from '@shared/config/env';
import { resolvePlanOrPack, assertKnownPriceId } from '@shared/config/stripe';
import { getTrialConfig } from '@shared/config/subscription.config';
import { getPlanByKey } from '@shared/config/subscription.utils';
import { getBasePriceIdByPlanKey } from '@shared/config/pricing-regions';
import { SubscriptionCreditsService } from '@server/services/SubscriptionCredits';
import { getEmailService } from '@server/services/email.service';
import { isTest } from '@shared/config/env';
import Stripe from 'stripe';
import dayjs from 'dayjs';
import type { IAnalyticsEventName } from '@server/analytics/types';
import { InvoiceHandler } from '@app/api/webhooks/stripe/handlers/invoice.handler';
import { readStripeSubscriptionPeriod } from '@server/stripe/subscription-period';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { associateD1StripeCustomer } from '@server/cloudflare/checkout';
import { readD1BillingEmail } from '@server/cloudflare/auto-top-up-settlement';
import {
  applyD1SubscriptionDeletion,
  applyD1ScheduleCompletion,
  readD1SubscriptionDeletion,
} from '@server/cloudflare/subscription-webhook-state';
import { observeD1Subscription, writeD1Subscription } from '@server/cloudflare/subscription-sync';

// Stripe subscription interface for accessing fields not in the SDK types
type IStripeSubscriptionExtended = Stripe.Subscription & {
  current_period_start?: number;
  current_period_end?: number;
  canceled_at?: number | null | undefined;
  cancel_at?: number | null | undefined;
  cancellation_details?: {
    reason?: string | null;
    feedback?: string | null;
  } | null;
  latest_invoice?: string | Stripe.Invoice | null | undefined;
};

export type TSubscriptionWebhookLifecycleAction = 'created' | 'updated' | 'deleted';

export interface ISubscriptionWebhookOptions {
  eventType?:
    | 'customer.subscription.created'
    | 'customer.subscription.updated'
    | 'customer.subscription.deleted';
  lifecycleAction?: TSubscriptionWebhookLifecycleAction;
  previousPriceId?: string | null;
  previousCancelAtPeriodEnd?: boolean | null;
  previousStatus?: string | null;
}

interface IStoredSubscriptionLifecycleState {
  price_id?: string | null;
  status?: string | null;
  cancel_at_period_end?: boolean | null;
  cancellation_reason?: string | null;
  current_period_end?: string | null;
  updated_at?: string | null;
}

type TCancellationReasonCategory =
  | 'too_expensive'
  | 'not_using'
  | 'quality'
  | 'technical_issue'
  | 'temporary_need'
  | 'payment_failure'
  | 'other'
  | 'unknown';

type TCancellationReasonSource = 'in_app' | 'stripe' | 'support' | 'unknown';

const ACCEPTED_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing']);

function isAcceptedSubscriptionStatus(status: string): status is 'active' | 'trialing' {
  return ACCEPTED_SUBSCRIPTION_STATUSES.has(status);
}

function normalizeCancellationReason(reason: unknown): TCancellationReasonCategory {
  if (typeof reason !== 'string' || !reason.trim()) return 'unknown';

  const normalized = reason
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (['too_expensive', 'price_too_high', 'cost'].includes(normalized)) {
    return 'too_expensive';
  }
  if (
    ['not_using', 'not_using_enough', 'not_using_it', 'unused', 'not_needed'].includes(normalized)
  ) {
    return 'not_using';
  }
  if (
    ['quality', 'poor_quality', 'missing_features', 'switching_competitor'].includes(normalized)
  ) {
    return 'quality';
  }
  if (['technical_issue', 'technical_issues', 'technical_problem'].includes(normalized)) {
    return 'technical_issue';
  }
  if (['temporary_need', 'temporary', 'only_needed_temporarily'].includes(normalized)) {
    return 'temporary_need';
  }
  if (
    ['payment_failure', 'payment_failed', 'billing_issue', 'payment_method'].includes(normalized)
  ) {
    return 'payment_failure';
  }
  if (normalized === 'other') return 'other';
  return 'unknown';
}

function getCancellationReason(
  subscription: Stripe.Subscription,
  storedSubscription: IStoredSubscriptionLifecycleState | null | undefined
): { category: TCancellationReasonCategory; source: TCancellationReasonSource } {
  const appReason = storedSubscription?.cancellation_reason;
  if (typeof appReason === 'string' && appReason.trim()) {
    return { category: normalizeCancellationReason(appReason), source: 'in_app' };
  }

  const cancellationDetails = (subscription as IStripeSubscriptionExtended).cancellation_details;
  const stripeReason = cancellationDetails?.reason || cancellationDetails?.feedback;
  if (stripeReason) {
    return { category: normalizeCancellationReason(stripeReason), source: 'stripe' };
  }

  return { category: 'unknown', source: 'unknown' };
}

function isoFromUnixTimestamp(timestamp: unknown): string | null {
  return typeof timestamp === 'number' && Number.isFinite(timestamp)
    ? dayjs.unix(timestamp).toISOString()
    : null;
}

function resolveCancellationEffectiveAt(
  subscription: Stripe.Subscription,
  storedSubscription: IStoredSubscriptionLifecycleState | null | undefined
): string {
  const extended = subscription as IStripeSubscriptionExtended;
  return (
    isoFromUnixTimestamp(extended.cancel_at) ||
    isoFromUnixTimestamp(extended.canceled_at) ||
    isoFromUnixTimestamp(extended.current_period_end) ||
    (typeof storedSubscription?.current_period_end === 'string'
      ? storedSubscription.current_period_end
      : null) ||
    dayjs().toISOString()
  );
}

async function trackAnalyticsSafely(
  eventName: IAnalyticsEventName,
  properties: Record<string, unknown>,
  options: Parameters<typeof trackServerEvent>[2]
): Promise<void> {
  try {
    const accepted = await trackServerEvent(eventName, properties, options);
    if (!accepted) {
      console.error('[ANALYTICS] Billing event was not accepted', { eventName, properties });
    }
  } catch (error) {
    console.error('[ANALYTICS] Billing event failed', {
      eventName,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function extractLatestInvoiceId(subscription: Stripe.Subscription): string | null {
  const latestInvoice = (subscription as IStripeSubscriptionExtended).latest_invoice;
  if (typeof latestInvoice === 'string') {
    return latestInvoice;
  }
  if (latestInvoice && typeof latestInvoice === 'object' && 'id' in latestInvoice) {
    return typeof latestInvoice.id === 'string' ? latestInvoice.id : null;
  }
  return null;
}

export class SubscriptionHandler {
  /**
   * Handle customer creation
   */
  static async handleCustomerCreated(customer: Stripe.Customer): Promise<void> {
    console.log(`Customer created: ${customer.id}`);

    // If customer has metadata with user_id, update the profile with stripe_customer_id
    const userId = customer.metadata?.user_id || customer.metadata?.supabase_user_id;

    if (userId) {
      try {
        await associateD1StripeCustomer(configuredApplicationDatabase(), userId, customer.id, null);
      } catch (error) {
        console.error(`Exception updating profile for customer ${customer.id}:`, error);
        throw error;
      }
    } else {
      console.log(
        `Customer ${customer.id} created without user_id metadata - this is expected for Stripe Checkout customers`
      );
    }
  }

  /**
   * Handle subscription creation/update
   */
  static async handleSubscriptionUpdate(
    subscription: Stripe.Subscription,
    options: ISubscriptionWebhookOptions = {}
  ): Promise<void> {
    const database = configuredApplicationDatabase();
    const customerId =
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
    if (!customerId) throw new Error('Stripe subscription update is missing its customer');
    const observed = await observeD1Subscription(database, subscription.id, customerId);
    const current = await stripe.subscriptions.retrieve(subscription.id);
    const currentCustomer =
      typeof current.customer === 'string' ? current.customer : current.customer?.id;
    if (current.id !== subscription.id || currentCustomer !== customerId)
      throw new Error('Stripe subscription update changed owner');
    if (
      current.status !== subscription.status ||
      current.cancel_at_period_end !== subscription.cancel_at_period_end ||
      current.items.data[0]?.price.id !== subscription.items.data[0]?.price.id
    )
      options = { lifecycleAction: 'updated' };
    subscription = current;
    const lifecycleAction =
      options.lifecycleAction ||
      (options.eventType === 'customer.subscription.created' ? 'created' : 'updated');

    console.log('[WEBHOOK_SUBSCRIPTION_UPDATE_START]', {
      subscriptionId: subscription.id,
      customerId,
      status: subscription.status,
      optionsPreviousPriceId: options?.previousPriceId,
      lifecycleAction,
      timestamp: new Date().toISOString(),
    });

    // Get the user ID from the customer and current subscription details
    const profile = {
      id: observed.user_id,
      subscription_status: observed.profile_status,
      subscription_tier: observed.subscription_tier,
      subscription_credits_balance: observed.subscription_credits_balance,
      purchased_credits_balance: observed.purchased_credits_balance,
    };

    const userId = profile.id;
    const previousStatus = profile.subscription_status;

    // Get the user's previous subscription to detect plan changes
    // IMPORTANT: Prefer options.previousPriceId from Stripe's previous_attributes over DB value
    // because the /api/subscription/change route updates the DB BEFORE the webhook fires,
    // making the DB value stale (it already has the NEW price_id)
    const existingSubscription =
      observed.updated_at !== null
        ? {
            ...observed,
            cancel_at_period_end: observed.cancel_at_period_end === 1,
          }
        : null;

    // Prefer Stripe's previous_attributes (accurate) over DB (may be stale after plan change)
    const previousPriceId = existingSubscription?.price_id ?? null;
    const previousCancelAtPeriodEnd =
      options.previousCancelAtPeriodEnd ?? existingSubscription?.cancel_at_period_end ?? null;

    // RACE CONDITION LOGGING: Detect when DB price_id differs from Stripe's previous_attributes
    // This indicates the /api/subscription/change route updated the DB before the webhook fired
    if (options?.previousPriceId && existingSubscription?.price_id !== options.previousPriceId) {
      console.warn('[WEBHOOK_RACE] DB price_id differs from Stripe previous_attributes', {
        userId: profile.id,
        subscriptionId: subscription.id,
        dbPriceId: existingSubscription?.price_id,
        stripePreviousPriceId: options.previousPriceId,
        currentPriceId: subscription.items.data[0]?.price.id,
        dbUpdatedAt: existingSubscription?.updated_at,
        timestamp: new Date().toISOString(),
        note: 'Using Stripe previous_attributes for accurate plan change detection',
      });
    }

    // Prefer the subscription item's current Stripe price over metadata. Route-driven
    // plan changes can leave subscription.metadata.plan_key stale for a short time,
    // and trusting that stale metadata rolls the user back to the old tier.
    const rawPriceId = subscription.items.data[0]?.price.id || '';
    const metadataPlanKey = subscription.metadata?.plan_key || '';
    const fallbackPlanKey = profile.subscription_tier || '';

    let basePriceId = rawPriceId;
    let planMetadata = null as ReturnType<typeof resolvePlanOrPack>;
    let resolvedPlanKey = '';

    const rawPlanMetadata = rawPriceId ? resolvePlanOrPack(rawPriceId) : null;
    if (rawPlanMetadata?.type === 'plan') {
      resolvedPlanKey = rawPlanMetadata.key;
      basePriceId = getBasePriceIdByPlanKey(rawPlanMetadata.key) ?? rawPriceId;
      planMetadata = rawPlanMetadata;

      if (metadataPlanKey && metadataPlanKey !== rawPlanMetadata.key) {
        console.warn('[WEBHOOK_STALE_PLAN_METADATA]', {
          subscriptionId: subscription.id,
          customerId,
          rawPriceId,
          rawPlanKey: rawPlanMetadata.key,
          metadataPlanKey,
          timestamp: new Date().toISOString(),
        });
      }
    }

    if (!planMetadata) {
      const envPlanKey =
        (['starter', 'hobby', 'pro', 'business'] as const).find(
          candidate => getBasePriceIdByPlanKey(candidate) === rawPriceId
        ) || '';
      resolvedPlanKey = metadataPlanKey || envPlanKey || fallbackPlanKey;

      if (resolvedPlanKey) {
        const planConfig = getPlanByKey(resolvedPlanKey);
        if (planConfig) {
          basePriceId =
            getBasePriceIdByPlanKey(resolvedPlanKey) ?? planConfig.stripePriceId ?? rawPriceId;
          planMetadata = {
            type: 'plan',
            key: planConfig.key,
            name: planConfig.name,
            creditsPerCycle: planConfig.creditsPerCycle,
            maxRollover:
              planConfig.maxRollover ?? planConfig.creditsPerCycle * planConfig.rolloverMultiplier,
          };
        }
      }
    }

    // Use unified resolver - this will throw if price ID is unknown, causing webhook to fail loudly
    // This ensures Stripe will retry instead of silently dropping the event
    let resolvedPlan;
    if (!planMetadata) {
      try {
        resolvedPlan = assertKnownPriceId(basePriceId);
        if (resolvedPlan.type !== 'plan') {
          throw new Error(
            `Price ID ${rawPriceId} resolved to a credit pack, not a subscription plan`
          );
        }
        planMetadata = resolvePlanOrPack(basePriceId);
      } catch (error) {
        console.error(`[WEBHOOK_ERROR] Unknown price ID in subscription update: ${rawPriceId}`, {
          error: error instanceof Error ? error.message : error,
          subscriptionId: subscription.id,
          customerId,
          resolvedPlanKey,
          timestamp: new Date().toISOString(),
        });
        // Throw the error so webhook fails and Stripe retries
        throw error;
      }
    }

    // Get trial configuration and unified plan data (use basePriceId for all plan lookups)
    const trialConfig = getTrialConfig(basePriceId);

    if (!planMetadata || planMetadata.type !== 'plan') {
      const error = new Error(`Price ID ${rawPriceId} did not resolve to a valid plan`);
      console.error(`[WEBHOOK_ERROR] Invalid plan resolution: ${rawPriceId}`, {
        error: error.message,
        subscriptionId: subscription.id,
        customerId,
        timestamp: new Date().toISOString(),
      });
      throw error;
    }

    const latestInvoiceId = extractLatestInvoiceId(subscription);

    const { start: currentPeriodStart, end: currentPeriodEnd } =
      readStripeSubscriptionPeriod(subscription);

    if (!currentPeriodStart || !currentPeriodEnd)
      throw new Error('Stripe subscription is missing its billing period');

    // Validate that timestamps are valid numbers
    if (currentPeriodStart >= currentPeriodEnd)
      throw new Error('Stripe subscription billing period is invalid');
    if (isNaN(currentPeriodStart) || isNaN(currentPeriodEnd)) {
      console.error('Invalid timestamp values in subscription:', {
        id: subscription.id,
        current_period_start: currentPeriodStart,
        current_period_end: currentPeriodEnd,
      });
      return;
    }

    // Convert Unix timestamps to ISO strings using dayjs
    const currentPeriodStartISO = dayjs.unix(currentPeriodStart).toISOString();
    const currentPeriodEndISO = dayjs.unix(currentPeriodEnd).toISOString();

    const grantSubscription = async (
      amount: number,
      reference: string,
      description: string
    ): Promise<{ error: { message: string } | null }> => {
      const binding = configuredCreditAuthority<{
        addSubscriptionCredits(
          id: string,
          amount: number,
          reference: string,
          description: string
        ): Promise<number>;
        flush(): Promise<void>;
      }>();
      await binding.authority.addSubscriptionCredits(userId, amount, reference, description);
      await binding.authority.flush();
      return { error: null };
    };

    const isNewActiveSubscription =
      (!existingSubscription || existingSubscription.status === 'incomplete') &&
      subscription.status === 'active' &&
      previousStatus !== 'trialing';

    if (isNewActiveSubscription && latestInvoiceId) {
      const invoice = await stripe.invoices.retrieve(latestInvoiceId);
      const invoiceSubscription =
        invoice.parent?.subscription_details?.subscription ??
        (invoice as Stripe.Invoice & { subscription?: string | Stripe.Subscription }).subscription;
      const invoiced =
        typeof invoiceSubscription === 'string' ? invoiceSubscription : invoiceSubscription?.id;
      const invoicedCustomer =
        typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;
      if (
        invoice.id !== latestInvoiceId ||
        invoiced !== subscription.id ||
        invoicedCustomer !== customerId
      )
        throw new Error('Latest invoice does not belong to this subscription');
      if (invoice.status === 'paid') await InvoiceHandler.handleInvoicePaymentSucceeded(invoice);
    }

    // Handle trial start - allocate trial-specific credits
    if (subscription.status === 'trialing' && previousStatus !== 'trialing') {
      console.log(`Trial started for user ${userId}`);

      if (trialConfig && trialConfig.enabled) {
        // Determine how many credits to allocate for trial
        const trialCredits = trialConfig.trialCredits ?? planMetadata.creditsPerCycle!;

        const { error } = await grantSubscription(
          trialCredits,
          subscription.id,
          `Trial credits - ${planMetadata.name} plan - ${trialCredits} credits`
        );

        if (error) {
          console.error('Error adding trial credits:', error);
          throw new Error(
            `Failed to add trial credits for subscription ${subscription.id}: ${error.message}`
          );
        } else {
          console.log(
            `Added ${trialCredits} trial credits to user ${userId} for ${planMetadata.name} plan`
          );
        }
      }
    }

    // Handle trial conversion to active subscription
    if (subscription.status === 'active' && previousStatus === 'trialing') {
      console.log(`Trial converted to paid for user ${userId}`);

      if (trialConfig && trialConfig.enabled && trialConfig.trialCredits !== null) {
        // Trial had different credits, adjust balance
        const fullCredits = planMetadata.creditsPerCycle!;
        const currentBalance =
          (profile.subscription_credits_balance ?? 0) + (profile.purchased_credits_balance ?? 0);

        // Calculate credits to add (full cycle minus what's already available from trial)
        const creditsToAdd = Math.max(0, fullCredits - currentBalance);

        if (creditsToAdd > 0) {
          const { error } = await grantSubscription(
            creditsToAdd,
            subscription.id,
            `Trial conversion - ${planMetadata.name} plan - ${creditsToAdd} additional credits`
          );

          if (error) {
            console.error('Error adjusting credits after trial:', error);
            throw new Error(
              `Failed to adjust trial conversion credits for ${subscription.id}: ${error.message}`
            );
          } else {
            console.log(`Added ${creditsToAdd} credits to user ${userId} after trial conversion`);
          }
        }
      }
    }

    // Handle plan changes (upgrade/downgrade)
    // Only process if this is an existing subscription being updated (not a new creation)
    const effectivePreviousPriceId = previousPriceId;
    let notifyPlan: (() => Promise<void>) | undefined;

    // Debug logging for plan change detection
    console.log('[WEBHOOK_PLAN_CHANGE_DETECTION]', {
      subscriptionId: subscription.id,
      userId,
      currentPriceId: basePriceId,
      rawPriceId,
      previousPriceId: effectivePreviousPriceId,
      optionsPreviousPriceId: options?.previousPriceId,
      existingSubscriptionPriceId: existingSubscription?.price_id,
      subscriptionStatus: subscription.status,
      isPlanChange: effectivePreviousPriceId && effectivePreviousPriceId !== basePriceId,
      currentCreditsBalance:
        (profile.subscription_credits_balance ?? 0) + (profile.purchased_credits_balance ?? 0),
    });

    if (
      effectivePreviousPriceId &&
      effectivePreviousPriceId !== basePriceId &&
      subscription.status === 'active' &&
      lifecycleAction === 'updated'
    ) {
      // Resolve previous plan using unified resolver
      let previousPlanMetadata = null;
      try {
        if (effectivePreviousPriceId) {
          const resolved = assertKnownPriceId(effectivePreviousPriceId);
          if (resolved.type !== 'plan') {
            throw new Error(
              `Previous price ID ${effectivePreviousPriceId} is not a subscription plan`
            );
          }
          previousPlanMetadata = resolvePlanOrPack(effectivePreviousPriceId);
        }
      } catch (error) {
        console.error(
          `[WEBHOOK_ERROR] Failed to resolve previous price ID: ${effectivePreviousPriceId}`,
          {
            error: error instanceof Error ? error.message : error,
            subscriptionId: subscription.id,
            customerId,
          }
        );
        // Continue without previous plan data - better than failing the whole webhook
      }

      if (previousPlanMetadata && previousPlanMetadata.type === 'plan') {
        const previousCredits = previousPlanMetadata.creditsPerCycle!;
        const newCredits = planMetadata.creditsPerCycle!;
        const creditDifference = newCredits - previousCredits;

        console.log('[WEBHOOK_PLAN_CHANGE_CONFIRMED]', {
          userId,
          subscriptionId: subscription.id,
          previousPlan: previousPlanMetadata.name,
          previousCredits,
          newPlan: planMetadata.name,
          newCredits,
          creditDifference,
          changeType:
            creditDifference > 0 ? 'upgrade' : creditDifference < 0 ? 'downgrade' : 'same',
          currentBalance:
            (profile.subscription_credits_balance ?? 0) + (profile.purchased_credits_balance ?? 0),
        });

        // Only add credits for upgrades (positive difference)
        // For downgrades, user keeps existing credits until next renewal
        if (creditDifference > 0) {
          const currentBalance =
            (profile.subscription_credits_balance ?? 0) + (profile.purchased_credits_balance ?? 0);
          const creditRefId = SubscriptionCreditsService.buildPlanChangeCreditRefId({
            subscriptionId: subscription.id,
            previousPriceId: effectivePreviousPriceId,
            newPriceId: basePriceId,
            periodStart: currentPeriodStartISO,
          });

          // Use SubscriptionCreditsService for consistent credit calculation
          const calculation = SubscriptionCreditsService.calculateUpgradeCredits({
            currentBalance,
            previousTierCredits: previousCredits,
            newTierCredits: newCredits,
          });

          const explanation = SubscriptionCreditsService.getExplanation(calculation, {
            currentBalance,
            previousTierCredits: previousCredits,
            newTierCredits: newCredits,
          });

          console.log('[WEBHOOK_CREDITS_UPGRADE_START]', {
            userId,
            currentBalance,
            previousTierCredits: previousCredits,
            newTierCredits: newCredits,
            tierDifference: creditDifference,
            creditsToAdd: calculation.creditsToAdd,
            reason: calculation.reason,
            isLegitimate: calculation.isLegitimate,
            explanation,
          });

          if (calculation.creditsToAdd > 0) {
            const { error } = await grantSubscription(
              calculation.creditsToAdd,
              creditRefId,
              `Plan upgrade - ${previousPlanMetadata.name} → ${planMetadata.name} - ${calculation.creditsToAdd} credits (tier difference)`
            );

            if (error) {
              console.error('[WEBHOOK_CREDITS_UPGRADE_ERROR]', {
                userId,
                error,
                creditsToAdd: calculation.creditsToAdd,
                creditRefId,
              });
              throw new Error(
                `Failed to add upgrade credits for ${subscription.id}: ${error.message}`
              );
            } else {
              console.log('[WEBHOOK_CREDITS_UPGRADE_SUCCESS]', {
                userId,
                creditsAdded: calculation.creditsToAdd,
                previousBalance: currentBalance,
                newBalance: currentBalance + calculation.creditsToAdd,
                creditRefId,
              });
            }
          } else {
            console.log('[WEBHOOK_CREDITS_UPGRADE_BLOCKED]', {
              userId,
              currentBalance,
              reason: calculation.reason,
              explanation,
            });
          }
        } else if (creditDifference < 0) {
          console.log('[WEBHOOK_CREDITS_DOWNGRADE]', {
            userId,
            message: 'User keeps existing credits. Next renewal will provide new tier credits.',
            currentBalance:
              (profile.subscription_credits_balance ?? 0) +
              (profile.purchased_credits_balance ?? 0),
            nextRenewalCredits: newCredits,
          });
        } else {
          console.log('[WEBHOOK_CREDITS_NO_CHANGE]', {
            userId,
            message: 'Same credit amount - no adjustment needed',
            credits: newCredits,
          });
        }

        notifyPlan = async (): Promise<void> => {
          try {
            const email = await readD1BillingEmail(database, userId);
            if (email) {
              const emailService = getEmailService();
              await emailService.send({
                to: email,
                template: 'subscription-update',
                data: {
                  userName: email.split('@')[0] || 'there',
                  status: creditDifference > 0 ? 'upgraded' : 'changed',
                  action: `Your plan has been ${creditDifference > 0 ? 'upgraded' : 'changed'} from ${previousPlanMetadata.name} to ${planMetadata.name}`,
                  newPlan: planMetadata.name,
                  previousPlan: previousPlanMetadata.name,
                },
                userId,
              });
            }
          } catch (emailError) {
            // Log but don't fail the webhook
            console.error('Failed to send plan change email:', emailError);
          }
        };
      }
    }

    // Update profile subscription status
    // IMPORTANT: Use plan key (e.g., 'pro') not display name (e.g., 'Professional')
    // This ensures getBatchLimit() and other tier-based logic works correctly
    const updated = await writeD1Subscription(database, observed, subscription, {
      priceId: basePriceId,
      plan: planMetadata,
      start: currentPeriodStartISO,
      end: currentPeriodEndISO,
    });
    if (updated) await notifyPlan?.();

    console.log('[WEBHOOK_SUBSCRIPTION_UPDATE_COMPLETE]', {
      userId,
      subscriptionId: subscription.id,
      plan: planMetadata.name,
      status: subscription.status,
      timestamp: new Date().toISOString(),
    });

    const isAcceptedStatus = isAcceptedSubscriptionStatus(subscription.status);
    const becameActiveFromIncomplete =
      lifecycleAction === 'updated' &&
      isAcceptedStatus &&
      (existingSubscription?.status === 'incomplete' ||
        previousStatus === 'incomplete' ||
        options.previousStatus === 'incomplete');
    const shouldEmitCreated =
      isAcceptedStatus && (lifecycleAction === 'created' || becameActiveFromIncomplete);
    const gaContext = {
      ...(subscription.metadata?.ga_client_id
        ? { gaClientId: subscription.metadata.ga_client_id }
        : {}),
      ...(subscription.metadata?.ga_session_id
        ? { gaSessionId: subscription.metadata.ga_session_id }
        : {}),
    };

    // Later lifecycle events keep the GA client, not the checkout session.
    const gaClientContext = gaContext.gaClientId ? { gaClientId: gaContext.gaClientId } : {};

    // Creation semantics come from Stripe's lifecycle action, not from whether another
    // webhook (usually checkout.session.completed) inserted the database row first.
    if (shouldEmitCreated) {
      await trackAnalyticsSafely(
        'subscription_created',
        {
          plan: planMetadata.key,
          amountCents: subscription.items.data[0]?.price.unit_amount || 0,
          currency: (subscription.currency ?? 'usd').toLowerCase(),
          billingInterval: subscription.items.data[0]?.price.recurring?.interval || 'month',
          status: subscription.status,
          subscriptionId: subscription.id,
        },
        {
          apiKey: serverEnv.AMPLITUDE_API_KEY,
          userId,
          sourceObjectId: subscription.id,
          lifecycleAction: 'subscription_created',
          deduplicate: true,
          ...gaContext,
        }
      );
    } else if (isAcceptedStatus && lifecycleAction === 'updated') {
      await trackAnalyticsSafely(
        'subscription_updated',
        {
          plan: planMetadata.key,
          amountCents: subscription.items.data[0]?.price.unit_amount || 0,
          currency: (subscription.currency ?? 'usd').toLowerCase(),
          billingInterval: subscription.items.data[0]?.price.recurring?.interval || 'month',
          status: subscription.status,
          subscriptionId: subscription.id,
        },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...gaClientContext }
      );

      const isPlanChange = Boolean(
        effectivePreviousPriceId && effectivePreviousPriceId !== basePriceId
      );
      const planChangeAmountCents = subscription.items.data[0]?.price.unit_amount || 0;

      // Keep the subscription-change purchase signal for the legacy plan-change funnel. The
      // invoice webhook remains the authoritative paid-revenue source and deduplication keeps
      // retries from producing a second event for the same subscription transition.
      if (isPlanChange && planChangeAmountCents > 0) {
        void trackAnalyticsSafely(
          'purchase_confirmed',
          {
            purchaseType: 'subscription',
            sessionId: subscription.id,
            pricingRegion: 'standard',
            planTier: planMetadata.key,
            amount: planChangeAmountCents,
            amountCents: planChangeAmountCents,
            currency: (subscription.currency ?? 'usd').toLowerCase(),
            source: 'subscription_plan_change',
            stripeSubscriptionId: subscription.id,
            ...(latestInvoiceId ? { stripeInvoiceId: latestInvoiceId } : {}),
            priceId: basePriceId,
          },
          {
            apiKey: serverEnv.AMPLITUDE_API_KEY,
            userId,
            sourceObjectId: subscription.id,
            lifecycleAction: 'subscription_plan_change',
            deduplicate: true,
            ...gaClientContext,
          }
        ).catch(error => {
          console.error('[ANALYTICS] Plan-change purchase tracking failed', {
            userId,
            subscriptionId: subscription.id,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    }

    if (
      lifecycleAction === 'updated' &&
      isAcceptedStatus &&
      previousCancelAtPeriodEnd !== null &&
      previousCancelAtPeriodEnd !== subscription.cancel_at_period_end
    ) {
      const reason = getCancellationReason(subscription, existingSubscription);
      const cancellationOptions = {
        apiKey: serverEnv.AMPLITUDE_API_KEY,
        userId,
        sourceObjectId: subscription.id,
        deduplicate: true,
        ...gaClientContext,
      };

      if (subscription.cancel_at_period_end) {
        await trackAnalyticsSafely(
          'subscription_cancel_scheduled',
          {
            plan: planMetadata.key,
            subscriptionId: subscription.id,
            effectiveAt: resolveCancellationEffectiveAt(subscription, existingSubscription),
            reasonCategory: reason.category,
            reasonSource: reason.source,
          },
          { ...cancellationOptions, lifecycleAction: 'subscription_cancel_scheduled' }
        );
      } else {
        await trackAnalyticsSafely(
          'subscription_cancel_reversed',
          {
            plan: planMetadata.key,
            subscriptionId: subscription.id,
            reversedAt: dayjs().toISOString(),
          },
          { ...cancellationOptions, lifecycleAction: 'subscription_cancel_reversed' }
        );
      }
    }

    if (shouldEmitCreated || isAcceptedStatus) {
      // Update user properties in Amplitude via $identify. This is observability only and
      // must never turn a successful billing state update into a failed webhook.
      const billingInterval = subscription.items.data[0]?.price.recurring?.interval || 'month';
      await trackAnalyticsSafely(
        '$identify',
        {
          $set: {
            plan: planMetadata.key,
            subscription_status: subscription.status,
            subscription_started_at: new Date().toISOString(),
            billing_interval: billingInterval === 'month' ? 'monthly' : billingInterval,
          },
        },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
      );
    }
  }

  /**
   * Handle subscription deletion
   */
  static async handleSubscriptionDeleted(
    subscription: Stripe.Subscription,
    _options: ISubscriptionWebhookOptions = {}
  ): Promise<void> {
    const customerId =
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
    const database = configuredApplicationDatabase();
    if (!customerId) throw new Error('Stripe subscription cancellation is missing its customer');
    if (subscription.status !== 'canceled')
      throw new Error('Stripe subscription deletion must have canceled status');
    const d1State = await readD1SubscriptionDeletion(database, customerId, subscription.id);

    // Get the user ID from the customer
    const userId = d1State?.userId;

    // In test mode, handle unknown customers gracefully since stripe_customer_id mapping won't exist
    // In production, throw error so Stripe will retry
    if (!userId) {
      if (isTest()) {
        console.warn(
          `[WEBHOOK_TEST_MODE] No profile found for customer ${customerId} - skipping in test mode`,
          {
            subscriptionId: subscription.id,
            customerId,
            timestamp: new Date().toISOString(),
          }
        );
        return; // Return early in test mode - webhook returns 200
      }
      console.error(`[WEBHOOK_RETRY] No profile found for customer ${customerId}`, {
        subscriptionId: subscription.id,
        customerId,
        timestamp: new Date().toISOString(),
      });
      throw new Error(`Profile not found for customer ${customerId} - webhook will retry`);
    }

    const storedSubscription: IStoredSubscriptionLifecycleState | null =
      d1State?.subscription ?? null;

    let planKey = subscription.metadata?.plan_key || undefined;
    if (!planKey && storedSubscription?.price_id) {
      const resolvedPlan = resolvePlanOrPack(storedSubscription.price_id);
      if (resolvedPlan?.type === 'plan') planKey = resolvedPlan.key;
    }
    const cancellationReason = getCancellationReason(subscription, storedSubscription);
    const effectiveAt = resolveCancellationEffectiveAt(subscription, storedSubscription);
    const gaContext = subscription.metadata?.ga_client_id
      ? { gaClientId: subscription.metadata.ga_client_id }
      : {};

    const result = await applyD1SubscriptionDeletion(
      database,
      userId,
      customerId,
      subscription.id,
      isoFromUnixTimestamp(subscription.canceled_at) ?? effectiveAt
    );
    if (!result.changed) return;
    const resetPlan = result.profileReset;

    console.log(`Canceled subscription for user ${userId}`);

    await trackAnalyticsSafely(
      'subscription_canceled',
      {
        plan: planKey || 'unknown',
        subscriptionId: subscription.id,
        effectiveAt,
        reasonCategory: cancellationReason.category,
        reasonSource: cancellationReason.source,
      },
      {
        apiKey: serverEnv.AMPLITUDE_API_KEY,
        userId,
        sourceObjectId: subscription.id,
        lifecycleAction: 'subscription_canceled',
        deduplicate: true,
        ...gaContext,
      }
    );

    // Update user properties in Amplitude - set plan to 'free'
    if (resetPlan)
      await trackAnalyticsSafely(
        '$identify',
        {
          $set: {
            plan: 'free',
            subscription_status: 'canceled',
            subscription_canceled_at: effectiveAt,
          },
        },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
      );

    // Send cancellation email notification
    try {
      const email = await readD1BillingEmail(database, userId);
      if (email) {
        const emailService = getEmailService();
        await emailService.send({
          to: email,
          template: 'subscription-update',
          data: {
            userName: email.split('@')[0] || 'there',
            status: 'canceled',
            action:
              'Your subscription has been canceled. Your remaining credits will be available until the end of your billing period.',
          },
          userId,
        });
      }
    } catch (emailError) {
      // Log but don't fail the webhook
      console.error('Failed to send cancellation email:', emailError);
    }
  }

  /**
   * Handle trial will end warning
   */
  static async handleTrialWillEnd(subscription: Stripe.Subscription): Promise<void> {
    const customerId = subscription.customer as string;
    const database = configuredApplicationDatabase();
    const observed = await observeD1Subscription(database, subscription.id, customerId);

    // Get the user ID from the customer
    const profile = {
      id: observed.user_id,
      email: await readD1BillingEmail(database, observed.user_id),
    };

    const userId = profile.id;
    const trialEnd = (subscription as IStripeSubscriptionExtended).trial_end as number | null;

    if (!trialEnd) {
      console.error(`No trial end date for subscription ${subscription.id}`);
      return;
    }

    const trialEndDate = dayjs.unix(trialEnd);
    const daysUntilEnd = trialEndDate.diff(dayjs(), 'day');

    console.log(`Trial ending in ${daysUntilEnd} days for user ${userId}`);

    // Send trial ending soon email notification
    try {
      const emailService = getEmailService();
      await emailService.send({
        to: profile.email || '',
        template: 'subscription-update',
        data: {
          userName: profile.email?.split('@')[0] || 'there',
          status: 'trial ending soon',
          action: `Your trial ends in ${daysUntilEnd} days`,
        },
        userId,
      });
    } catch (emailError) {
      // Log but don't fail the webhook
      console.error('Failed to send trial ending email:', emailError);
    }
  }

  /**
   * Handle subscription schedule completion (scheduled downgrade taking effect)
   */
  static async handleSubscriptionScheduleCompleted(
    schedule: Stripe.SubscriptionSchedule
  ): Promise<void> {
    return applyD1ScheduleCompletion(configuredApplicationDatabase(), schedule);
  }
}
