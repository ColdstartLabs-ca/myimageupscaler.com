import '../bugfixes/dayjs-mock.setup';

import { describe, test, expect, vi, beforeEach } from 'vitest';
import type Stripe from 'stripe';

import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { observeD1Subscription, writeD1Subscription } from '@server/cloudflare/subscription-sync';
import { applyD1SubscriptionInvoice } from '@server/cloudflare/subscription-invoice';
import { associateD1StripeCustomer } from '@server/cloudflare/checkout';
import { readD1BillingEmail } from '@server/cloudflare/auto-top-up-settlement';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { stripe } from '@server/stripe';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { getEmailService } from '@server/services/email.service';
import { recordPaymentFailure } from '@server/analytics/paymentRecovery';
import { trackServerEvent } from '@server/analytics';
import { PaymentHandler } from '../../../app/api/webhooks/stripe/handlers/payment.handler';
import { SubscriptionHandler } from '../../../app/api/webhooks/stripe/handlers/subscription.handler';

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase: vi.fn() }));
vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: vi.fn(),
}));
vi.mock('@server/cloudflare/subscription-sync', () => ({
  observeD1Subscription: vi.fn(),
  writeD1Subscription: vi.fn(),
}));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  applyD1SubscriptionInvoice: vi.fn(),
  recordD1RetentionRefund: vi.fn(),
}));
vi.mock('@server/cloudflare/checkout', () => ({ associateD1StripeCustomer: vi.fn() }));
vi.mock('@server/cloudflare/auto-top-up-settlement', () => ({
  readD1BillingEmail: vi.fn(),
  settleD1AutoTopUpFailure: vi.fn(),
  settleD1AutoTopUpSuccess: vi.fn(),
}));
vi.mock('@server/cloudflare/auto-top-up-settings', () => ({
  activateD1AutoTopUpConsent: vi.fn(),
  expireD1AutoTopUpConsent: vi.fn(),
}));
vi.mock('@server/cloudflare/subscription-webhook-state', () => ({
  applyD1ScheduleCompletion: vi.fn(),
  applyD1SubscriptionDeletion: vi.fn(),
  readD1SubscriptionDeletion: vi.fn(),
}));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn() },
}));
vi.mock('@server/stripe', () => ({
  stripe: {
    subscriptions: { retrieve: vi.fn() },
    invoices: { retrieve: vi.fn() },
    invoicePayments: { list: vi.fn() },
    paymentIntents: { retrieve: vi.fn() },
  },
}));
vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(),
  trackRevenue: vi.fn(),
}));
vi.mock('@server/analytics/paymentRecovery', () => ({
  recordPaymentFailure: vi.fn(),
  trackPaymentRecovered: vi.fn(),
}));
vi.mock('@server/services/email.service', () => ({ getEmailService: vi.fn() }));
vi.mock('@server/services/email-lifecycle.service', () => ({
  getEmailLifecycleService: () => ({ recordPurchaseAttribution: vi.fn() }),
}));
vi.mock('@server/services/revenue-recovery.service', () => ({
  getRevenueRecoveryService: () => ({ markUserConverted: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('@server/services/auto-top-up-notification.service', () => ({
  notifyAutoTopUpFailure: vi.fn(),
}));
vi.mock('@server/services/engagement-discount.service', () => ({ redeemDiscount: vi.fn() }));
vi.mock('@/lib/pricing-bandit', () => ({ recordBanditConversion: vi.fn() }));
vi.mock('@lib/experiments', () => ({ recordExperimentReward: vi.fn() }));
vi.mock('@shared/config/stripe', () => ({
  assertKnownPriceId: vi.fn((priceId: string) => ({ type: 'plan', key: 'hobby', priceId })),
  getPlanForPriceId: vi.fn(() => ({
    key: 'hobby',
    name: 'Hobby',
    creditsPerMonth: 200,
    maxRollover: 1200,
  })),
  resolvePlanOrPack: vi.fn(() => ({ type: 'plan', key: 'hobby', name: 'Hobby' })),
}));
vi.mock('@shared/config/subscription.utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  getPlanByPriceId: vi.fn(() => ({ creditsExpiration: { mode: 'never' } })),
}));

const database = { prepare: vi.fn(), batch: vi.fn() };
const enable = (flag: string) =>
  vi
    .mocked(configuredApplicationDatabase)
    .mockImplementation(feature => (feature === flag ? (database as never) : undefined));

describe('checkout.session.completed (subscription) on Cloudflare', () => {
  const session = {
    id: 'cs_test_1',
    mode: 'subscription',
    customer: 'cus_1',
    subscription: 'sub_1',
    invoice: 'in_1',
    payment_status: 'paid',
    amount_total: 1900,
    metadata: { user_id: 'user_1' },
    customer_details: { email: 'a@example.com' },
  } as unknown as Stripe.Checkout.Session;
  const subscription = {
    id: 'sub_1',
    status: 'active',
    customer: 'cus_1',
    cancel_at_period_end: false,
    metadata: {},
    items: { data: [{ price: { id: 'price_hobby' } }] },
    current_period_start: 1_700_000_000,
    current_period_end: 1_702_592_000,
  };
  const observed = { id: 'sub_1', user_id: 'user_1', stripe_customer_id: 'cus_1' };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never);
    vi.mocked(observeD1Subscription).mockResolvedValue(observed as never);
    vi.mocked(writeD1Subscription).mockResolvedValue(true);
    vi.mocked(applyD1SubscriptionInvoice).mockResolvedValue(200);
    vi.mocked(getEmailService).mockReturnValue({ send: vi.fn() } as never);
    enable('SUBSCRIPTION_LIFECYCLE_ON_D1');
  });

  test('writes profile and subscription to D1 and grants through the credit authority', async () => {
    await PaymentHandler.handleCheckoutSessionCompleted(session);

    expect(associateD1StripeCustomer).toHaveBeenCalledWith(database, 'user_1', 'cus_1', null);
    expect(observeD1Subscription).toHaveBeenCalledWith(database, 'sub_1', 'cus_1');
    expect(writeD1Subscription).toHaveBeenCalledWith(
      database,
      observed,
      subscription,
      expect.objectContaining({ priceId: 'price_hobby', plan: { key: 'hobby' } })
    );
    // Legacy add_subscription_credits granted the full plan amount at checkout: no rollover cap and
    // no expiry, so Business (maxRollover 0) and holders of purchased credits keep the first month.
    expect(applyD1SubscriptionInvoice).toHaveBeenCalledWith(
      'user_1',
      'in_1',
      200,
      Number.MAX_SAFE_INTEGER,
      'never',
      'Hobby'
    );
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
    expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
  });

  test('rejects a checkout whose customer belongs to another user', async () => {
    vi.mocked(observeD1Subscription).mockResolvedValue({ ...observed, user_id: 'other' } as never);
    await expect(PaymentHandler.handleCheckoutSessionCompleted(session)).rejects.toThrow();
    expect(applyD1SubscriptionInvoice).not.toHaveBeenCalled();
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });
});

