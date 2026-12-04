import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import {
  activateD1AutoTopUpConsent,
  expireD1AutoTopUpConsent,
} from '@server/cloudflare/auto-top-up-settings';
import {
  readD1BillingEmail,
  settleD1AutoTopUpFailure,
  settleD1AutoTopUpSuccess,
} from '@server/cloudflare/auto-top-up-settlement';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import {
  applyD1SubscriptionInvoice,
  recordD1RetentionRefund,
} from '@server/cloudflare/subscription-invoice';
import { associateD1StripeCustomer } from '@server/cloudflare/checkout';
import { observeD1Subscription, writeD1Subscription } from '@server/cloudflare/subscription-sync';
import { readStripeSubscriptionPeriod } from '@server/stripe/subscription-period';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { trackServerEvent, trackRevenue, type IServerTrackOptions } from '@server/analytics';
import { stripe } from '@server/stripe';
import { serverEnv } from '@shared/config/env';
import { assertKnownPriceId, getPlanForPriceId, resolvePlanOrPack } from '@shared/config/stripe';
import { getBasePriceIdByPlanKey } from '@shared/config/pricing-regions';
import { getEmailService } from '@server/services/email.service';
import { getEmailLifecycleService } from '@server/services/email-lifecycle.service';
import { getRevenueRecoveryService } from '@server/services/revenue-recovery.service';
import { notifyAutoTopUpFailure } from '@server/services/auto-top-up-notification.service';
import { redeemDiscount } from '@server/services/engagement-discount.service';
import { recordBanditConversion } from '@/lib/pricing-bandit';
import { recordExperimentReward } from '@lib/experiments';
import { EXPERIMENT_CHECKOUT_METADATA_KEYS } from '@shared/types/experiments.types';
import { recordPaymentFailure, trackPaymentRecovered } from '@server/analytics/paymentRecovery';
import Stripe from 'stripe';

// Charge interface for accessing invoice property
interface IStripeChargeExtended extends Stripe.Charge {
  invoice?: string | null | undefined;
}

export class PaymentHandler {
  private static async recordRetentionRefund(
    userId: string,
    sourceId: string,
    amountCents: number,
    invoiceId: string | null | undefined,
    d1Refund = false
  ): Promise<void> {
    if (!invoiceId) return;
    try {
      if (d1Refund) {
        const database = configuredApplicationDatabase('SUBSCRIPTION_INVOICES_ON_D1');
        if (database)
          await recordD1RetentionRefund(database, userId, sourceId, amountCents, invoiceId);
        return;
      }
      const { data: paidInvoice } = await supabaseAdmin
        .from('subscription_retention_events')
        .select('subscription_id, variant')
        .eq('user_id', userId)
        .eq('event_key', `invoice_paid:${invoiceId}`)
        .maybeSingle();
      if (!paidInvoice?.subscription_id) return;

      const { error } = await supabaseAdmin.rpc('record_subscription_retention_refund', {
        p_event_key: `refund:${sourceId}`,
        p_subscription_id: paidInvoice.subscription_id,
        p_user_id: userId,
        p_variant: paidInvoice.variant,
        p_amount_cents: amountCents,
      });
      if (error) console.warn('[RETENTION_MEASUREMENT] Failed to record refund', error);
    } catch (error) {
      console.warn('[RETENTION_MEASUREMENT] Failed to record refund', error);
    }
  }

  private static getStripeCustomerId(
    customer: string | Stripe.Customer | Stripe.DeletedCustomer | null
  ): string | null {
    return typeof customer === 'string' ? customer : customer?.id || null;
  }

  private static buildAmplitudeOptsFromMetadata(
    metadata: Stripe.Metadata | null | undefined,
    userId: string
  ): IServerTrackOptions {
    const deviceId = metadata?.amplitude_device_id;
    const rawSessionId = metadata?.amplitude_session_id;
    const sessionId = rawSessionId ? parseInt(rawSessionId, 10) : undefined;
    const gaClientId = metadata?.ga_client_id;
    const gaSessionId = metadata?.ga_session_id;
    return {
      apiKey: serverEnv.AMPLITUDE_API_KEY,
      userId,
      ...(deviceId ? { deviceId } : {}),
      ...(sessionId !== undefined && !isNaN(sessionId) ? { sessionId } : {}),
      ...(gaClientId ? { gaClientId } : {}),
      ...(gaSessionId ? { gaSessionId } : {}),
    };
  }

  /** Build Amplitude tracking options, stitching server events to the originating browser session. */
  private static buildAmplitudeOpts(
    session: Stripe.Checkout.Session,
    userId: string
  ): IServerTrackOptions {
    return this.buildAmplitudeOptsFromMetadata(session.metadata, userId);
  }

  private static getCheckoutAttributionProperties(session: Stripe.Checkout.Session) {
    return {
      funnelAttemptId: session.metadata?.funnel_attempt_id,
      entrySurface: session.metadata?.entry_surface,
      trigger: session.metadata?.checkout_trigger || null,
      originatingModel: session.metadata?.checkout_originating_model || null,
      originatingTrigger: session.metadata?.checkout_originating_trigger || null,
      attributionChain: session.metadata?.checkout_attribution_chain
        ? session.metadata.checkout_attribution_chain.split(',').filter(Boolean)
        : undefined,
      experimentKey: session.metadata?.[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentKey],
      experimentContextKey:
        session.metadata?.[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentContextKey],
      experimentArmId: session.metadata?.[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentArmId],
      experimentArmKey: session.metadata?.[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentArmKey],
      experimentAssignmentKey:
        session.metadata?.[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentAssignmentKey],
    };
  }

  private static async resolveCheckoutSessionUserId(
    session: Stripe.Checkout.Session
  ): Promise<string> {
    const metadataUserId = session.metadata?.user_id || session.metadata?.supabase_user_id;
    if (metadataUserId) {
      return metadataUserId;
    }

    if (session.client_reference_id) {
      console.warn('[CHECKOUT_USER_ID_RECOVERED]', {
        sessionId: session.id,
        strategy: 'client_reference_id',
        userId: session.client_reference_id,
      });
      return session.client_reference_id;
    }

    const customerId =
      typeof session.customer === 'string' ? session.customer : session.customer?.id || null;
    if (!customerId) {
      throw new Error(`Unable to resolve checkout session user: ${session.id} has no user_id`);
    }

    const profile = await this.findProfileByCustomer(customerId, 'checkout session');
    if (!profile?.id) {
      throw new Error(`No profile found for checkout customer ${customerId}`);
    }

    console.warn('[CHECKOUT_USER_ID_RECOVERED]', {
      sessionId: session.id,
      strategy: 'stripe_customer_id',
      customerId,
      userId: profile.id,
    });

    return profile.id;
  }

  private static async findProfileByCustomer(
    customerId: string,
    kind: string
  ): Promise<{ id: string } | null> {
    const d1 = configuredApplicationDatabase('CHECKOUT_ON_D1');
    if (d1) {
      const [result] = await d1.batch([
        d1.prepare('SELECT id FROM profiles WHERE stripe_customer_id = ?').bind(customerId),
      ]);
      return (result?.results[0] as { id: string } | undefined) ?? null;
    }
    const { data, error } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('stripe_customer_id', customerId)
      .maybeSingle();
    if (error) {
      throw new Error(
        `Failed to resolve ${kind} user from customer ${customerId}: ${error.message}`
      );
    }
    return data;
  }

  private static async resolvePaymentIntentUserId(
    paymentIntent: Stripe.PaymentIntent
  ): Promise<string> {
    const metadataUserId =
      paymentIntent.metadata?.user_id ||
      paymentIntent.metadata?.supabase_user_id ||
      paymentIntent.metadata?.auto_top_up_user_id;
    if (metadataUserId) {
      return metadataUserId;
    }

    const customerId = this.getStripeCustomerId(paymentIntent.customer);
    if (!customerId) {
      throw new Error(`Unable to resolve payment intent user: ${paymentIntent.id} has no user_id`);
    }

    const profile = await this.findProfileByCustomer(customerId, 'payment intent');
    if (!profile?.id) {
      throw new Error(`No profile found for payment intent customer ${customerId}`);
    }

    console.warn('[PAYMENT_INTENT_USER_ID_RECOVERED]', {
      paymentIntentId: paymentIntent.id,
      strategy: 'stripe_customer_id',
      customerId,
      userId: profile.id,
    });

    return profile.id;
  }

  private static normalizePaymentErrorType(declineReason: string): string {
    if (declineReason === 'insufficient_funds') return 'insufficient_funds';
    if (declineReason === 'expired_card') return 'expired_card';
    if (declineReason === 'card_declined') return 'card_declined';
    return 'generic';
  }

