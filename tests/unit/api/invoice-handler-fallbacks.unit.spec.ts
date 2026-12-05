/**
 * Unit Tests: Invoice Handler Fallback Fixes
 *
 * Tests for invoice payment handler telemetry and account lookup failures.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { InvoiceHandler } from '../../../app/api/webhooks/stripe/handlers/invoice.handler';
import Stripe from 'stripe';

// Mock dependencies
const d1 = vi.hoisted(() => ({
  readAccount: vi.fn(),
  applyInvoice: vi.fn(),
  applyFailure: vi.fn(),
  recordRetention: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => ({}),
}));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  readD1InvoiceAccount: d1.readAccount,
  applyD1SubscriptionInvoice: d1.applyInvoice,
  applyD1InvoiceFailure: d1.applyFailure,
  recordD1RetentionBillingEvent: d1.recordRetention,
}));

vi.mock('@server/stripe', () => ({
  stripe: {
    subscriptions: {
      retrieve: vi.fn(),
    },
  },
  STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: {
    ENV: 'test',
    STRIPE_SECRET_KEY: 'sk_test_key',
    AMPLITUDE_API_KEY: 'test_key',
  },
}));

vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(() => Promise.resolve()),
  trackRevenue: vi.fn(() => Promise.resolve()),
}));

vi.mock('@shared/config/subscription.utils', () => ({
  assertKnownPriceId: vi.fn(),
  resolvePlanOrPack: vi.fn(),
  getPlanByPriceId: vi.fn(),
  getPlanByKey: vi.fn(),
}));

vi.mock('@shared/config/pricing-regions', () => ({
  getBasePriceIdByPlanKey: vi.fn(),
}));

vi.mock('@server/cloudflare/subscription-sync', () => ({
  observeD1Subscription: vi.fn(),
  resolveD1Subscription: vi.fn(),
  writeD1Subscription: vi.fn(),
}));

import { trackServerEvent, trackRevenue } from '@server/analytics';
import {
  resolvePlanOrPack,
  getPlanByPriceId,
  assertKnownPriceId,
} from '@shared/config/subscription.utils';

// Cast mocks
const MockedResolvePlanOrPack = resolvePlanOrPack as ReturnType<typeof vi.fn>;
const MockedAssertKnownPriceId = assertKnownPriceId as ReturnType<typeof vi.fn>;
const MockedGetPlanByPriceId = getPlanByPriceId as ReturnType<typeof vi.fn>;
const MockedTrackServerEvent = trackServerEvent as ReturnType<typeof vi.fn>;
const MockedTrackRevenue = trackRevenue as ReturnType<typeof vi.fn>;

describe('InvoiceHandler - invoice payment telemetry', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  const mockCustomerId = 'cus_test_123';
  const mockSubscriptionId = 'sub_test_123';
  const mockInvoiceId = 'in_test_123';
  const mockPriceId = 'price_pro_monthly';

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };

    // Default mocks
    d1.readAccount.mockResolvedValue({
      id: 'user_123',
      subscription_tier: 'pro',
      subscription_credits_balance: 100,
      purchased_credits_balance: 0,
      existing_grant: 0,
    });
    d1.applyInvoice.mockResolvedValue(100);
    d1.recordRetention.mockResolvedValue(undefined);
    MockedResolvePlanOrPack.mockReturnValue({
      type: 'plan',
      key: 'pro',
      name: 'Pro',
      creditsPerCycle: 100,
      maxRollover: 600,
    });
    MockedAssertKnownPriceId.mockReturnValue({
      type: 'plan',
      key: 'pro',
      name: 'Pro',
      creditsPerCycle: 100,
      maxRollover: 600,
    });
    MockedGetPlanByPriceId.mockReturnValue({ creditsExpiration: { mode: 'never' } });
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  test('should throw so Stripe retries when no account matches the invoice customer', async () => {
    const invoice = {
      id: mockInvoiceId,
      customer: mockCustomerId as string,
      subscription: mockSubscriptionId as string | Stripe.Subscription,
      billing_reason: 'subscription_cycle' as const,
      status: 'paid' as const,
      amount_paid: 1000,
      currency: 'usd',
      lines: {
        data: [
          { price: { id: mockPriceId }, type: 'subscription', proration: false, amount: 1000 },
        ],
      },
    } as Stripe.Invoice;
    d1.readAccount.mockRejectedValue(new Error('No account for Stripe invoice customer'));

    await expect(InvoiceHandler.handleInvoicePaymentSucceeded(invoice)).rejects.toThrow(
      'No account for Stripe invoice customer'
    );
    expect(d1.applyInvoice).not.toHaveBeenCalled();
    expect(MockedTrackRevenue).not.toHaveBeenCalled();
  });

  test('should emit one renewal and one revenue event for a paid subscription-cycle invoice', async () => {
    const invoice = {
      id: mockInvoiceId,
      customer: mockCustomerId,
      subscription: mockSubscriptionId,
      billing_reason: 'subscription_cycle',
      paid: true,
      status: 'paid',
      amount_paid: 2900,
      currency: 'usd',
      period_end: 1_735_689_600,
      lines: { data: [{ price: { id: mockPriceId }, type: 'subscription', amount: 2900 }] },
    } as unknown as Stripe.Invoice;

    await InvoiceHandler.handleInvoicePaymentSucceeded(invoice);

    expect(MockedTrackServerEvent).toHaveBeenCalledWith(
      'subscription_renewed',
      expect.objectContaining({
        invoiceId: mockInvoiceId,
        amountCents: 2900,
        currency: 'usd',
      }),
      expect.objectContaining({ userId: 'user_123' })
    );
    expect(MockedTrackRevenue).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 2900,
        currency: 'usd',
        invoiceId: mockInvoiceId,
        subscriptionId: mockSubscriptionId,
        sourceObjectId: mockInvoiceId,
        lifecycleAction: 'subscription_renewal',
      }),
      expect.objectContaining({ userId: 'user_123' })
    );
    expect(
      MockedTrackServerEvent.mock.calls.filter(call => call[0] === 'subscription_renewed')
    ).toHaveLength(1);
    expect(MockedTrackRevenue).toHaveBeenCalledTimes(1);
  });

  test('should exclude first invoices from renewal while preserving initial revenue telemetry', async () => {
    const invoice = {
      id: mockInvoiceId,
      customer: mockCustomerId,
      subscription: mockSubscriptionId,
      billing_reason: 'subscription_create',
      paid: true,
      status: 'paid',
      amount_paid: 2900,
      currency: 'usd',
      payment_intent: 'pi_initial_123',
      lines: { data: [{ price: { id: mockPriceId }, type: 'subscription', amount: 2900 }] },
    } as unknown as Stripe.Invoice;

    await InvoiceHandler.handleInvoicePaymentSucceeded(invoice);

    expect(MockedTrackServerEvent).not.toHaveBeenCalledWith(
      'subscription_renewed',
      expect.anything(),
      expect.anything()
    );
    expect(MockedTrackRevenue).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceObjectId: mockInvoiceId,
        lifecycleAction: 'purchase_initial',
      }),
      expect.objectContaining({
        sourceObjectId: mockInvoiceId,
        lifecycleAction: 'purchase_initial',
        deduplicate: true,
      })
    );
  });

  test('keeps GA4 client and session ids on initial revenue when credits were already granted', async () => {
    d1.readAccount.mockResolvedValue({
      id: 'user_123',
      subscription_tier: 'pro',
      subscription_credits_balance: 0,
      purchased_credits_balance: 0,
      existing_grant: 1,
    });
    d1.applyInvoice.mockResolvedValue(0);
    const invoice = {
      id: mockInvoiceId,
      customer: mockCustomerId,
      subscription: mockSubscriptionId,
      billing_reason: 'subscription_create',
      paid: true,
      status: 'paid',
      amount_paid: 2900,
      currency: 'usd',
      payment_intent: 'pi_initial_123',
      subscription_details: {
        metadata: { ga_client_id: '1234567890.1700000000', ga_session_id: '1700000001' },
      },
      lines: { data: [{ price: { id: mockPriceId }, type: 'subscription', amount: 2900 }] },
    } as unknown as Stripe.Invoice;

    await InvoiceHandler.handleInvoicePaymentSucceeded(invoice);

    expect(MockedTrackRevenue).toHaveBeenCalledWith(
      expect.objectContaining({ lifecycleAction: 'purchase_initial' }),
      expect.objectContaining({
        lifecycleAction: 'purchase_initial',
        gaClientId: '1234567890.1700000000',
        gaSessionId: '1700000001',
      })
    );
  });

  test('should not emit renewal or revenue for zero or unpaid invoices', async () => {
    const baseInvoice = {
      id: mockInvoiceId,
      customer: mockCustomerId,
      subscription: mockSubscriptionId,
      billing_reason: 'subscription_cycle',
      status: 'paid',
      currency: 'usd',
      lines: { data: [{ price: { id: mockPriceId }, type: 'subscription', amount: 0 }] },
    };

    await InvoiceHandler.handleInvoicePaymentSucceeded({
      ...baseInvoice,
      paid: true,
      amount_paid: 0,
    } as unknown as Stripe.Invoice);
    await expect(
      InvoiceHandler.handleInvoicePaymentSucceeded({
        ...baseInvoice,
        paid: false,
        status: 'open',
        amount_paid: 2900,
      } as unknown as Stripe.Invoice)
    ).rejects.toThrow('Incomplete or unpaid subscription invoice');
    expect(d1.applyInvoice).toHaveBeenCalledTimes(1);

    expect(MockedTrackServerEvent).not.toHaveBeenCalledWith(
      'subscription_renewed',
      expect.anything(),
      expect.anything()
    );
    expect(MockedTrackRevenue).not.toHaveBeenCalled();
  });

  test('should require an invoice ID and currency before emitting renewal telemetry', async () => {
    const baseInvoice = {
      customer: mockCustomerId,
      subscription: mockSubscriptionId,
      billing_reason: 'subscription_cycle',
      paid: true,
      status: 'paid',
      amount_paid: 2900,
      lines: { data: [{ price: { id: mockPriceId }, type: 'subscription', amount: 2900 }] },
    };

    await expect(
      InvoiceHandler.handleInvoicePaymentSucceeded({
        ...baseInvoice,
        id: '',
        currency: 'usd',
      } as unknown as Stripe.Invoice)
    ).rejects.toThrow('Incomplete or unpaid subscription invoice');
    await InvoiceHandler.handleInvoicePaymentSucceeded({
      ...baseInvoice,
      id: mockInvoiceId,
      currency: undefined,
    } as unknown as Stripe.Invoice);

    expect(MockedTrackServerEvent).not.toHaveBeenCalledWith(
      'subscription_renewed',
      expect.anything(),
      expect.anything()
    );
    expect(MockedTrackRevenue).not.toHaveBeenCalled();
  });

  test('should preserve billing success when analytics rejects', async () => {
    MockedTrackServerEvent.mockRejectedValue(new Error('Amplitude unavailable'));
    MockedTrackRevenue.mockRejectedValue(new Error('Amplitude unavailable'));

    const invoice = {
      id: mockInvoiceId,
      customer: mockCustomerId,
      subscription: mockSubscriptionId,
      billing_reason: 'subscription_cycle',
      paid: true,
      status: 'paid',
      amount_paid: 2900,
      currency: 'usd',
      lines: { data: [{ price: { id: mockPriceId }, type: 'subscription', amount: 2900 }] },
    } as unknown as Stripe.Invoice;

    await expect(InvoiceHandler.handleInvoicePaymentSucceeded(invoice)).resolves.toBeUndefined();
    expect(d1.applyInvoice).toHaveBeenCalledWith(
      'user_123',
      mockInvoiceId,
      100,
      600,
      'never',
      'Pro'
    );
  });
});
