// Import dayjs mock BEFORE any other imports
import './dayjs-mock.setup';

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type Stripe from 'stripe';
import { InvoiceHandler } from '../../../app/api/webhooks/stripe/handlers/invoice.handler';

const d1 = vi.hoisted(() => ({
  readAccount: vi.fn(),
  applyInvoice: vi.fn(),
  recordRetention: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => ({}),
}));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  readD1InvoiceAccount: d1.readAccount,
  applyD1SubscriptionInvoice: d1.applyInvoice,
  applyD1InvoiceFailure: vi.fn(),
  recordD1RetentionBillingEvent: d1.recordRetention,
}));

vi.mock('@server/stripe', () => ({
  stripe: { subscriptions: { retrieve: vi.fn() } },
}));

vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(() => Promise.resolve(true)),
  trackRevenue: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: { STRIPE_SECRET_KEY: 'sk_test_dummy_key', ENV: 'test' },
  clientEnv: {},
}));

const PLANS: Record<
  string,
  { key: string; name: string; creditsPerCycle: number; maxRollover: number }
> = {
  price_hobby_monthly: { key: 'hobby', name: 'Hobby', creditsPerCycle: 200, maxRollover: 1200 },
  price_pro_monthly: { key: 'pro', name: 'Professional', creditsPerCycle: 1000, maxRollover: 6000 },
  price_business_monthly: {
    key: 'business',
    name: 'Business',
    creditsPerCycle: 5000,
    maxRollover: 30000,
  },
};

vi.mock('@shared/config/subscription.utils', async importOriginal => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    getPlanByPriceId: vi.fn(() => ({ creditsExpiration: { mode: 'never' } })),
    getPlanByKey: vi.fn(() => null),
    resolvePlanOrPack: vi.fn((priceId: string) =>
      PLANS[priceId] ? { type: 'plan', ...PLANS[priceId] } : null
    ),
    assertKnownPriceId: vi.fn((priceId: string) => {
      if (!PLANS[priceId]) throw new Error(`Unknown price ID: ${priceId}`);
      return { type: 'plan', ...PLANS[priceId] };
    }),
  };
});

vi.mock('@shared/config/pricing-regions', () => ({
  getBasePriceIdByPlanKey: vi.fn(() => undefined),
}));

function renewalInvoice(overrides: Record<string, unknown>): Stripe.Invoice {
  return {
    customer: 'cus_test',
    subscription: 'sub_test',
    billing_reason: 'subscription_cycle',
    paid: true,
    status: 'paid',
    ...overrides,
  } as unknown as Stripe.Invoice;
}

describe('Bug Fix: Billing Credit Renewal on invoice.payment_succeeded', () => {
  let consoleSpy: Record<'log' | 'error' | 'warn', ReturnType<typeof vi.spyOn>>;

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };
    d1.applyInvoice.mockResolvedValue(0);
    d1.recordRetention.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    ['hobby', 'price_hobby_monthly', 200, 1200, 'Hobby'],
    ['pro', 'price_pro_monthly', 1000, 6000, 'Professional'],
    ['business', 'price_business_monthly', 5000, 30000, 'Business'],
  ])(
    'should add credits on subscription renewal (%s tier)',
    async (tier, priceId, credits, maxRollover, planName) => {
      const userId = `user_${tier}_123`;
      const invoiceId = `in_test_${tier}_renewal`;
      d1.readAccount.mockResolvedValue({
        id: userId,
        subscription_tier: tier,
        subscription_credits_balance: 50,
        purchased_credits_balance: 0,
        existing_grant: 0,
      });

      await InvoiceHandler.handleInvoicePaymentSucceeded(
        renewalInvoice({
          id: invoiceId,
          subscription: `sub_test_${tier}`,
          customer: `cus_test_${tier}`,
          lines: { data: [{ type: 'subscription', price: { id: priceId } }] },
        })
      );

      expect(d1.readAccount).toHaveBeenCalledWith(
        expect.anything(),
        `cus_test_${tier}`,
        `sub_test_${tier}`,
        invoiceId
      );
      expect(d1.applyInvoice).toHaveBeenCalledWith(
        userId,
        invoiceId,
        credits,
        maxRollover,
        'never',
        planName
      );
    }
  );

  test('should skip credit addition for non-subscription invoice', async () => {
    await InvoiceHandler.handleInvoicePaymentSucceeded(
      renewalInvoice({ id: 'in_test_no_sub', subscription: null })
    );

    expect(d1.readAccount).not.toHaveBeenCalled();
    expect(d1.applyInvoice).not.toHaveBeenCalled();
  });

  test('should fail the webhook so Stripe retries when no account matches the customer', async () => {
    d1.readAccount.mockRejectedValue(new Error('No account for Stripe invoice customer'));

    await expect(
      InvoiceHandler.handleInvoicePaymentSucceeded(
        renewalInvoice({
          id: 'in_test_no_profile',
          customer: 'cus_unknown',
          lines: { data: [{ type: 'subscription', price: { id: 'price_pro_monthly' } }] },
        })
      )
    ).rejects.toThrow('No account for Stripe invoice customer');
    expect(d1.applyInvoice).not.toHaveBeenCalled();
  });

  test('should fail the webhook for an unknown price instead of dropping the renewal', async () => {
    d1.readAccount.mockResolvedValue({
      id: 'user_1',
      subscription_tier: null,
      subscription_credits_balance: 0,
      purchased_credits_balance: 0,
      existing_grant: 0,
    });
    const { stripe } = await import('@server/stripe');
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
      id: 'sub_test',
      customer: 'cus_test',
      metadata: {},
    } as never);

    await expect(
      InvoiceHandler.handleInvoicePaymentSucceeded(
        renewalInvoice({
          id: 'in_test_unknown_price',
          lines: { data: [{ type: 'subscription', price: { id: 'price_unknown' } }] },
        })
      )
    ).rejects.toThrow();
    expect(d1.applyInvoice).not.toHaveBeenCalled();
    expect(consoleSpy.error).toHaveBeenCalled();
  });
});