  private static sanitizeStripeErrorMessage(message: string | null | undefined): string {
    return (message || 'Payment failed').replace(/[\r\n\t]+/g, ' ').slice(0, 500);
  }

  private static async syncSubscriptionStateFromCheckout(params: {
    userId: string;
    customerId: string | null;
    subscription: Stripe.Subscription;
    priceId: string;
    planKey: string;
  }): Promise<void> {
    const { userId, customerId, subscription, priceId, planKey } = params;
    const database = configuredApplicationDatabase('SUBSCRIPTION_LIFECYCLE_ON_D1');
    if (database) {
      if (!customerId) throw new Error('Checkout subscription is missing its Stripe customer');
      const { start, end } = readStripeSubscriptionPeriod(subscription);
      if (!start || !end || start >= end)
        throw new Error('Stripe subscription has an invalid billing period');
      await associateD1StripeCustomer(database, userId, customerId, null);
      const observed = await observeD1Subscription(database, subscription.id, customerId);
      if (observed.user_id !== userId)
        throw new Error('Checkout customer belongs to a different account');
      await writeD1Subscription(database, observed, subscription, {
        priceId,
        plan: { key: planKey },
        start: new Date(start * 1000).toISOString(),
        end: new Date(end * 1000).toISOString(),
      });
      return;
    }
    const subscriptionWithPeriods = subscription as Stripe.Subscription & {
      current_period_start?: number;
      current_period_end?: number;
    };

    const profileUpdate: {
      stripe_customer_id?: string;
      subscription_status: string;
      subscription_tier: string;
    } = {
      subscription_status: subscription.status,
      subscription_tier: planKey,
    };

    if (customerId) {
      profileUpdate.stripe_customer_id = customerId;
    }

    const { error: profileError } = await supabaseAdmin
      .from('profiles')
      .update(profileUpdate)
      .eq('id', userId);

    if (profileError) {
      console.error('[CHECKOUT_SYNC_PROFILE_ERROR]', {
        userId,
        customerId,
        subscriptionId: subscription.id,
        error: profileError,
      });
      throw new Error(`Failed to sync checkout profile state: ${profileError.message}`);
    }

    const currentPeriodStart = subscriptionWithPeriods.current_period_start;
    const currentPeriodEnd = subscriptionWithPeriods.current_period_end;

    if (!currentPeriodStart || !currentPeriodEnd) {
      console.warn('[CHECKOUT_SYNC_SUBSCRIPTION_SKIPPED]', {
        userId,
        subscriptionId: subscription.id,
        reason: 'Missing current period timestamps on subscription payload',
      });
      return;
    }

    const { error: subscriptionError } = await supabaseAdmin.from('subscriptions').upsert({
      id: subscription.id,
      user_id: userId,
      status: subscription.status,
      price_id: priceId,
      current_period_start: new Date(currentPeriodStart * 1000).toISOString(),
      current_period_end: new Date(currentPeriodEnd * 1000).toISOString(),
      cancel_at_period_end: subscription.cancel_at_period_end,
      trial_end: subscription.trial_end
        ? new Date(subscription.trial_end * 1000).toISOString()
        : null,
      canceled_at: subscription.canceled_at
        ? new Date(subscription.canceled_at * 1000).toISOString()
        : null,
    });

    if (subscriptionError) {
      console.error('[CHECKOUT_SYNC_SUBSCRIPTION_ERROR]', {
        userId,
        subscriptionId: subscription.id,
        error: subscriptionError,
      });
      throw new Error(`Failed to sync checkout subscription state: ${subscriptionError.message}`);
    }
  }

  private static getExperimentRewardMetadata(session: Stripe.Checkout.Session): {
    experimentKey: string;
    contextKey: string;
    armId: number;
    armKey?: string;
    assignmentKey?: string;
  } | null {
    const metadata = session.metadata;
    if (!metadata) return null;

    const experimentKey = metadata[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentKey];
    const contextKey = metadata[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentContextKey] || 'global';
    const armIdRaw = metadata[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentArmId];
    const armId = armIdRaw ? parseInt(armIdRaw, 10) : NaN;

    if (!experimentKey || isNaN(armId) || armId <= 0) return null;

    return {
      experimentKey,
      contextKey,
      armId,
      armKey: metadata[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentArmKey],
      assignmentKey: metadata[EXPERIMENT_CHECKOUT_METADATA_KEYS.experimentAssignmentKey],
    };
  }

