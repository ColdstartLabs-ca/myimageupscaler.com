import { beforeEach, describe, expect, test, vi } from 'vitest';
import type Stripe from 'stripe';

import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import {
  applyD1SubscriptionInvoice,
  readD1InvoiceAccount,
} from '@server/cloudflare/subscription-invoice';
import { resolvePlanOrPack } from '@shared/config/subscription.utils';
import { InvoiceHandler } from '../../../app/api/webhooks/stripe/handlers/invoice.handler';

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase: vi.fn() }));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  applyD1SubscriptionInvoice: vi.fn(),
  applyD1InvoiceFailure: vi.fn(),
  readD1InvoiceAccount: vi.fn(),
  recordD1RetentionBillingEvent: vi.fn(),
}));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn() },
}));
vi.mock('@server/stripe', () => ({
  stripe: { subscriptions: { retrieve: vi.fn() }, invoices: { retrieve: vi.fn() } },
  STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
}));
vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(() => Promise.resolve(true)),
  trackRevenue: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@server/analytics/paymentRecovery', () => ({
  recordPaymentFailure: vi.fn(),
  trackPaymentRecovered: vi.fn(),
}));
vi.mock('@shared/config/pricing-regions', () => ({ getBasePriceIdByPlanKey: vi.fn() }));
vi.mock('@shared/config/subscription.utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  assertKnownPriceId: vi.fn((priceId: string) => ({ type: 'plan', priceId })),
  resolvePlanOrPack: vi.fn(),
  getPlanByPriceId: vi.fn(() => ({ creditsExpiration: { mode: 'never' } })),
}));

// invoice.payment_succeeded can beat checkout.session.completed. Both must grant the full first
// month under the same invoice reference, as legacy add_subscription_credits did.
describe('first invoice before checkout on Cloudflare', () => {
  const plans = [
    { key: 'business', name: 'Business', creditsPerCycle: 5000, maxRollover: 0 },
    { key: 'starter', name: 'Starter', creditsPerCycle: 100, maxRollover: 300 },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(configuredApplicationDatabase).mockReturnValue({} as never);
    vi.mocked(applyD1SubscriptionInvoice).mockResolvedValue(0);
  });

  test.each(plans)('$key subscription_create grants uncapped and never expires', async plan => {
    vi.mocked(resolvePlanOrPack).mockReturnValue({ type: 'plan', ...plan } as never);
    vi.mocked(readD1InvoiceAccount).mockResolvedValue({
      id: 'user_1',
      subscription_tier: plan.key,
      subscription_user_id: 'user_1',
      subscription_credits_balance: 0,
      purchased_credits_balance: 500,
      existing_grant: 0,
    } as never);

    await InvoiceHandler.handleInvoicePaymentSucceeded({
      object: 'invoice',
      id: 'in_1',
      customer: 'cus_1',
      status: 'paid',
      currency: 'usd',
      amount_paid: 1000,
      billing_reason: 'subscription_create',
      subscription: 'sub_1',
      lines: { data: [{ type: 'subscription', price: { id: `price_${plan.key}` } }] },
    } as unknown as Stripe.Invoice);

    expect(applyD1SubscriptionInvoice).toHaveBeenCalledWith(
      'user_1',
      'in_1',
      plan.creditsPerCycle,
      Number.MAX_SAFE_INTEGER,
      'never',
      plan.name
    );
  });

  test('a renewal keeps the plan rollover cap', async () => {
    vi.mocked(resolvePlanOrPack).mockReturnValue({ type: 'plan', ...plans[1] } as never);
    vi.mocked(readD1InvoiceAccount).mockResolvedValue({
      id: 'user_1',
      subscription_tier: 'starter',
      subscription_user_id: 'user_1',
      existing_grant: 0,
    } as never);

    await InvoiceHandler.handleInvoicePaymentSucceeded({
      object: 'invoice',
      id: 'in_2',
      customer: 'cus_1',
      status: 'paid',
      currency: 'usd',
      amount_paid: 1000,
      billing_reason: 'subscription_cycle',
      subscription: 'sub_1',
      lines: { data: [{ type: 'subscription', price: { id: 'price_starter' } }] },
    } as unknown as Stripe.Invoice);

    expect(applyD1SubscriptionInvoice).toHaveBeenCalledWith(
      'user_1',
      'in_2',
      100,
      300,
      'never',
      'Starter'
    );
  });

  // Stripe API 2025-03-31.basil and later (production webhooks use 2026-04-22.dahlia) drop
  // Invoice.subscription and line.price. Reading only those fields returned early and silently
  // skipped every renewal grant from April to December 2026.
  test('a dahlia-shaped renewal (subscription only under parent) still grants', async () => {
    vi.mocked(resolvePlanOrPack).mockReturnValue({ type: 'plan', ...plans[1] } as never);
    vi.mocked(readD1InvoiceAccount).mockResolvedValue({
      id: 'user_1',
      subscription_tier: null,
      subscription_user_id: 'user_1',
      existing_grant: 0,
    } as never);

    await InvoiceHandler.handleInvoicePaymentSucceeded({
      object: 'invoice',
      id: 'in_3',
      customer: 'cus_1',
      status: 'paid',
      currency: 'usd',
      amount_paid: 1000,
      billing_reason: 'subscription_cycle',
      subscription: null,
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: 'sub_1', metadata: { plan_key: 'starter' } },
      },
      lines: {
        data: [
          {
            amount: 1000,
            price: null,
            pricing: { type: 'price_details', price_details: { price: 'price_starter' } },
            parent: {
              type: 'subscription_item_details',
              subscription_item_details: { proration: false, subscription: 'sub_1' },
            },
          },
        ],
      },
    } as unknown as Stripe.Invoice);

    expect(readD1InvoiceAccount).toHaveBeenCalledWith(expect.anything(), 'cus_1', 'sub_1', 'in_3');
    // The plan comes from line.pricing.price_details.price, not from the profile tier.
    expect(resolvePlanOrPack).toHaveBeenCalledWith('price_starter');
    expect(applyD1SubscriptionInvoice).toHaveBeenCalledWith(
      'user_1',
      'in_3',
      100,
      300,
      'never',
      'Starter'
    );
  });
});
