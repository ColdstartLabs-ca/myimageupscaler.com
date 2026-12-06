/**
 * Unit Tests: Payment Handler Fixes (MEDIUM-5, MEDIUM-14)
 *
 * Tests for payment handler fixes focusing on:
 * 1. MEDIUM-14: Verify credits from price config, not session metadata
 * 2. Proper error throwing for missing profiles in refund handlers
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { PaymentHandler } from '../../../app/api/webhooks/stripe/handlers/payment.handler';
import Stripe from 'stripe';

// Mock dependencies
const d1 = vi.hoisted(() => ({
  addPurchasedCredits: vi.fn(),
  flush: vi.fn(),
  applyInvoice: vi.fn(),
  associateCustomer: vi.fn(),
  observeSubscription: vi.fn(),
  writeSubscription: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => ({
    prepare: vi.fn(() => ({ bind: vi.fn() })),
    batch: vi.fn().mockResolvedValue([{ results: [] }]),
  }),
}));
vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: () => ({
    authority: { addPurchasedCredits: d1.addPurchasedCredits, flush: d1.flush },
    env: {},
  }),
}));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  applyD1SubscriptionInvoice: d1.applyInvoice,
  recordD1RetentionRefund: vi.fn(),
}));
vi.mock('@server/cloudflare/checkout', () => ({ associateD1StripeCustomer: d1.associateCustomer }));
vi.mock('@server/cloudflare/subscription-sync', () => ({
  observeD1Subscription: d1.observeSubscription,
  writeD1Subscription: d1.writeSubscription,
}));

vi.mock('@server/stripe/config', () => ({
  stripe: {
    subscriptions: {
      retrieve: vi.fn(),
    },
  },
  STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
}));

vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(),
  trackRevenue: vi.fn(),
}));

vi.mock('@shared/config/stripe', () => ({
  assertKnownPriceId: vi.fn(),
  getPlanForPriceId: vi.fn(),
  resolvePlanOrPack: vi.fn(),
  getBasePriceIdByPlanKey: vi.fn(),
}));

vi.mock('@shared/config/pricing-regions', () => ({
  getBasePriceIdByPlanKey: vi.fn(),
}));

vi.mock('@server/services/email.service', () => ({
  getEmailService: vi.fn(() => ({
    send: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('@server/services/engagement-discount.service', () => ({
  redeemDiscount: vi.fn(),
}));

vi.mock('@lib/experiments', () => ({
  recordExperimentReward: vi.fn(() => Promise.resolve('recorded')),
}));

import { stripe } from '@server/stripe/config';
import { assertKnownPriceId, getPlanForPriceId, resolvePlanOrPack } from '@shared/config/stripe';
import { getBasePriceIdByPlanKey } from '@shared/config/pricing-regions';
import { recordExperimentReward } from '@lib/experiments';
import { trackServerEvent, trackRevenue } from '@server/analytics';

// Cast mocks
const MockedResolvePlanOrPack = resolvePlanOrPack as ReturnType<typeof vi.fn>;
const MockedRecordExperimentReward = recordExperimentReward as ReturnType<typeof vi.fn>;
const MockedTrackServerEvent = trackServerEvent as ReturnType<typeof vi.fn>;
const MockedTrackRevenue = trackRevenue as ReturnType<typeof vi.fn>;

describe('PaymentHandler - MEDIUM-14: Verify credits from price config', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  const mockCustomerId = 'cus_test_123';
  const mockUserId = 'user_test_123';
  const mockSessionId = 'cs_test_123';

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };

    // Default mock for price resolution
    MockedResolvePlanOrPack.mockReturnValue({
      type: 'pack',
      key: 'standard_100',
      credits: 100,
    });

    d1.addPurchasedCredits.mockResolvedValue(100);
    d1.flush.mockResolvedValue(undefined);
    MockedRecordExperimentReward.mockResolvedValue('recorded');
    MockedTrackServerEvent.mockResolvedValue(true);
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  describe('MEDIUM-14: Credit pack price verification', () => {
    test('should verify credits from price config for credit pack purchase', async () => {
      // Arrange - Credit pack purchase
      const session = {
        id: mockSessionId,
        mode: 'payment' as const,
        payment_status: 'paid',
        customer: mockCustomerId as string | Stripe.Customer,
        payment_intent: 'pi_test_123' as string | Stripe.PaymentIntent,
        amount_total: 2000,
        currency: 'usd',
        payment_method_types: ['card'],
        metadata: {
          user_id: mockUserId,
          pack_key: 'standard_100',
          credits: '100', // Metadata value (should NOT be trusted)
        },
        line_items: {
          data: [
            {
              price: {
                id: 'price_pack_100',
              },
            },
          ],
        },
      } as Stripe.Checkout.Session;

      // Price config returns 100 credits (authoritative)
      MockedResolvePlanOrPack.mockReturnValue({
        type: 'pack',
        key: 'standard_100',
        credits: 100,
      });

      // Act
      await PaymentHandler.handleCheckoutSessionCompleted(session);

      // Assert - Used verified credits from price config (100), not metadata
      expect(d1.addPurchasedCredits).toHaveBeenCalledWith(
        mockUserId,
        100,
        'pi_pi_test_123',
        expect.any(String)
      );

      // Assert - Resolved from price config
      expect(MockedResolvePlanOrPack).toHaveBeenCalledWith('price_pack_100');

      // Assert - Logged verification
      expect(consoleSpy.log).toHaveBeenCalledWith(
        expect.stringContaining('[CREDIT_PACK] Verified credits from price config: 100')
      );
    });

    test('threads GA4 cookie context from checkout metadata into analytics options', async () => {
      const session = {
        id: mockSessionId,
        mode: 'payment' as const,
        payment_status: 'paid',
        customer: mockCustomerId as string | Stripe.Customer,
        payment_intent: 'pi_test_123' as string | Stripe.PaymentIntent,
        amount_total: 2000,
        currency: 'usd',
        payment_method_types: ['card'],
        metadata: {
          user_id: mockUserId,
          pack_key: 'standard_100',
          credits: '100',
          ga_client_id: '1234567890.1700000000',
          ga_session_id: '1700000001',
        },
        line_items: {
          data: [
            {
              price: {
                id: 'price_pack_100',
              },
            },
          ],
        },
      } as Stripe.Checkout.Session;

      await PaymentHandler.handleCheckoutSessionCompleted(session);

      expect(MockedTrackServerEvent).toHaveBeenCalledWith(
        'purchase_confirmed',
        expect.anything(),
        expect.objectContaining({
          gaClientId: '1234567890.1700000000',
          gaSessionId: '1700000001',
        })
      );
    });

    test('records experiment reward on purchase', async () => {
      const session = {
        id: mockSessionId,
        mode: 'payment' as const,
        payment_status: 'paid',
        customer: mockCustomerId as string | Stripe.Customer,
        payment_intent: 'pi_test_123' as string | Stripe.PaymentIntent,
        amount_total: 2000,
        currency: 'usd',
        payment_method_types: ['card'],
        metadata: {
          user_id: mockUserId,
          pack_key: 'standard_100',
          credits: '100',
          funnel_attempt_id: 'fa_webhook_123',
          entry_surface: 'insufficient_credits',
          checkout_trigger: 'insufficient_credits',
          checkout_originating_trigger: 'insufficient_credits',
          checkout_attribution_chain: 'insufficient_credits,purchase_modal',
          exp_key: 'purchase_modal_default_selection',
          exp_ctx: 'global',
          exp_arm_id: '10',
          exp_arm_key: 'compact_credit_picker',
          exp_assign_key: 'session:abc',
        },
        line_items: {
          data: [
            {
              price: {
                id: 'price_pack_100',
              },
            },
          ],
        },
      } as Stripe.Checkout.Session;

      await PaymentHandler.handleCheckoutSessionCompleted(session);

      expect(MockedRecordExperimentReward).toHaveBeenCalledWith(
        expect.objectContaining({
          experimentKey: 'purchase_modal_default_selection',
          contextKey: 'global',
          armId: 10,
          assignmentKey: 'session:abc',
          rewardType: 'purchase_confirmed',
          revenueCents: 2000,
          purchaseId: mockSessionId,
        })
      );
      expect(consoleSpy.log).toHaveBeenCalledWith(
        '[EXPERIMENT_REWARD_HEALTH]',
        expect.objectContaining({
          outcome: 'recorded',
          stripeCheckoutSessionId: mockSessionId,
        })
      );
      expect(MockedTrackServerEvent).toHaveBeenCalledWith(
        'purchase_confirmed',
        expect.objectContaining({
          funnelAttemptId: 'fa_webhook_123',
          entrySurface: 'insufficient_credits',
          trigger: 'insufficient_credits',
          attributionChain: ['insufficient_credits', 'purchase_modal'],
          experimentKey: 'purchase_modal_default_selection',
          experimentArmKey: 'compact_credit_picker',
          experimentAssignmentKey: 'session:abc',
        }),
        expect.anything()
      );
      expect(MockedTrackServerEvent).toHaveBeenCalledWith(
        'experiment_reward_recorded',
        expect.objectContaining({
          outcome: 'recorded',
          experimentKey: 'purchase_modal_default_selection',
          experimentArmId: 10,
          revenueCents: 2000,
          stripeCheckoutSessionId: mockSessionId,
        }),
        expect.anything()
      );
    });

    test('ignores invalid experiment arm metadata', async () => {
      const session = {
        id: mockSessionId,
        mode: 'payment' as const,
        payment_status: 'paid',
        customer: mockCustomerId as string | Stripe.Customer,
        payment_intent: 'pi_test_123' as string | Stripe.PaymentIntent,
        amount_total: 2000,
        currency: 'usd',
        payment_method_types: ['card'],
        metadata: {
          user_id: mockUserId,
          pack_key: 'standard_100',
          credits: '100',
          exp_key: 'purchase_modal_default_selection',
          exp_ctx: 'global',
          exp_arm_id: 'not-a-number',
        },
        line_items: {
          data: [
            {
              price: {
                id: 'price_pack_100',
              },
            },
          ],
        },
      } as Stripe.Checkout.Session;

      await PaymentHandler.handleCheckoutSessionCompleted(session);

      expect(MockedRecordExperimentReward).not.toHaveBeenCalled();
    });

    test('emits countable health outcomes for every reward result', async () => {
      const createSession = (metadata: Record<string, string>) =>
        ({
          id: mockSessionId,
          mode: 'payment',
          payment_status: 'paid',
          customer: mockCustomerId,
          payment_intent: 'pi_test_123',
          amount_total: 2000,
          currency: 'usd',
          payment_method_types: ['card'],
          metadata: {
            user_id: mockUserId,
            pack_key: 'standard_100',
            credits: '100',
            ...metadata,
          },
          line_items: { data: [{ price: { id: 'price_pack_100' } }] },
        }) as Stripe.Checkout.Session;
      const validMetadata = {
        exp_key: 'purchase_modal_default_selection',
        exp_ctx: 'global',
        exp_arm_id: '10',
        exp_arm_key: 'compact_credit_picker',
        exp_assign_key: 'session:abc',
      };

      for (const outcome of ['duplicate', 'invalid_arm'] as const) {
        MockedTrackServerEvent.mockClear();
        MockedRecordExperimentReward.mockResolvedValueOnce(outcome);
        await PaymentHandler.handleCheckoutSessionCompleted(createSession(validMetadata));
        expect(MockedTrackServerEvent).toHaveBeenCalledWith(
          'experiment_reward_recorded',
          expect.objectContaining({ outcome }),
          expect.anything()
        );
      }

      MockedTrackServerEvent.mockClear();
      MockedRecordExperimentReward.mockRejectedValueOnce(new Error('storage unavailable'));
      await PaymentHandler.handleCheckoutSessionCompleted(createSession(validMetadata));
      expect(MockedTrackServerEvent).toHaveBeenCalledWith(
        'experiment_reward_recorded',
        expect.objectContaining({ outcome: 'storage_error' }),
        expect.anything()
      );

      MockedTrackServerEvent.mockClear();
      await PaymentHandler.handleCheckoutSessionCompleted(
        createSession({ exp_key: 'purchase_modal_default_selection' })
      );
      expect(MockedTrackServerEvent).toHaveBeenCalledWith(
        'experiment_reward_recorded',
        expect.objectContaining({ outcome: 'missing_assignment' }),
        expect.anything()
      );
    });

    test('should fall back to metadata when price ID not found in config', async () => {
      // Arrange - Credit pack with unknown price ID
      const session = {
        id: mockSessionId,
        mode: 'payment' as const,
        payment_status: 'paid',
        customer: mockCustomerId as string | Stripe.Customer,
        payment_intent: 'pi_test_123' as string | Stripe.PaymentIntent,
        amount_total: 2000,
        currency: 'usd',
        payment_method_types: ['card'],
        metadata: {
          user_id: mockUserId,
          pack_key: 'unknown_pack',
          credits: '200',
        },
        line_items: {
          data: [
            {
              price: {
                id: 'price_unknown',
              },
            },
          ],
        },
      } as Stripe.Checkout.Session;

      // Price not found in config
      MockedResolvePlanOrPack.mockReturnValue(null);

      // Act
      await PaymentHandler.handleCheckoutSessionCompleted(session);

      // Assert - Fell back to metadata value
      expect(d1.addPurchasedCredits).toHaveBeenCalledWith(
        mockUserId,
        200,
        'pi_pi_test_123',
        expect.any(String)
      );

      // Assert - Logged warning about fallback
      expect(consoleSpy.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          '[CREDIT_PACK] Could not verify credits from price config, using metadata: 200'
        )
      );
    });
  });
});

describe('PaymentHandler - Profile not found errors', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  const mockCustomerId = 'cus_test_123';

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  test('handleChargeRefunded should throw error when profile not found', async () => {
    // Arrange
    const charge = {
      id: 'ch_test_123',
      customer: mockCustomerId as string,
      amount_refunded: 1000,
      invoice: 'in_test_123',
      payment_intent: 'pi_test_123' as string | Stripe.PaymentIntent | null,
    } as Stripe.Charge;

    // Act & Assert - Should throw error to enable Stripe retry
    await expect(PaymentHandler.handleChargeRefunded(charge)).rejects.toThrow(
      'Profile not found for customer'
    );

    // Assert - Logged retry error
    expect(consoleSpy.error).toHaveBeenCalledWith(
      '[WEBHOOK_RETRY] No profile found for customer cus_test_123',
      expect.any(Object)
    );
  });

  test('handleInvoicePaymentRefunded should throw error when profile not found', async () => {
    // Arrange
    const invoice = {
      id: 'in_test_123',
      customer: mockCustomerId as string,
    } as Stripe.Invoice;

    // Act & Assert - Should throw error to enable Stripe retry
    await expect(PaymentHandler.handleInvoicePaymentRefunded(invoice)).rejects.toThrow(
      'Profile not found for customer'
    );

    // Assert - Logged retry error
    expect(consoleSpy.error).toHaveBeenCalledWith(
      '[WEBHOOK_RETRY] No profile found for customer cus_test_123',
      expect.any(Object)
    );
  });
});

// ---------------------------------------------------------------------------
// Issue 1 fix: session.invoice null → defer credit allocation, no session_ ref
// ---------------------------------------------------------------------------

const MockedAssertKnownPriceId = assertKnownPriceId as ReturnType<typeof vi.fn>;
const MockedGetPlanForPriceId = getPlanForPriceId as ReturnType<typeof vi.fn>;
const MockedGetBasePriceIdByPlanKey = getBasePriceIdByPlanKey as ReturnType<typeof vi.fn>;
const MockedStripe = stripe as { subscriptions: { retrieve: ReturnType<typeof vi.fn> } };

function makeSubscriptionCheckoutSession(invoiceId: string | null) {
  return {
    id: 'cs_test_123',
    mode: 'subscription' as const,
    customer: 'cus_test_abc' as string | Stripe.Customer,
    customer_email: null,
    customer_details: null,
    payment_intent: null,
    amount_total: 4900,
    currency: 'usd',
    payment_method_types: ['card'],
    metadata: { user_id: 'user_test_abc' },
    invoice: invoiceId,
    subscription: 'sub_real_abc' as string | Stripe.Subscription,
    line_items: { data: [] },
  } as unknown as Stripe.Checkout.Session;
}

describe('PaymentHandler — Issue 1: session.invoice null defers credit allocation', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };

    d1.applyInvoice.mockResolvedValue(500);
    d1.observeSubscription.mockResolvedValue({ user_id: 'user_test_abc' });
    d1.writeSubscription.mockResolvedValue(true);

    const mockSub = {
      id: 'sub_real_abc',
      status: 'active',
      cancel_at_period_end: false,
      metadata: { plan_key: 'pro' },
      items: { data: [{ price: { id: 'price_pro' } }] },
      current_period_start: 1700000000,
      current_period_end: 1702592000,
    };
    MockedStripe.subscriptions.retrieve.mockResolvedValue(mockSub as never);

    MockedGetBasePriceIdByPlanKey.mockReturnValue('price_pro');
    MockedGetPlanForPriceId.mockReturnValue({
      key: 'pro',
      name: 'Professional',
      creditsPerMonth: 500,
    });
    MockedAssertKnownPriceId.mockReturnValue({ type: 'plan', key: 'pro' });
    MockedResolvePlanOrPack.mockReturnValue({ type: 'plan', key: 'pro' });
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  test('skips credit allocation and logs a warning when session.invoice is null', async () => {
    const session = makeSubscriptionCheckoutSession(null);

    await PaymentHandler.handleCheckoutSessionCompleted(session);

    expect(d1.applyInvoice).not.toHaveBeenCalled();

    // Warn logged with deferral message
    expect(consoleSpy.warn).toHaveBeenCalledWith(
      expect.stringContaining('deferring credit allocation to invoice.payment_succeeded'),
      expect.any(Object)
    );
  });

  test('does NOT use a session_ reference when session.invoice is null', async () => {
    const session = makeSubscriptionCheckoutSession(null);

    await PaymentHandler.handleCheckoutSessionCompleted(session);

    expect(d1.applyInvoice).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('session_'),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
  });

  test('allocates credits with invoice_ ref_id when session.invoice is present', async () => {
    const session = makeSubscriptionCheckoutSession('in_test_invoice_123');

    await PaymentHandler.handleCheckoutSessionCompleted(session);

    expect(d1.applyInvoice).toHaveBeenCalledWith(
      'user_test_abc',
      'in_test_invoice_123',
      500,
      Number.MAX_SAFE_INTEGER,
      'never',
      'Professional'
    );
    expect(MockedTrackServerEvent).toHaveBeenCalledWith(
      'purchase_confirmed',
      expect.objectContaining({ sourceObjectId: 'in_test_invoice_123' }),
      expect.objectContaining({
        sourceObjectId: 'in_test_invoice_123',
        lifecycleAction: 'purchase_initial',
        deduplicate: true,
      })
    );
    expect(MockedTrackRevenue).toHaveBeenCalledWith(
      expect.objectContaining({ sourceObjectId: 'in_test_invoice_123' }),
      expect.objectContaining({
        sourceObjectId: 'in_test_invoice_123',
        lifecycleAction: 'purchase_initial',
        deduplicate: true,
      })
    );
  });
});