  private static async recordCheckoutExperimentReward(
    session: Stripe.Checkout.Session,
    amountCents: number,
    userId: string
  ): Promise<void> {
    const experiment = this.getExperimentRewardMetadata(session);
    const hasExperimentMetadata = Object.values(EXPERIMENT_CHECKOUT_METADATA_KEYS).some(
      key => session.metadata?.[key] !== undefined
    );
    if (!experiment) {
      if (hasExperimentMetadata) {
        const health = {
          outcome: 'missing_assignment',
          stripeCheckoutSessionId: session.id,
        };
        console.warn('[EXPERIMENT_REWARD_HEALTH]', health);
        await trackServerEvent(
          'experiment_reward_recorded',
          health,
          this.buildAmplitudeOpts(session, userId)
        ).catch(() => undefined);
      }
      return;
    }

    try {
      const outcome = await recordExperimentReward({
        experimentKey: experiment.experimentKey,
        contextKey: experiment.contextKey,
        armId: experiment.armId,
        assignmentKey: experiment.assignmentKey,
        rewardType: 'purchase_confirmed',
        rewardValue: 1,
        revenueCents: amountCents,
        purchaseId: session.id,
        metadata: {
          stripeCheckoutSessionId: session.id,
          stripePaymentIntentId:
            typeof session.payment_intent === 'string'
              ? session.payment_intent
              : session.payment_intent?.id,
          armKey: experiment.armKey,
        },
      });
      console.log('[EXPERIMENT_REWARD_HEALTH]', {
        outcome,
        experimentKey: experiment.experimentKey,
        armId: experiment.armId,
        stripeCheckoutSessionId: session.id,
      });
      await trackServerEvent(
        'experiment_reward_recorded',
        {
          outcome,
          experimentKey: experiment.experimentKey,
          experimentArmId: experiment.armId,
          experimentAssignmentKey: experiment.assignmentKey,
          revenueCents: amountCents,
          stripeCheckoutSessionId: session.id,
        },
        this.buildAmplitudeOpts(session, userId)
      ).catch(() => undefined);
    } catch (error) {
      // Attribution health must never roll back confirmed payment fulfillment.
      console.error('[EXPERIMENT_REWARD_HEALTH]', {
        outcome: 'storage_error',
        experimentKey: experiment.experimentKey,
        armId: experiment.armId,
        stripeCheckoutSessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
      await trackServerEvent(
        'experiment_reward_recorded',
        {
          outcome: 'storage_error',
          experimentKey: experiment.experimentKey,
          experimentArmId: experiment.armId,
          experimentAssignmentKey: experiment.assignmentKey,
          revenueCents: amountCents,
          stripeCheckoutSessionId: session.id,
        },
        this.buildAmplitudeOpts(session, userId)
      ).catch(() => undefined);
    }
  }

  /**
   * Handle successful checkout session
   */
  static async handleCheckoutSessionCompleted(session: Stripe.Checkout.Session): Promise<void> {
    const userId = await this.resolveCheckoutSessionUserId(session);
    const d1Checkout = configuredApplicationDatabase('CHECKOUT_ON_D1');
    if (!d1Checkout) await this.activateAutoTopUpConsent(session, userId);
    const amplitudeOpts = this.buildAmplitudeOpts(session, userId);

    console.log(`Checkout completed for user ${userId}, mode: ${session.mode}`);

    let purchaseType: 'subscription' | 'credit_pack' | null = null;
    let planKey: string | undefined;
    let packKey: string | undefined;
    let amountCents = session.amount_total || 0;
    const paymentStatus = session.payment_status ?? 'unknown';
    // Stripe always supplies payment_status. Treat an omitted value as paid only for
    // legacy unit fixtures; explicit unpaid/no-payment-required sessions never count as revenue.
    const paymentConfirmed =
      (session.payment_status === 'paid' || session.payment_status == null) && amountCents > 0;
    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id || null;
    const invoiceId = typeof session.invoice === 'string' ? session.invoice : null;
    // Subscription-mode Checkout Sessions normally have no payment intent. The
    // invoice is the stable provider object also seen by invoice.payment_succeeded,
    // so use it first to make the initial charge dedupe across both handlers.
    const sourceObjectId =
      session.mode === 'subscription'
        ? invoiceId || paymentIntentId || session.id
        : paymentIntentId || invoiceId || session.id;
    const billingAnalyticsOpts: IServerTrackOptions = {
      ...amplitudeOpts,
      sourceObjectId,
      lifecycleAction: 'purchase_initial',
      deduplicate: true,
    };

    if (session.mode === 'subscription') {
      purchaseType = 'subscription';
      // For subscriptions, add initial credits immediately since user lands on success page
      // The subscription will be fully set up by the subscription.created event
      const subscriptionId = session.subscription as string;

      if (subscriptionId) {
        try {
          // Check if this is a test subscription ID
          if (subscriptionId.startsWith('sub_test_')) {
            console.log('Test subscription detected, using mock data');

            // For test subscriptions, add credits based on session metadata or a default
            const testPriceId = serverEnv.STRIPE_PRICE_PRO; // Default to PRO_MONTHLY for testing
            let plan;
            try {
              const resolved = assertKnownPriceId(testPriceId);
              if (resolved.type !== 'plan') {
                throw new Error(`Test price ID ${testPriceId} is not a subscription plan`);
              }
              plan = getPlanForPriceId(testPriceId); // Still use this for the legacy format
            } catch (error) {
              console.error('Test subscription plan resolution failed:', error);
              // Continue with mock plan data
            }

            if (plan) {
              const { error } = await supabaseAdmin.rpc('add_subscription_credits', {
                target_user_id: userId,
                amount: plan.creditsPerMonth,
                ref_id: session.id,
                description: `Test subscription credits - ${plan.name} plan - ${plan.creditsPerMonth} credits`,
              });

              if (error) {
                console.error('Error adding test subscription credits:', error);
              } else {
                console.log(
                  `Added ${plan.creditsPerMonth} test subscription credits to user ${userId} for ${plan.name} plan`
                );
              }
            }
          } else {
            // MEDIUM-5 FIX: Real subscription - get details from Stripe
            const subscription = await stripe.subscriptions.retrieve(subscriptionId);
            const priceId = subscription.items.data[0]?.price.id;
            const customerId =
              typeof session.customer === 'string'
                ? session.customer
                : session.customer?.id || null;

            // Get the invoice ID from the session for proper reference tracking
            const invoiceId = session.invoice as string | null;

            if (priceId) {
              // For price_data subscriptions, Stripe generates a throwaway price ID;
              // fall back to plan_key from subscription metadata to resolve the base price.
              const subPlanKey = subscription.metadata?.plan_key || '';
              const basePriceId = subPlanKey
                ? (getBasePriceIdByPlanKey(subPlanKey) ?? priceId)
                : priceId;
              let plan;
              try {
                const resolved = assertKnownPriceId(basePriceId);
                if (resolved.type !== 'plan') {
                  throw new Error(
                    `Price ID ${priceId} in checkout session is not a subscription plan`
                  );
                }
                plan = getPlanForPriceId(basePriceId);
                const planMetadata = resolvePlanOrPack(basePriceId);
                planKey = planMetadata?.type === 'plan' ? planMetadata.key : undefined;
              } catch (error) {
                console.error(
                  `[WEBHOOK_ERROR] Checkout session plan resolution failed: ${priceId}`,
                  {
                    error: error instanceof Error ? error.message : error,
                    subscriptionId,
                    sessionId: session.id,
                    userId,
                  }
                );
                // Don't return — analytics (purchase_confirmed, checkout_completed, revenue)
                // must still fire even if credit allocation is deferred to subscription.created.
                // Credit allocation will be handled by the subscription.created or
                // invoice.payment_succeeded fallback.
              }
              if (plan) {
                await this.syncSubscriptionStateFromCheckout({
                  userId,
                  customerId,
                  subscription,
                  priceId: basePriceId,
                  planKey: planKey ?? plan.key,
                });

                // Add initial credits for the first month.
                // Always use invoice_${invoiceId} as ref_id so both this handler and
                // invoice.payment_succeeded share the same dedup key. If session.invoice
                // is unexpectedly null, skip here — invoice.payment_succeeded will add
                // credits with the correct invoice ref_id and no double-credit can occur.
                if (!invoiceId) {
                  console.warn(
                    `[CHECKOUT_WARN] session.invoice is null for subscription ${subscriptionId}; ` +
                      `deferring credit allocation to invoice.payment_succeeded`,
                    { sessionId: session.id, userId }
                  );
                } else {
                  const refId = `invoice_${invoiceId}`;

                  if (configuredApplicationDatabase('SUBSCRIPTION_LIFECYCLE_ON_D1')) {
                    // Same idempotent reference as invoice.paid (invoice_<id>). Legacy
                    // add_subscription_credits granted the full first month: no rollover cap,
                    // no expiry. A cap would zero Business (maxRollover 0) and subscribers
                    // holding purchased credits.
                    await applyD1SubscriptionInvoice(
                      userId,
                      invoiceId,
                      plan.creditsPerMonth,
                      Number.MAX_SAFE_INTEGER,
                      'never',
                      plan.name
                    );
                  } else {
                    // Check if credits were already added (e.g., by invoice.payment_succeeded fallback)
                    // This prevents double-crediting if Stripe retries this event after invoice handler ran
                    const { data: existingCredit } = await supabaseAdmin
                      .from('credit_transactions')
                      .select('id')
                      .eq('reference_id', refId)
                      .limit(1)
                      .maybeSingle();

                    if (existingCredit) {
                      console.log(
                        `[CHECKOUT_SKIP] Credits already added for ref ${refId} - skipping to prevent double allocation`
                      );
                    } else {
                      const { error } = await supabaseAdmin.rpc('add_subscription_credits', {
                        target_user_id: userId,
                        amount: plan.creditsPerMonth,
                        ref_id: refId,
                        description: `Initial subscription credits - ${plan.name} plan - ${plan.creditsPerMonth} credits`,
                      });

                      if (error) {
                        console.error('Error adding initial subscription credits:', error);
                        throw new Error(
                          `Failed to add initial subscription credits for session ${session.id}: ${error.message}`
                        );
                      } else {
                        console.log(
                          `Added ${plan.creditsPerMonth} initial subscription credits to user ${userId} for ${plan.name} plan`
                        );
                      }
                    }
                  }
                }
              }

              // Send payment success email for subscription
              const subEmail = session.customer_email || session.customer_details?.email;
              if (!subEmail) {
                console.warn('No customer email available for subscription payment email');
              } else
                try {
                  const emailService = getEmailService();
                  await emailService.send({
                    to: subEmail,
                    template: 'payment-success',
                    data: {
                      userName: session.customer_details?.name || 'there',
                      amount: `$${(session.amount_total || 0) / 100}`,
                      planName: planKey,
                      receiptUrl: (session as unknown as { receipt_url?: string }).receipt_url,
                    },
                    userId,
                  });
                } catch (emailError) {
                  // Log but don't fail the webhook
                  console.error('Failed to send subscription payment email:', emailError);
                }
            }
          }
        } catch (error) {
          console.error('Error processing subscription checkout:', error);
          throw error;
        }
      }
    } else if (session.mode === 'payment') {
      // PIX and other async payment methods: checkout.session.completed fires with
      // payment_status='unpaid'. Defer credit allocation to async_payment_succeeded.
      if (session.payment_status !== 'paid') {
        const paymentMethodType = session.payment_method_types?.[0] || 'card';
        await trackServerEvent(
          'checkout_completed',
          {
            purchaseType: 'credit_pack',
            pack: session.metadata?.pack_key,
            amountCents,
            amount: amountCents,
            paymentMethod: paymentMethodType === 'card' ? 'stripe_card' : paymentMethodType,
            sessionId: session.id,
            currency: (session.currency ?? 'usd').toLowerCase(),
            paymentStatus,
            pricingRegion: session.metadata?.pricing_region || 'standard',
            ...this.getCheckoutAttributionProperties(session),
          },
          amplitudeOpts
        );
        console.log(
          `[CHECKOUT_ASYNC_PAYMENT] Session ${session.id} payment_status='${session.payment_status}' — deferring to checkout.session.async_payment_succeeded`
        );
        return;
      }
      purchaseType = 'credit_pack';
      packKey = session.metadata?.pack_key;
      // Handle credit pack purchase
      await this.handleCreditPackPurchase(session, userId);
      if (d1Checkout) await this.activateAutoTopUpConsent(session, userId);

      // Handle engagement discount redemption (if applied)
      if (session.metadata?.engagement_discount_applied === 'true') {
        try {
          const redeemResult = await redeemDiscount(userId);
          if (redeemResult.success) {
            console.log(`[ENGAGEMENT_DISCOUNT] Discount redeemed for user ${userId}`);

            // Track redemption event
            await trackServerEvent(
              'engagement_discount_redeemed',
              {
                pack: packKey || 'unknown',
                discountPercent: parseInt(session.metadata?.engagement_discount_percent || '0', 10),
                amountCents: session.amount_total || 0,
                sessionId: session.id,
              },
              amplitudeOpts
            );
          } else {
            console.warn(
              `[ENGAGEMENT_DISCOUNT] Failed to redeem discount for user ${userId}:`,
              redeemResult.error
            );
          }
        } catch (redeemError) {
          // Log but don't fail the webhook - purchase is already complete
          console.error('[ENGAGEMENT_DISCOUNT] Error redeeming discount:', redeemError);
        }
      }
    } else {
      console.warn(
        `Unexpected checkout mode: ${session.mode} for session ${session.id}. Expected 'subscription' or 'payment'.`
      );
    }

    // Track checkout completed event
    if (purchaseType) {
      // Get payment method from session (Stripe Checkout uses 'card' by default)
      // Payment method details are in session.payment_method_types
      const paymentMethodType = session.payment_method_types?.[0] || 'card';
      const paymentMethod = paymentMethodType === 'card' ? 'stripe_card' : paymentMethodType;

      // Extract pricing region and discount from session metadata
      const pricingRegion = session.metadata?.pricing_region || 'standard';
      const discountPercent = parseInt(
        session.metadata?.effective_discount_percent || session.metadata?.discount_percent || '0',
        10
      );

      await trackServerEvent(
        'checkout_completed',
        {
          purchaseType,
          planTier: planKey,
          pack: packKey,
          amountCents,
          amount: amountCents,
          paymentMethod,
          sessionId: session.id,
          currency: (session.currency ?? 'usd').toLowerCase(),
          paymentStatus,
          pricingRegion,
          discountPercent,
          ...this.getCheckoutAttributionProperties(session),
        },
        amplitudeOpts
      );

      if (paymentConfirmed) {
        await trackPaymentRecovered({
          userId,
          candidateFailureObjectIds: [paymentIntentId, invoiceId, session.id].filter(
            (value): value is string => Boolean(value)
          ),
          sourceObjectId,
          purchaseType,
          amountCents,
          currency: (session.currency ?? 'usd').toLowerCase(),
          recoveryChannel: 'checkout_retry',
        });

        // purchase_confirmed is the canonical "purchase happened" event for funnel analysis.
        // Fired server-side so it captures confirmed payments independent of browser redirects.
        await trackServerEvent(
          'purchase_confirmed',
          {
            purchaseType,
            sessionId: session.id,
            pricingRegion,
            discountPercent,
            planTier: planKey,
            pack: packKey,
            amountCents,
            amount: amountCents,
            revenue: amountCents / 100,
            currency: (session.currency ?? 'usd').toLowerCase(),
            stripePaymentIntentId: paymentIntentId,
            stripeCheckoutSessionId: session.id,
            invoiceId,
            sourceObjectId,
            stripeCustomerId:
              typeof session.customer === 'string'
                ? session.customer
                : session.customer?.id || null,
            priceId: session.metadata?.price_id || null,
            uiMode: session.metadata?.checkout_ui_mode || null,
            ...this.getCheckoutAttributionProperties(session),
          },
          billingAnalyticsOpts
        );

        await this.recordCheckoutExperimentReward(session, amountCents, userId);

        // Update user properties in Amplitude for subscription purchases.
        if (purchaseType === 'subscription' && planKey) {
          const billingInterval =
            session.mode === 'subscription'
              ? (
                  session as {
                    subscription?: {
                      items?: { data?: { price?: { recurring?: { interval?: string } } }[] };
                    };
                  }
                ).subscription?.items?.data?.[0]?.price?.recurring?.interval || 'month'
              : 'month';

          await trackServerEvent(
            '$identify',
            {
              $set: {
                plan: planKey,
                subscription_status: 'active',
                subscription_started_at: new Date().toISOString(),
                billing_interval: billingInterval === 'month' ? 'monthly' : billingInterval,
              },
            },
            { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
          );
        }

        await trackRevenue(
          {
            userId,
            amountCents,
            productId:
              purchaseType === 'subscription'
                ? `subscription_${planKey ?? 'unknown'}_monthly`
                : `credit_pack_${packKey ?? 'unknown'}`,
            purchaseType,
            currency: (session.currency ?? 'usd').toLowerCase(),
            sourceObjectId,
            lifecycleAction: 'purchase_initial',
          },
          billingAnalyticsOpts
        );

        await getEmailLifecycleService().recordPurchaseAttribution(userId, {
          purchaseType,
          sessionId: session.id,
          amountCents,
          planKey,
          packKey,
        });

        await getRevenueRecoveryService()
          .markUserConverted({
            userId,
            purchaseType,
            stripeCheckoutSessionId: session.id,
            amountCents,
            planKey,
            packKey,
          })
          .catch(error => {
            console.error('[RECOVERY_INTENT] Failed to mark user converted', {
              userId,
              sessionId: session.id,
              error: error instanceof Error ? error.message : String(error),
            });
          });

        // Record bandit conversion so Thompson Sampling can update arm stats.
        const banditArmIdRaw = session.metadata?.bandit_arm_id;
        if (banditArmIdRaw) {
          const banditArmId = parseInt(banditArmIdRaw, 10);
          if (!isNaN(banditArmId) && banditArmId > 0) {
            await recordBanditConversion(banditArmId, amountCents, session.id);
          }
        }
      }
    }
  }

  /**
   * Handle PIX / async payment confirmation.
   * Fires on checkout.session.async_payment_succeeded — grants credits after the
   * customer completes the PIX transfer (up to 1 hour after checkout).
   */
  static async handleAsyncPaymentSucceeded(session: Stripe.Checkout.Session): Promise<void> {
    if (session.mode !== 'payment') {
      console.warn(
        `[ASYNC_PAYMENT_SUCCEEDED] Unexpected mode '${session.mode}' for session ${session.id}`
      );
      return;
    }

    const userId = await this.resolveCheckoutSessionUserId(session);
    const amplitudeOpts = this.buildAmplitudeOpts(session, userId);
    console.log(`[ASYNC_PAYMENT_SUCCEEDED] Session ${session.id} for user ${userId}`);

    const packKey = session.metadata?.pack_key;
    const amountCents = session.amount_total || 0;
    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id || null;
    const sourceObjectId = paymentIntentId || session.id;
    const billingAnalyticsOpts: IServerTrackOptions = {
      ...amplitudeOpts,
      sourceObjectId,
      lifecycleAction: 'purchase_initial',
      deduplicate: true,
    };

    if (amountCents > 0) {
      await trackPaymentRecovered({
        userId,
        candidateFailureObjectIds: [paymentIntentId, session.id].filter((value): value is string =>
          Boolean(value)
        ),
        sourceObjectId,
        purchaseType: 'credit_pack',
        amountCents,
        currency: (session.currency ?? 'usd').toLowerCase(),
        recoveryChannel: 'async_checkout_retry',
      });
    }

    await this.handleCreditPackPurchase(session, userId);
    await this.activateAutoTopUpConsent(session, userId);

    if (session.metadata?.engagement_discount_applied === 'true') {
      try {
        const redeemResult = await redeemDiscount(userId);
        if (redeemResult.success) {
          console.log(`[ENGAGEMENT_DISCOUNT] Discount redeemed for user ${userId}`);
          await trackServerEvent(
            'engagement_discount_redeemed',
            {
              pack: packKey || 'unknown',
              discountPercent: parseInt(session.metadata?.engagement_discount_percent || '0', 10),
              amountCents,
              sessionId: session.id,
            },
            amplitudeOpts
          );
        } else {
          console.warn(
            `[ENGAGEMENT_DISCOUNT] Failed to redeem discount for user ${userId}:`,
            redeemResult.error
          );
        }
      } catch (redeemError) {
        console.error('[ENGAGEMENT_DISCOUNT] Error redeeming discount:', redeemError);
      }
    }

    const paymentMethodType = session.payment_method_types?.[0] || 'pix';
    const paymentMethod = paymentMethodType === 'card' ? 'stripe_card' : paymentMethodType;
    const pricingRegion = session.metadata?.pricing_region || 'standard';
    const discountPercent = parseInt(
      session.metadata?.effective_discount_percent || session.metadata?.discount_percent || '0',
      10
    );

    await trackServerEvent(
      'checkout_completed',
      {
        purchaseType: 'credit_pack',
        pack: packKey,
        amountCents,
        amount: amountCents,
        paymentMethod,
        sessionId: session.id,
        currency: (session.currency ?? 'usd').toLowerCase(),
        paymentStatus: 'paid',
        pricingRegion,
        discountPercent,
        ...this.getCheckoutAttributionProperties(session),
      },
      amplitudeOpts
    );

    if (amountCents <= 0) return;

    await trackServerEvent(
      'purchase_confirmed',
      {
        purchaseType: 'credit_pack',
        sessionId: session.id,
        pricingRegion,
        discountPercent,
        pack: packKey,
        amountCents,
        amount: amountCents,
        revenue: amountCents / 100,
        currency: (session.currency ?? 'usd').toLowerCase(),
        stripePaymentIntentId: paymentIntentId,
        stripeCheckoutSessionId: session.id,
        sourceObjectId,
        stripeCustomerId:
          typeof session.customer === 'string' ? session.customer : session.customer?.id || null,
        priceId: session.metadata?.price_id || null,
        uiMode: session.metadata?.checkout_ui_mode || null,
        ...this.getCheckoutAttributionProperties(session),
      },
      billingAnalyticsOpts
    );

    await this.recordCheckoutExperimentReward(session, amountCents, userId);

    await trackRevenue(
      {
        userId,
        amountCents,
        productId: `credit_pack_${packKey ?? 'unknown'}`,
        purchaseType: 'credit_pack',
        currency: (session.currency ?? 'usd').toLowerCase(),
        sourceObjectId,
        lifecycleAction: 'purchase_initial',
      },
      billingAnalyticsOpts
    );

    await getRevenueRecoveryService()
      .markUserConverted({
        userId,
        purchaseType: 'credit_pack',
        stripeCheckoutSessionId: session.id,
        amountCents,
        packKey,
      })
      .catch(error => {
        console.error('[RECOVERY_INTENT] Failed to mark async payment user converted', {
          userId,
          sessionId: session.id,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    const banditArmIdRaw = session.metadata?.bandit_arm_id;
    if (banditArmIdRaw) {
      const banditArmId = parseInt(banditArmIdRaw, 10);
      if (!isNaN(banditArmId) && banditArmId > 0) {
        await recordBanditConversion(banditArmId, amountCents, session.id);
      }
    }
  }

  /**
   * Handle PIX / async payment failure.
   * Fires on checkout.session.async_payment_failed — no credits granted.
   */
  static async handleAsyncPaymentFailed(session: Stripe.Checkout.Session): Promise<void> {
    let userId: string;
    try {
      userId = await this.resolveCheckoutSessionUserId(session);
    } catch {
      console.warn(`[ASYNC_PAYMENT_FAILED] Session ${session.id} — could not resolve user`);
      return;
    }
    console.warn(`[ASYNC_PAYMENT_FAILED] Session ${session.id} for user ${userId}`);
    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id || null;
    await recordPaymentFailure({
      failureObjectId: paymentIntentId || session.id,
      userId,
      purchaseType: 'credit_pack',
      amountCents: session.amount_total || 0,
      currency: (session.currency ?? 'usd').toLowerCase(),
      failureType: 'async_payment_failed',
      recoveryChannel: 'async_checkout_retry',
    });
    await trackServerEvent(
      'checkout_async_payment_failed',
      {
        sessionId: session.id,
        packKey: session.metadata?.pack_key,
        amountCents: session.amount_total || 0,
        currency: (session.currency ?? 'usd').toLowerCase(),
      },
      this.buildAmplitudeOpts(session, userId)
    );
    await trackServerEvent(
      'payment_failed',
      {
        errorType: 'async_payment_failed',
        attemptCount: 1,
        customerId: this.getStripeCustomerId(session.customer),
        sourceObjectId: session.id,
        amountCents: session.amount_total || 0,
        currency: (session.currency ?? 'usd').toLowerCase(),
        purchaseType: 'credit_pack',
      },
      {
        ...this.buildAmplitudeOpts(session, userId),
        sourceObjectId: session.id,
        lifecycleAction: 'payment_failed',
        deduplicate: true,
      }
    );
  }

  static async handleCheckoutSessionExpired(session: Stripe.Checkout.Session): Promise<void> {
    const consentVersion = session.metadata?.auto_top_up_consent_version;
    const database = configuredApplicationDatabase('CHECKOUT_ON_D1');
    if (!database) {
      const { error: consentCleanupError } = await supabaseAdmin
        .from('auto_top_up_checkout_consents')
        .delete()
        .eq('checkout_session_id', session.id);
      if (consentCleanupError) {
        console.error('[AUTO_TOP_UP_CONSENT_CLEANUP_FAILED]', consentCleanupError);
      }
      if (consentVersion) {
        const { error: versionCleanupError } = await supabaseAdmin
          .from('auto_top_up_checkout_consents')
          .delete()
          .eq('consent_version', consentVersion);
        if (versionCleanupError) {
          console.error('[AUTO_TOP_UP_CONSENT_CLEANUP_FAILED]', versionCleanupError);
        }
      }
    }

    let userId: string;
    try {
      userId = await this.resolveCheckoutSessionUserId(session);
    } catch {
      console.warn(`[CHECKOUT_SESSION_EXPIRED] Session ${session.id} - could not resolve user`);
      return;
    }

    const customerId = this.getStripeCustomerId(session.customer);
    if (database && consentVersion && customerId) {
      await expireD1AutoTopUpConsent(database, {
        userId,
        customerId,
        consentVersion,
        sessionId: session.id,
      });
    }
    const metadataType = session.metadata?.type;
    const selectedType = metadataType === 'pack' ? 'credit_pack' : 'subscription';
    const selectedKey =
      metadataType === 'pack' ? session.metadata?.pack_key : session.metadata?.plan_key;
    const created = typeof session.created === 'number' ? session.created : null;
    const expiresAt = typeof session.expires_at === 'number' ? session.expires_at : null;
    const timeSpentMs =
      created !== null && expiresAt !== null && expiresAt >= created
        ? (expiresAt - created) * 1000
        : 0;

    trackServerEvent(
      'checkout_abandoned',
      {
        source: 'stripe_webhook',
        method: 'session_expired',
        step: 'stripe_embed',
        priceId: session.metadata?.price_id || 'unknown',
        plan: session.metadata?.plan_key || 'free',
        pricingRegion: session.metadata?.pricing_region || 'standard',
        selectedType,
        selectedKey: selectedKey || 'unknown',
        sessionId: session.id,
        stripeCheckoutSessionId: session.id,
        stripeCustomerId: customerId,
        checkoutOpened: true,
        timeSpentMs,
      },
      this.buildAmplitudeOpts(session, userId)
    ).catch(err =>
      console.error('[ANALYTICS] Failed to track checkout.session.expired event', err)
    );
  }

  static async handlePaymentIntentFailed(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    if (await this.failAutoTopUpAttempt(paymentIntent)) return;
    let userId: string;
    try {
      userId = await this.resolvePaymentIntentUserId(paymentIntent);
    } catch {
      console.warn(
        `[PAYMENT_INTENT_FAILED] PaymentIntent ${paymentIntent.id} - could not resolve user`
      );
      return;
    }

    const customerId = this.getStripeCustomerId(paymentIntent.customer);
    const lastPaymentError = paymentIntent.last_payment_error;
    const declineReason = lastPaymentError?.decline_code || lastPaymentError?.code || 'generic';
    const metadataType = paymentIntent.metadata?.type;
    const purchaseType =
      metadataType === 'plan'
        ? 'subscription'
        : metadataType === 'pack'
          ? 'credit_pack'
          : 'unknown';

    await recordPaymentFailure({
      failureObjectId: paymentIntent.id,
      userId,
      purchaseType,
      amountCents: paymentIntent.amount,
      currency: (paymentIntent.currency ?? 'usd').toLowerCase(),
      failureType: this.normalizePaymentErrorType(declineReason),
      recoveryChannel: 'payment_intent_retry',
    });

    trackServerEvent(
      'payment_failed',
      {
        priceId: paymentIntent.metadata?.price_id || 'unknown',
        plan: paymentIntent.metadata?.plan_key || 'free',
        customerId,
        attemptCount: 1,
        stripePaymentIntentId: paymentIntent.id,
        stripeCustomerId: customerId,
        amountCents: paymentIntent.amount,
        amount: paymentIntent.amount,
        currency: (paymentIntent.currency ?? 'usd').toLowerCase(),
        sourceObjectId: paymentIntent.id,
        purchaseType: purchaseType,
        decline_reason: declineReason,
        errorType: this.normalizePaymentErrorType(declineReason),
        errorMessage: this.sanitizeStripeErrorMessage(lastPaymentError?.message),
      },
      {
        ...this.buildAmplitudeOptsFromMetadata(paymentIntent.metadata, userId),
        sourceObjectId: paymentIntent.id,
        lifecycleAction: 'payment_failed',
        deduplicate: true,
      }
    ).catch(err =>
      console.error('[ANALYTICS] Failed to track payment_intent.payment_failed event', err)
    );
  }

  private static async activateAutoTopUpConsent(
    session: Stripe.Checkout.Session,
    userId: string
  ): Promise<void> {
    const consentVersion = session.metadata?.auto_top_up_consent_version;
    if (!consentVersion || session.payment_status !== 'paid') return;

    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id;
    if (!paymentIntentId) return;
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
    const paymentMethodId =
      typeof paymentIntent.payment_method === 'string'
        ? paymentIntent.payment_method
        : paymentIntent.payment_method?.id;
    const customerId = this.getStripeCustomerId(session.customer);
    if (!paymentMethodId || !customerId) return;

    const database = configuredApplicationDatabase('CHECKOUT_ON_D1');
    if (database) {
      if (
        session.mode !== 'payment' ||
        paymentIntent.id !== paymentIntentId ||
        this.getStripeCustomerId(paymentIntent.customer) !== customerId ||
        paymentIntent.status !== 'succeeded' ||
        paymentIntent.setup_future_usage !== 'off_session' ||
        paymentIntent.metadata?.user_id !== userId ||
        paymentIntent.metadata?.auto_top_up_consent_version !== consentVersion
      ) {
        throw new Error('Auto top-up payment did not match the checkout consent');
      }
      if (
        await activateD1AutoTopUpConsent(
          database,
          { userId, sessionId: session.id, consentVersion, customerId },
          paymentMethodId
        )
      ) {
        await trackServerEvent(
          'auto_top_up_opted_in',
          { checkoutSessionId: session.id },
          this.buildAmplitudeOptsFromMetadata(session.metadata, userId)
        );
      }
      return;
    }

    const { data: consent, error: consentError } = await supabaseAdmin
      .from('auto_top_up_checkout_consents')
      .select('threshold_credits, pack_key, stripe_price_id, stripe_customer_id')
      .eq('user_id', userId)
      .eq('consent_version', consentVersion)
      .eq('checkout_session_id', session.id)
      .eq('stripe_customer_id', customerId)
      .maybeSingle();
    if (consentError) {
      throw new Error(`Unable to load auto top-up consent: ${consentError.message}`);
    }
    if (!consent) return;

    const { error: settingsError } = await supabaseAdmin.from('auto_top_up_settings').upsert(
      {
        user_id: userId,
        enabled: true,
        pending_enabled: false,
        threshold_credits: consent.threshold_credits,
        pack_key: consent.pack_key,
        stripe_price_id: consent.stripe_price_id,
        stripe_customer_id: customerId,
        stripe_payment_method_id: paymentMethodId,
        consent_version: consentVersion,
        checkout_session_id: session.id,
        consented_at: new Date().toISOString(),
        consecutive_failures: 0,
        failure_reason: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
    if (settingsError)
      throw new Error(`Unable to activate auto top-up consent: ${settingsError.message}`);
    const { error: deleteError } = await supabaseAdmin
      .from('auto_top_up_checkout_consents')
      .delete()
      .eq('consent_version', consentVersion);
    if (deleteError)
      throw new Error(`Unable to finalize auto top-up consent: ${deleteError.message}`);
    await trackServerEvent(
      'auto_top_up_opted_in',
      { checkoutSessionId: session.id },
      this.buildAmplitudeOptsFromMetadata(session.metadata, userId)
    );
  }

  static async handlePaymentIntentSucceeded(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    if (paymentIntent.metadata?.auto_top_up !== 'true') return;
    const attemptId = paymentIntent.metadata.auto_top_up_attempt_id;
    const userId = paymentIntent.metadata.auto_top_up_user_id;
    if (!attemptId || !userId) throw new Error('Invalid auto top-up PaymentIntent metadata');

    const database = configuredApplicationDatabase('AUTO_TOP_UP_SETTLEMENT_ON_D1');
    const { attempt, fresh } = database
      ? await settleD1AutoTopUpSuccess(database, paymentIntent, userId, attemptId)
      : await this.settleLegacyAutoTopUpSuccess(paymentIntent, userId, attemptId);
    if (paymentIntent.amount_received > 0) {
      await trackPaymentRecovered({
        userId,
        candidateFailureObjectIds: [paymentIntent.id],
        sourceObjectId: paymentIntent.id,
        purchaseType: 'credit_pack',
        amountCents: paymentIntent.amount_received,
        currency: paymentIntent.currency,
        recoveryChannel: 'auto_top_up_retry',
      });
    }
    if (!fresh) return;
    const billingAnalyticsOpts: IServerTrackOptions = {
      ...this.buildAmplitudeOptsFromMetadata(paymentIntent.metadata, userId),
      sourceObjectId: paymentIntent.id,
      lifecycleAction: 'auto_top_up',
      deduplicate: true,
    };
    await trackServerEvent(
      'auto_top_up_succeeded',
      {
        attemptId,
        packKey: attempt.pack_key,
        amountCents: paymentIntent.amount_received,
        amount: paymentIntent.amount_received,
        currency: paymentIntent.currency.toLowerCase(),
        sourceObjectId: paymentIntent.id,
      },
      billingAnalyticsOpts
    );
    await trackServerEvent(
      'purchase_confirmed',
      {
        purchaseType: 'credit_pack',
        amountCents: paymentIntent.amount_received,
        amount: paymentIntent.amount_received,
        revenue: paymentIntent.amount_received / 100,
        currency: paymentIntent.currency.toLowerCase(),
        pack: attempt.pack_key,
        priceId: paymentIntent.metadata.auto_top_up_price_id || null,
        sourceObjectId: paymentIntent.id,
        stripePaymentIntentId: paymentIntent.id,
      },
      billingAnalyticsOpts
    );
    await trackRevenue(
      {
        userId,
        amountCents: paymentIntent.amount_received,
        productId: `credit_pack_${attempt.pack_key}`,
        purchaseType: 'credit_pack',
        currency: paymentIntent.currency.toLowerCase(),
        sourceObjectId: paymentIntent.id,
        lifecycleAction: 'auto_top_up',
      },
      billingAnalyticsOpts
    );

    const email = database
      ? await readD1BillingEmail(database, userId)
      : (await supabaseAdmin.auth.admin.getUserById(userId)).data.user?.email;
    if (email) {
      await getEmailService()
        .send({
          to: email,
          userId,
          type: 'transactional',
          template: 'payment-success',
          data: {
            amount: new Intl.NumberFormat('en-US', {
              style: 'currency',
              currency: paymentIntent.currency.toUpperCase(),
            }).format(paymentIntent.amount_received / 100),
            credits: attempt.credits,
          },
        })
        .catch(error => console.error('[AUTO_TOP_UP_EMAIL_FAILED]', error));
    }
  }

  private static async settleLegacyAutoTopUpSuccess(
    paymentIntent: Stripe.PaymentIntent,
    userId: string,
    attemptId: string
  ) {
    const { data: attempt, error: attemptError } = await supabaseAdmin
      .from('auto_top_up_attempts')
      .select('amount_cents, currency, status, pack_key, credits')
      .eq('id', attemptId)
      .eq('user_id', userId)
      .eq('stripe_payment_intent_id', paymentIntent.id)
      .maybeSingle();
    if (attemptError || !attempt) throw new Error('Unknown auto top-up attempt');
    if (
      attempt.amount_cents !== paymentIntent.amount_received ||
      attempt.currency !== paymentIntent.currency
    )
      throw new Error('Auto top-up amount mismatch');

    if (
      !attempt.pack_key ||
      !attempt.credits ||
      attempt.pack_key !== paymentIntent.metadata.auto_top_up_pack_key
    )
      throw new Error('Invalid auto top-up pack');

    const { data: finalized, error: finalizeError } = await supabaseAdmin.rpc(
      'finalize_auto_top_up_attempt',
      { p_attempt_id: attemptId, p_payment_intent_id: paymentIntent.id, p_credits: attempt.credits }
    );
    if (finalizeError || !finalized) throw new Error('Unable to finalize auto top-up attempt');
    return { attempt, fresh: attempt.status !== 'succeeded' };
  }

  private static async failAutoTopUpAttempt(paymentIntent: Stripe.PaymentIntent): Promise<boolean> {
    if (paymentIntent.metadata?.auto_top_up !== 'true') return false;
    const attemptId = paymentIntent.metadata.auto_top_up_attempt_id;
    const userId = paymentIntent.metadata.auto_top_up_user_id;
    if (!attemptId || !userId) return true;
    const reason = paymentIntent.last_payment_error?.decline_code || 'payment_failed';
    const database = configuredApplicationDatabase('AUTO_TOP_UP_SETTLEMENT_ON_D1');
    let failures: number | null;
    if (database) {
      failures = await settleD1AutoTopUpFailure(database, paymentIntent, userId, attemptId, reason);
      if (failures === null) return true;
    } else {
      const { data: legacyFailures, error: failureError } = await supabaseAdmin.rpc(
        'finalize_auto_top_up_failure',
        { p_attempt_id: attemptId, p_payment_intent_id: paymentIntent.id, p_error_class: reason }
      );
      if (failureError)
        throw new Error(`Unable to finalize auto top-up failure: ${failureError.message}`);
      failures = legacyFailures;
    }
    await recordPaymentFailure({
      failureObjectId: paymentIntent.id,
      userId,
      purchaseType: 'credit_pack',
      amountCents: paymentIntent.amount,
      currency: paymentIntent.currency,
      failureType: reason,
      recoveryChannel: 'auto_top_up_retry',
    });
    if (typeof failures !== 'number') return true;
    await trackServerEvent(
      'auto_top_up_declined',
      { attemptId, declineReason: reason, consecutiveFailures: failures },
      this.buildAmplitudeOptsFromMetadata(paymentIntent.metadata, userId)
    );

    await notifyAutoTopUpFailure(userId, failures, attemptId, database).catch(error =>
      console.error('[AUTO_TOP_UP_EMAIL_FAILED]', error)
    );
    return true;
  }

  /**
   * Handle a declined charge (charge.failed webhook).
   * Tracks payment_failed for one-time credit pack payments; subscription failures come
   * via invoice.payment_failed which is already handled by InvoiceHandler.
   */
  static async handleChargeFailed(charge: Stripe.Charge): Promise<void> {
    // Only track one-time payment declines; subscription invoice failures go via InvoiceHandler
    if ((charge as IStripeChargeExtended).invoice) return;

    const customerId =
      typeof charge.customer === 'string' ? charge.customer : charge.customer?.id || null;
    if (!customerId) return;

    // Lookup errors stay non-fatal here, as before.
    const profile = await this.findProfileByCustomer(customerId, 'charge').catch(() => null);
    const userId = profile?.id;
    if (!userId) return;

    const declineCode = charge.failure_code || charge.outcome?.reason || 'generic';
    const sourceObjectId =
      typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.id;
    await recordPaymentFailure({
      failureObjectId: sourceObjectId,
      userId,
      purchaseType: 'credit_pack',
      amountCents: charge.amount,
      currency: charge.currency,
      failureType: declineCode,
      recoveryChannel: 'charge_retry',
    });
    trackServerEvent(
      'payment_failed',
      {
        stripePaymentIntentId:
          typeof charge.payment_intent === 'string' ? charge.payment_intent : null,
        sourceObjectId,
        amountCents: charge.amount,
        amount: charge.amount,
        currency: (charge.currency ?? 'usd').toLowerCase(),
        decline_reason: declineCode,
        errorType: declineCode.includes('insufficient_funds')
          ? 'insufficient_funds'
          : declineCode.includes('expired')
            ? 'expired_card'
            : 'card_declined',
        errorMessage: charge.failure_message || 'Card declined',
        customerId,
        purchaseType: 'credit_pack',
      },
      {
        apiKey: serverEnv.AMPLITUDE_API_KEY,
        userId,
        sourceObjectId,
        lifecycleAction: 'payment_failed',
        deduplicate: true,
      }
    ).catch(err => console.error('[ANALYTICS] Failed to track charge.failed event', err));
  }

  /**
   * Handle one-time credit pack purchase
   * MEDIUM-14 FIX: Verify credits from price config, not session metadata
   */
  private static async handleCreditPackPurchase(
    session: Stripe.Checkout.Session,
    userId: string
  ): Promise<void> {
    const packKey = session.metadata?.pack_key;
    const priceIdFromMetadata = session.metadata?.price_id;

    // Get price ID from line items (authoritative source)
    let priceId = priceIdFromMetadata;
    if (session.line_items?.data?.[0]?.price?.id) {
      priceId = session.line_items.data[0].price.id;
    }

    // MEDIUM-14 FIX: Verify credits from price config, not trusted from metadata
    let credits: number;
    if (priceId) {
      try {
        const resolved = resolvePlanOrPack(priceId);
        if (resolved && resolved.type === 'pack' && resolved.credits) {
          credits = resolved.credits;
          console.log(
            `[CREDIT_PACK] Verified credits from price config: ${credits} (price_id: ${priceId})`
          );
        } else {
          // Fall back to metadata but log a warning
          credits = parseInt(session.metadata?.credits || '0', 10);
          console.warn(
            `[CREDIT_PACK] Could not verify credits from price config, using metadata: ${credits}`
          );
        }
      } catch {
        // Fall back to metadata but log a warning
        credits = parseInt(session.metadata?.credits || '0', 10);
        console.warn(
          `[CREDIT_PACK] Price ID ${priceId} not found in config, using metadata: ${credits}`
        );
      }
    } else {
      // Fall back to metadata if no price ID available
      credits = parseInt(session.metadata?.credits || '0', 10);
      console.warn(`[CREDIT_PACK] No price ID available, using metadata credits: ${credits}`);
    }

    if (!credits || credits <= 0) {
      console.error(`Invalid credits for credit pack purchase: ${credits}`);
      return;
    }

    // Refunds and imported grants use the same payment reference.
    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id;
    const reference = paymentIntentId ? `pi_${paymentIntentId}` : `session_${session.id}`;
    const description = `Credit pack purchase - ${packKey || 'unknown'} - ${credits} credits`;

    try {
      const cloudflare = configuredCreditAuthority<{
        addPurchasedCredits(
          userId: string,
          amount: number,
          reference: string,
          description: string
        ): Promise<number>;
        flush(): Promise<void>;
      }>('CREDIT_PACK_WRITES_ON_DO');
      if (cloudflare) {
        await cloudflare.authority.addPurchasedCredits(userId, credits, reference, description);
        await cloudflare.authority.flush();
      } else {
        const { error } = await supabaseAdmin.rpc('add_purchased_credits', {
          target_user_id: userId,
          amount: credits,
          ref_id: reference,
          description,
        });
        if (error) throw error;
      }

      console.log(`Added ${credits} purchased credits to user ${userId} (pack: ${packKey})`);

      const amountCents = session.amount_total || 0;
      const cpAmplitudeOpts = this.buildAmplitudeOpts(session, userId);
      await trackServerEvent(
        'credit_pack_purchased',
        {
          pack: packKey || 'unknown',
          credits,
          amountCents,
          revenue: amountCents / 100,
          currency: session.currency ?? 'usd',
          pricingRegion: session.metadata?.pricing_region || 'standard',
          purchaseType: 'credit_pack',
          stripePaymentIntentId:
            typeof session.payment_intent === 'string'
              ? session.payment_intent
              : (session.payment_intent as Stripe.PaymentIntent | null)?.id || null,
          stripeCustomerId:
            typeof session.customer === 'string'
              ? session.customer
              : (session.customer as Stripe.Customer | null)?.id || null,
        },
        cpAmplitudeOpts
      );
    } catch (error) {
      console.error('Failed to process credit purchase:', error);
      throw error; // Re-throw for webhook retry
    }

    // Send payment success email for credit pack
    const packEmail = session.customer_email || session.customer_details?.email;
    if (!packEmail) {
      console.warn('No customer email available for credit pack payment email');
    } else
      try {
        const emailService = getEmailService();
        await emailService.send({
          to: packEmail,
          template: 'payment-success',
          data: {
            userName: session.customer_details?.name || 'there',
            amount: `$${(session.amount_total || 0) / 100}`,
            credits,
            receiptUrl: (session as unknown as { receipt_url?: string }).receipt_url,
          },
          userId,
        });
      } catch (emailError) {
        // Log but don't fail the webhook
        console.error('Failed to send credit pack payment email:', emailError);
      }
  }

  private static async refundOwner(
    database: IAccountDatabase | undefined,
    customerId: string | null
  ) {
    if (database) {
      const [profiles] = await database.batch([
        database.prepare('SELECT id FROM profiles WHERE stripe_customer_id = ?').bind(customerId),
      ]);
      return profiles.results[0] as { id: string } | undefined;
    }
    const { data } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('stripe_customer_id', customerId)
      .maybeSingle();
    return data;
  }

  private static async clawbackD1Refund(userId: string, references: string[], reason: string) {
    const binding = configuredCreditAuthority<{
      clawbackCreditGrant(
        userId: string,
        reference: string,
        reason: string
      ): Promise<{ outcome: 'missing' | 'clawed_back' | 'replayed' }>;
      flush(): Promise<void>;
    }>();
    if (!binding) throw new Error('Credit authority unavailable for Stripe refund');
    for (const reference of references) {
      const result = await binding.authority.clawbackCreditGrant(userId, reference, reason);
      if (result.outcome !== 'missing') {
        await binding.authority.flush();
        return;
      }
    }
    throw new Error('Original Stripe credit grant not found for refund');
  }

  /**
   * Handle charge refund - clawback credits from appropriate pool
   * FIXED: Support multiple reference prefixes (invoice_, pi_, session_)
   */
  static async handleChargeRefunded(charge: IStripeChargeExtended): Promise<void> {
    const database = configuredApplicationDatabase('REFUNDS_ON_DO');
    const customerId = this.getStripeCustomerId(charge.customer);
    const refundAmount = charge.amount_refunded || 0;

    if (refundAmount === 0) {
      console.log(`Charge ${charge.id} has no refund amount, skipping`);
      return;
    }

    const profile = await this.refundOwner(database, customerId);

    // FIX: Throw error instead of silent return - Stripe will retry
    if (!profile) {
      console.error(`[WEBHOOK_RETRY] No profile found for customer ${customerId}`, {
        chargeId: charge.id,
        customerId,
        timestamp: new Date().toISOString(),
      });
      throw new Error(`Profile not found for customer ${customerId} - webhook will retry`);
    }

    const userId = profile.id;
    let invoiceId = charge.invoice;
    const expandedIntent = typeof charge.payment_intent === 'object' ? charge.payment_intent : null;
    const paymentIntentId =
      typeof charge.payment_intent === 'string' ? charge.payment_intent : expandedIntent?.id;
    if (database && !invoiceId && paymentIntentId) {
      // Stripe API 2025-12-15.clover drops Charge.invoice; recover it as dispute-events.ts does.
      const payments = await stripe.invoicePayments.list({
        payment: { type: 'payment_intent', payment_intent: paymentIntentId },
        status: 'paid',
        limit: 2,
      });
      const invoice =
        payments.data.length === 1 && !payments.has_more ? payments.data[0].invoice : null;
      invoiceId = typeof invoice === 'string' ? invoice : invoice?.id;
    }

    console.log(`[CHARGE_REFUND] Processing refund for charge ${charge.id}:`, {
      userId,
      refundAmount,
      invoiceId,
      paymentIntentId,
      timestamp: new Date().toISOString(),
    });
    await this.recordRetentionRefund(userId, charge.id, refundAmount, invoiceId, Boolean(database));

    if (paymentIntentId) {
      try {
        const paymentIntent =
          expandedIntent ?? (await stripe.paymentIntents.retrieve(paymentIntentId));
        const refundEvent =
          paymentIntent.metadata?.auto_top_up === 'true'
            ? 'auto_top_up_refunded'
            : paymentIntent.metadata?.checkout_trigger === 'repeat_purchase_prompt'
              ? 'repeat_purchase_refunded'
              : null;
        if (refundEvent) {
          await trackServerEvent(
            refundEvent,
            { chargeId: charge.id, paymentIntentId, refundAmount, currency: charge.currency },
            this.buildAmplitudeOptsFromMetadata(paymentIntent.metadata, userId)
          );
        }
      } catch (error) {
        console.warn('[REVENUE_REFUND_METRIC_FAILED]', { chargeId: charge.id, error });
      }
    }

    // Try multiple reference formats to find the original transaction
    // Credit packs use pi_ or session_, subscriptions use invoice_
    const referenceIds = [
      invoiceId ? `invoice_${invoiceId}` : null,
      paymentIntentId ? `pi_${paymentIntentId}` : null,
      `session_${charge.id}`, // Fallback: some old transactions used session ID
    ].filter(Boolean) as string[];

    if (database) {
      if (paymentIntentId) {
        const topUp = `auto_top_up:${paymentIntentId}`;
        if (expandedIntent?.metadata?.auto_top_up === 'true') referenceIds.unshift(topUp);
        else referenceIds.push(topUp);
      }
      await this.clawbackD1Refund(
        userId,
        referenceIds,
        `Refund for charge ${charge.id} (${refundAmount} cents)`
      );
      return;
    }

    let clawbackSucceeded = false;

    for (const refId of referenceIds) {
      try {
        const { data: result, error } = await supabaseAdmin.rpc('clawback_from_transaction_v2', {
          p_target_user_id: userId,
          p_original_ref_id: refId,
          p_reason: `Refund for charge ${charge.id} (${refundAmount} cents)`,
        });

        if (!error && result && result.length > 0 && result[0]?.success) {
          console.log(`[CHARGE_REFUND] Clawback succeeded with ref_id: ${refId}`, {
            creditsClawedBack: result[0].credits_clawed_back,
            subscriptionClawed: result[0].subscription_clawed,
            purchasedClawed: result[0].purchased_clawed,
            newSubscriptionBalance: result[0].new_subscription_balance,
            newPurchasedBalance: result[0].new_purchased_balance,
          });
          clawbackSucceeded = true;
          break;
        }
      } catch (err) {
        console.warn(`[CHARGE_REFUND] Clawback attempt failed for ref_id ${refId}:`, err);
      }
    }

    if (!clawbackSucceeded) {
      // Don't throw - refund processed even if clawback fails.
      // This avoids blocking legitimate refunds for old/unknown transactions.
      // Log at error level so Baselime captures it for manual review.
      console.error(`[CHARGE_REFUND] Clawback failed — manual credit review required`, {
        requiresManualReview: true,
        userId,
        chargeId: charge.id,
        attemptedRefIds: referenceIds,
        action: 'User may retain credits after refund — verify and adjust manually',
      });
    }
  }

  /**
   * Handle invoice payment refunded - clawback subscription credits
   */
  static async handleInvoicePaymentRefunded(invoice: Stripe.Invoice): Promise<void> {
    const database = configuredApplicationDatabase('REFUNDS_ON_DO');
    const customerId = this.getStripeCustomerId(invoice.customer);

    console.log(`[INVOICE_REFUND] Invoice ${invoice.id} payment refunded`);

    const profile = await this.refundOwner(database, customerId);

    // FIX: Throw error instead of silent return - Stripe will retry
    if (!profile) {
      console.error(`[WEBHOOK_RETRY] No profile found for customer ${customerId}`, {
        invoiceId: invoice.id,
        customerId,
        timestamp: new Date().toISOString(),
      });
      throw new Error(`Profile not found for customer ${customerId} - webhook will retry`);
    }

    if (database) {
      await this.clawbackD1Refund(
        profile.id,
        [`invoice_${invoice.id}`],
        `Invoice refund: ${invoice.id}`
      );
      await this.recordRetentionRefund(
        profile.id,
        invoice.id,
        invoice.amount_paid,
        invoice.id,
        true
      );
      return;
    }
    await this.recordRetentionRefund(profile.id, invoice.id, invoice.amount_paid, invoice.id);

    try {
      // Clawback using invoice reference - will route to correct pool automatically
      // The clawback function will find the original transaction and remove all credits from it
      const { data: result, error } = await supabaseAdmin.rpc('clawback_from_transaction_v2', {
        p_target_user_id: profile.id,
        p_original_ref_id: `invoice_${invoice.id}`,
        p_reason: `Invoice refund: ${invoice.id}`,
      });

      if (error) {
        console.error(`[INVOICE_REFUND] Failed to clawback credits:`, error);
        throw error;
      }

      if (result && result.length > 0) {
        const clawbackResult = result[0];
        if (clawbackResult.success) {
          console.log(
            `[INVOICE_REFUND] Clawed back ${clawbackResult.credits_clawed_back} credits ` +
              `(sub: ${clawbackResult.subscription_clawed}, pur: ${clawbackResult.purchased_clawed}) ` +
              `New balances - sub: ${clawbackResult.new_subscription_balance}, pur: ${clawbackResult.new_purchased_balance}`
          );
        } else {
          console.error(`[INVOICE_REFUND] Clawback failed: ${clawbackResult.error_message}`);
        }
      }
    } catch (error) {
      console.error(`[INVOICE_REFUND] Error during credit clawback:`, error);
      throw error;
    }
  }
}
