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
    invoiceId: string | null | undefined
  ): Promise<void> {
    if (!invoiceId) return;
    try {
      await recordD1RetentionRefund(
        configuredApplicationDatabase(),
        userId,
        sourceId,
        amountCents,
        invoiceId
      );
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

    const profile = await this.findProfileByCustomer(customerId);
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

  private static async findProfileByCustomer(customerId: string): Promise<{ id: string } | null> {
    const d1 = configuredApplicationDatabase();
    const [result] = await d1.batch([
      d1.prepare('SELECT id FROM profiles WHERE stripe_customer_id = ?').bind(customerId),
    ]);
    return (result?.results[0] as { id: string } | undefined) ?? null;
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

    const profile = await this.findProfileByCustomer(customerId);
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
    const database = configuredApplicationDatabase();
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
          // MEDIUM-5 FIX: Real subscription - get details from Stripe
          const subscription = await stripe.subscriptions.retrieve(subscriptionId);
          const priceId = subscription.items.data[0]?.price.id;
          const customerId =
            typeof session.customer === 'string' ? session.customer : session.customer?.id || null;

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
              console.error(`[WEBHOOK_ERROR] Checkout session plan resolution failed: ${priceId}`, {
                error: error instanceof Error ? error.message : error,
                subscriptionId,
                sessionId: session.id,
                userId,
              });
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
                // Same idempotent reference as invoice.paid (invoice_<id>). The first month is
                // granted in full: no rollover cap, no expiry. A cap would zero Business
                // (maxRollover 0) and subscribers holding purchased credits.
                await applyD1SubscriptionInvoice(
                  userId,
                  invoiceId,
                  plan.creditsPerMonth,
                  Number.MAX_SAFE_INTEGER,
                  'never',
                  plan.name
                );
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
      await this.activateAutoTopUpConsent(session, userId);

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
    const database = configuredApplicationDatabase();

    let userId: string;
    try {
      userId = await this.resolveCheckoutSessionUserId(session);
    } catch {
      console.warn(`[CHECKOUT_SESSION_EXPIRED] Session ${session.id} - could not resolve user`);
      return;
    }

    const customerId = this.getStripeCustomerId(session.customer);
    if (consentVersion && customerId) {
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

    const database = configuredApplicationDatabase();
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
  }

  static async handlePaymentIntentSucceeded(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    if (paymentIntent.metadata?.auto_top_up !== 'true') return;
    const attemptId = paymentIntent.metadata.auto_top_up_attempt_id;
    const userId = paymentIntent.metadata.auto_top_up_user_id;
    if (!attemptId || !userId) throw new Error('Invalid auto top-up PaymentIntent metadata');

    const database = configuredApplicationDatabase();
    const { attempt, fresh } = await settleD1AutoTopUpSuccess(
      database,
      paymentIntent,
      userId,
      attemptId
    );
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

    const email = await readD1BillingEmail(database, userId);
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

  private static async failAutoTopUpAttempt(paymentIntent: Stripe.PaymentIntent): Promise<boolean> {
    if (paymentIntent.metadata?.auto_top_up !== 'true') return false;
    const attemptId = paymentIntent.metadata.auto_top_up_attempt_id;
    const userId = paymentIntent.metadata.auto_top_up_user_id;
    if (!attemptId || !userId) return true;
    const reason = paymentIntent.last_payment_error?.decline_code || 'payment_failed';
    const database = configuredApplicationDatabase();
    const failures = await settleD1AutoTopUpFailure(
      database,
      paymentIntent,
      userId,
      attemptId,
      reason
    );
    if (failures === null) return true;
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
    const profile = await this.findProfileByCustomer(customerId).catch(() => null);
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
      }>();
      await cloudflare.authority.addPurchasedCredits(userId, credits, reference, description);
      await cloudflare.authority.flush();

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

  private static async refundOwner(database: IAccountDatabase, customerId: string | null) {
    const [profiles] = await database.batch([
      database.prepare('SELECT id FROM profiles WHERE stripe_customer_id = ?').bind(customerId),
    ]);
    return profiles.results[0] as { id: string } | undefined;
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
    const database = configuredApplicationDatabase();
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
    if (!invoiceId && paymentIntentId) {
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
    await this.recordRetentionRefund(userId, charge.id, refundAmount, invoiceId);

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
  }

  /**
   * Handle invoice payment refunded - clawback subscription credits
   */
  static async handleInvoicePaymentRefunded(invoice: Stripe.Invoice): Promise<void> {
    const database = configuredApplicationDatabase();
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

    await this.clawbackD1Refund(
      profile.id,
      [`invoice_${invoice.id}`],
      `Invoice refund: ${invoice.id}`
    );
    await this.recordRetentionRefund(profile.id, invoice.id, invoice.amount_paid, invoice.id);
  }
}