describe('customer.subscription.trial_will_end on Cloudflare', () => {
  const subscription = {
    id: 'sub_1',
    customer: 'cus_1',
    trial_end: Math.floor(Date.now() / 1000) + 3 * 86400,
  } as unknown as Stripe.Subscription;
  const send = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getEmailService).mockReturnValue({ send } as never);
    enable('SUBSCRIPTION_LIFECYCLE_ON_D1');
  });

  test('reads the profile from D1, emails, and never touches Supabase', async () => {
    vi.mocked(observeD1Subscription).mockResolvedValue({
      id: 'sub_1',
      user_id: 'user_1',
      stripe_customer_id: 'cus_1',
    } as never);
    vi.mocked(readD1BillingEmail).mockResolvedValue('pat@example.com');

    await SubscriptionHandler.handleTrialWillEnd(subscription);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'pat@example.com', userId: 'user_1' })
    );
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });
});

describe('customer fallback lookup on Cloudflare', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  test('resolves a session without user metadata from D1, not Supabase', async () => {
    enable('CHECKOUT_ON_D1');
    database.prepare.mockReturnValue({ bind: vi.fn().mockReturnThis() });
    database.batch.mockResolvedValue([{ results: [{ id: 'user_d1' }] }]);
    const resolve = (
      PaymentHandler as unknown as {
        resolveCheckoutSessionUserId(session: Stripe.Checkout.Session): Promise<string>;
      }
    ).resolveCheckoutSessionUserId.bind(PaymentHandler);

    const userId = await resolve({
      id: 'cs_fallback',
      customer: 'cus_new',
      metadata: {},
    } as unknown as Stripe.Checkout.Session);

    expect(userId).toBe('user_d1');
    expect(database.prepare).toHaveBeenCalledWith(
      'SELECT id FROM profiles WHERE stripe_customer_id = ?'
    );
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });
});

describe('charge.failed on Cloudflare', () => {
  test('finds a post-cutover customer in D1 and records the payment failure', async () => {
    vi.clearAllMocks();
    enable('CHECKOUT_ON_D1');
    database.prepare.mockReturnValue({ bind: vi.fn().mockReturnThis() });
    database.batch.mockResolvedValue([{ results: [{ id: 'user_d1' }] }]);
    vi.mocked(trackServerEvent).mockResolvedValue(true as never);

    await PaymentHandler.handleChargeFailed({
      id: 'ch_1',
      customer: 'cus_new',
      payment_intent: 'pi_1',
      amount: 900,
      currency: 'usd',
      failure_code: 'card_declined',
    } as unknown as Stripe.Charge);

    expect(supabaseAdmin.from).not.toHaveBeenCalled();
    expect(recordPaymentFailure).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_d1', failureObjectId: 'pi_1' })
    );
  });
});

describe('charge.refunded on Cloudflare', () => {
  // Stripe API 2025-12-15.clover drops Charge.invoice, so the invoice grant reference must be
  // resolved from the payment intent or the clawback finds nothing and the webhook 500s.
  test('claws back the subscription invoice grant when the charge has no invoice field', async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    enable('REFUNDS_ON_DO');
    database.prepare.mockReturnValue({ bind: vi.fn().mockReturnThis() });
    database.batch.mockResolvedValue([{ results: [{ id: 'user_d1' }] }]);
    vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue({ metadata: {} } as never);
    vi.mocked(stripe.invoicePayments.list).mockResolvedValue({
      data: [{ invoice: 'in_9' }],
      has_more: false,
    } as never);
    const clawbackCreditGrant = vi.fn(async (_user: string, reference: string) => ({
      outcome: reference === 'invoice_in_9' ? 'clawed_back' : 'missing',
    }));
    vi.mocked(configuredCreditAuthority).mockReturnValue({
      authority: { clawbackCreditGrant, flush: vi.fn() },
    } as never);

    await PaymentHandler.handleChargeRefunded({
      id: 'ch_9',
      customer: 'cus_1',
      payment_intent: 'pi_9',
      amount_refunded: 1900,
      currency: 'usd',
    } as unknown as Stripe.Charge);

    expect(stripe.invoicePayments.list).toHaveBeenCalledWith(
      expect.objectContaining({ payment: { type: 'payment_intent', payment_intent: 'pi_9' } })
    );
    expect(clawbackCreditGrant).toHaveBeenCalledWith('user_d1', 'invoice_in_9', expect.any(String));
    expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
  });
});
