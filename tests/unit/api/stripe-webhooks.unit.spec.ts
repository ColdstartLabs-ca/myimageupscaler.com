// Import dayjs mock BEFORE any other imports
import '../bugfixes/dayjs-mock.setup';

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import type Stripe from 'stripe';
import { POST } from '../../../app/api/webhooks/stripe/route';
import { SubscriptionHandler } from '../../../app/api/webhooks/stripe/handlers/subscription.handler';
import { stripe } from '../../../server/stripe';
import { trackServerEvent } from '@server/analytics';
import { observeD1Subscription, writeD1Subscription } from '@server/cloudflare/subscription-sync';
import {
  applyD1SubscriptionDeletion,
  readD1SubscriptionDeletion,
} from '@server/cloudflare/subscription-webhook-state';
import { processStripeWebhookEvent } from '@server/services/stripe-webhook-event-processor';

// Mock webhook secret that can be changed per test
let mockWebhookSecret = 'whsec_test_secret';

const receipts = vi.hoisted(() => ({
  checkAndClaimEvent: vi.fn(),
  markEventCompleted: vi.fn(),
  markEventFailed: vi.fn(),
  markEventUnrecoverable: vi.fn(),
}));

vi.mock('@server/stripe', () => ({
  stripe: {
    webhooks: { constructEventAsync: vi.fn() },
    subscriptions: { retrieve: vi.fn() },
    invoices: { retrieve: vi.fn() },
  },
  get STRIPE_WEBHOOK_SECRET() {
    return mockWebhookSecret;
  },
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => ({}),
}));
vi.mock('@server/cloudflare/webhook-events.mjs', () => ({
  D1WebhookEvents: class {
    checkAndClaimEvent = receipts.checkAndClaimEvent;
    markEventCompleted = receipts.markEventCompleted;
    markEventFailed = receipts.markEventFailed;
    markEventUnrecoverable = receipts.markEventUnrecoverable;
  },
}));
vi.mock('@server/services/stripe-webhook-event-processor', () => ({
  extractPreviousPriceId: vi.fn(() => null),
  processStripeWebhookEvent: vi.fn(),
}));
vi.mock('@server/cloudflare/subscription-sync', () => ({
  observeD1Subscription: vi.fn(),
  writeD1Subscription: vi.fn(),
}));
vi.mock('@server/cloudflare/subscription-webhook-state', () => ({
  applyD1ScheduleCompletion: vi.fn(),
  applyD1SubscriptionDeletion: vi.fn(),
  readD1SubscriptionDeletion: vi.fn(),
}));
vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: vi.fn(),
}));
vi.mock('@server/cloudflare/auto-top-up-settlement', () => ({
  readD1BillingEmail: vi.fn().mockResolvedValue(null),
}));
vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(() => Promise.resolve(true)),
  trackRevenue: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@server/services/email.service', () => ({
  getEmailService: vi.fn(() => ({ send: vi.fn() })),
}));
vi.mock('@shared/config/stripe', () => ({
  assertKnownPriceId: vi.fn((priceId: string) => ({ type: 'plan', key: 'hobby', priceId })),
  getPlanForPriceId: vi.fn(),
  resolvePlanOrPack: vi.fn(() => ({
    type: 'plan',
    key: 'hobby',
    name: 'Hobby',
    creditsPerCycle: 200,
    maxRollover: 1200,
  })),
}));

// Use a factory function to allow test-specific overrides
let mockEnv: Record<string, string> = {
  STRIPE_SECRET_KEY: 'sk_test_dummy_key',
  ENV: 'test',
};

vi.mock('@shared/config/env', () => ({
  serverEnv: new Proxy({} as Record<string, string>, {
    get(_, prop) {
      return mockEnv[prop as keyof typeof mockEnv];
    },
  }),
  clientEnv: new Proxy({} as Record<string, string>, { get: () => '' }),
  isTest: vi.fn(() => true),
  isDevelopment: vi.fn(() => false),
}));

function webhookRequest(body: unknown, signature: string | null = 'test_signature') {
  return new NextRequest('http://localhost/api/webhooks/stripe', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {
      ...(signature ? { 'stripe-signature': signature } : {}),
      'content-type': 'application/json',
    },
  });
}

describe('Stripe Webhook Handler', () => {
  let consoleSpy: Record<'log' | 'error' | 'warn', ReturnType<typeof vi.spyOn>>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv = { STRIPE_SECRET_KEY: 'sk_test_dummy_key', ENV: 'test' };
    mockWebhookSecret = 'whsec_test_secret';
    receipts.checkAndClaimEvent.mockResolvedValue({ isNew: true, existingStatus: undefined });
    vi.mocked(processStripeWebhookEvent).mockResolvedValue({ handled: true });
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  describe('Signature validation', () => {
    test('should reject requests without stripe-signature header', async () => {
      const response = await POST(webhookRequest({ type: 'test' }, null));

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain('stripe-signature');
    });

    test('should accept valid request in test mode and process it once', async () => {
      const event = {
        id: 'evt_test_123',
        type: 'checkout.session.completed',
        data: { object: { id: 'cs_test_123', mode: 'payment' } },
      };

      const response = await POST(webhookRequest(event));

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.received).toBe(true);
      expect(processStripeWebhookEvent).toHaveBeenCalledTimes(1);
      expect(receipts.markEventCompleted).toHaveBeenCalledWith('evt_test_123');
    });

    test('should handle invalid JSON in test mode', async () => {
      const response = await POST(webhookRequest('invalid json'));

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toBe('Invalid webhook body');
      expect(processStripeWebhookEvent).not.toHaveBeenCalled();
    });

    test('should verify signature in production mode', async () => {
      mockEnv.STRIPE_SECRET_KEY = 'sk_live_real_key';
      mockEnv.ENV = 'production';
      mockWebhookSecret = 'whsec_prod_real_secret';
      const event = { id: 'evt_test_123', type: 'test.event', data: { object: { id: 'x' } } };
      vi.mocked(stripe.webhooks.constructEventAsync).mockResolvedValue(event as never);

      const response = await POST(webhookRequest(event, 'valid_signature'));

      expect(stripe.webhooks.constructEventAsync).toHaveBeenCalledWith(
        JSON.stringify(event),
        'valid_signature',
        'whsec_prod_real_secret'
      );
      expect(response.status).toBe(200);
    });

    test('should reject invalid signature in production mode', async () => {
      mockEnv.STRIPE_SECRET_KEY = 'sk_live_real_key';
      mockEnv.ENV = 'production';
      mockWebhookSecret = 'whsec_prod_real_secret';
      vi.mocked(stripe.webhooks.constructEventAsync).mockRejectedValue(
        new Error('Invalid signature')
      );

      const response = await POST(webhookRequest({ type: 'test' }, 'invalid_signature'));

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain('signature verification failed');
      expect(processStripeWebhookEvent).not.toHaveBeenCalled();
    });
  });

  describe('unhandled events', () => {
    test('should log unhandled event types and still return 200', async () => {
      vi.mocked(processStripeWebhookEvent).mockResolvedValue({ handled: false });
      const event = {
        id: 'evt_unhandled',
        type: 'account.updated',
        data: { object: { id: 'acct_test_123' } },
      };

      const response = await POST(webhookRequest(event));

      expect(response.status).toBe(200);
      expect(consoleSpy.warn).toHaveBeenCalledWith(
        'UNHANDLED WEBHOOK TYPE: account.updated - this may require code update'
      );
    });
  });

  describe('error handling', () => {
    test('should return 500 and mark the event failed when processing throws', async () => {
      vi.mocked(processStripeWebhookEvent).mockRejectedValue(new Error('handler failed'));
      const event = {
        id: 'evt_error',
        type: 'checkout.session.completed',
        data: { object: null },
      };

      const response = await POST(webhookRequest(event));

      expect(response.status).toBe(500);
      const data = await response.json();
      expect(data.error).toBeTruthy();
      expect(receipts.markEventFailed).toHaveBeenCalled();
    });
  });
});

describe('SubscriptionHandler lifecycle analytics on Cloudflare', () => {
  const baseSubscription = {
    id: 'sub_test_1',
    status: 'active',
    customer: 'cus_test_1',
    cancel_at_period_end: false,
    metadata: { plan_key: 'hobby' },
    currency: 'usd',
    items: {
      data: [
        {
          price: {
            id: 'price_hobby',
            unit_amount: 1900,
            recurring: { interval: 'month' },
          },
        },
      ],
    },
    current_period_start: 1_700_000_000,
    current_period_end: 1_702_592_000,
  };
  const observed = {
    id: 'sub_test_1',
    user_id: 'user_1',
    stripe_customer_id: 'cus_test_1',
    profile_status: 'active',
    subscription_tier: 'hobby',
    subscription_credits_balance: 200,
    purchased_credits_balance: 0,
    updated_at: '2026-08-01T00:00:00.000Z',
    price_id: 'price_hobby',
    status: 'active',
    cancel_at_period_end: 0,
    cancellation_reason: null,
  };

  const track = () => vi.mocked(trackServerEvent);
  const eventNames = () => track().mock.calls.map(call => call[0]);

  function useStripeSubscription(subscription: Record<string, unknown>) {
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(subscription as never);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(writeD1Subscription).mockResolvedValue(true);
    vi.mocked(observeD1Subscription).mockResolvedValue(observed as never);
    useStripeSubscription(baseSubscription);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('emits subscription_created for a created lifecycle action', async () => {
    vi.mocked(observeD1Subscription).mockResolvedValue({
      ...observed,
      updated_at: null,
      status: null,
    } as never);

    await SubscriptionHandler.handleSubscriptionUpdate(
      baseSubscription as unknown as Stripe.Subscription,
      { lifecycleAction: 'created' }
    );

    expect(writeD1Subscription).toHaveBeenCalledTimes(1);
    expect(track()).toHaveBeenCalledWith(
      'subscription_created',
      expect.objectContaining({ plan: 'hobby', subscriptionId: 'sub_test_1', amountCents: 1900 }),
      expect.objectContaining({
        userId: 'user_1',
        sourceObjectId: 'sub_test_1',
        lifecycleAction: 'subscription_created',
        deduplicate: true,
      })
    );
  });

  test('emits subscription_created once when an incomplete subscription becomes active', async () => {
    vi.mocked(observeD1Subscription).mockResolvedValue({
      ...observed,
      status: 'incomplete',
    } as never);

    await SubscriptionHandler.handleSubscriptionUpdate(
      baseSubscription as unknown as Stripe.Subscription,
      { lifecycleAction: 'updated', previousStatus: 'incomplete' }
    );

    expect(eventNames().filter(name => name === 'subscription_created')).toHaveLength(1);
    expect(eventNames()).not.toContain('subscription_updated');
  });

  test('emits scheduled cancellation without changing active access', async () => {
    const scheduled = { ...baseSubscription, cancel_at_period_end: true };
    useStripeSubscription(scheduled);
    vi.mocked(observeD1Subscription).mockResolvedValue({
      ...observed,
      cancellation_reason: 'too_expensive',
    } as never);

    await SubscriptionHandler.handleSubscriptionUpdate(
      scheduled as unknown as Stripe.Subscription,
      { lifecycleAction: 'updated', previousCancelAtPeriodEnd: false }
    );

    expect(track()).toHaveBeenCalledWith(
      'subscription_cancel_scheduled',
      expect.objectContaining({
        subscriptionId: 'sub_test_1',
        reasonCategory: 'too_expensive',
        reasonSource: 'in_app',
      }),
      expect.objectContaining({
        sourceObjectId: 'sub_test_1',
        lifecycleAction: 'subscription_cancel_scheduled',
      })
    );
    expect(writeD1Subscription).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ status: 'active', cancel_at_period_end: true }),
      expect.objectContaining({ plan: expect.objectContaining({ key: 'hobby' }) })
    );
  });

  test('emits cancellation reversal without emitting cancellation intent', async () => {
    vi.mocked(observeD1Subscription).mockResolvedValue({
      ...observed,
      cancel_at_period_end: 1,
    } as never);

    await SubscriptionHandler.handleSubscriptionUpdate(
      baseSubscription as unknown as Stripe.Subscription,
      { lifecycleAction: 'updated', previousCancelAtPeriodEnd: true }
    );

    expect(eventNames()).toContain('subscription_cancel_reversed');
    expect(eventNames()).not.toContain('subscription_cancel_scheduled');
  });

  test('does not emit cancellation events for an unrelated subscription update', async () => {
    await SubscriptionHandler.handleSubscriptionUpdate(
      baseSubscription as unknown as Stripe.Subscription,
      { lifecycleAction: 'updated' }
    );

    expect(eventNames()).toContain('subscription_updated');
    expect(eventNames()).not.toContain('subscription_cancel_scheduled');
    expect(eventNames()).not.toContain('subscription_cancel_reversed');
  });

  test('fails the webhook so Stripe retries when the D1 subscription write throws', async () => {
    vi.mocked(writeD1Subscription).mockRejectedValue(new Error('D1 unavailable'));

    await expect(
      SubscriptionHandler.handleSubscriptionUpdate(
        baseSubscription as unknown as Stripe.Subscription,
        { lifecycleAction: 'updated' }
      )
    ).rejects.toThrow('D1 unavailable');
    expect(eventNames()).not.toContain('subscription_updated');
  });

  test('rejects an update whose Stripe subscription belongs to another customer', async () => {
    useStripeSubscription({ ...baseSubscription, customer: 'cus_other' });

    await expect(
      SubscriptionHandler.handleSubscriptionUpdate(
        baseSubscription as unknown as Stripe.Subscription,
        { lifecycleAction: 'updated' }
      )
    ).rejects.toThrow('Stripe subscription update changed owner');
    expect(writeD1Subscription).not.toHaveBeenCalled();
  });

  test('handles customer.subscription.deleted and emits subscription_canceled', async () => {
    vi.mocked(readD1SubscriptionDeletion).mockResolvedValue({
      userId: 'user_1',
      subscription: { price_id: 'price_hobby', status: 'active', cancel_at_period_end: false },
    } as never);
    vi.mocked(applyD1SubscriptionDeletion).mockResolvedValue({
      changed: true,
      profileReset: true,
    } as never);

    await SubscriptionHandler.handleSubscriptionDeleted({
      ...baseSubscription,
      status: 'canceled',
      canceled_at: 1_702_000_000,
    } as unknown as Stripe.Subscription);

    expect(applyD1SubscriptionDeletion).toHaveBeenCalledWith(
      expect.anything(),
      'user_1',
      'cus_test_1',
      'sub_test_1',
      expect.any(String)
    );
    expect(track()).toHaveBeenCalledWith(
      'subscription_canceled',
      expect.objectContaining({ plan: 'hobby', subscriptionId: 'sub_test_1' }),
      expect.objectContaining({ userId: 'user_1', lifecycleAction: 'subscription_canceled' })
    );
    expect(track()).toHaveBeenCalledWith(
      '$identify',
      expect.objectContaining({ $set: expect.objectContaining({ plan: 'free' }) }),
      expect.objectContaining({ userId: 'user_1' })
    );
  });

  test('skips analytics when the deletion changed nothing', async () => {
    vi.mocked(readD1SubscriptionDeletion).mockResolvedValue({
      userId: 'user_1',
      subscription: null,
    } as never);
    vi.mocked(applyD1SubscriptionDeletion).mockResolvedValue({
      changed: false,
      profileReset: false,
    } as never);

    await SubscriptionHandler.handleSubscriptionDeleted({
      ...baseSubscription,
      status: 'canceled',
    } as unknown as Stripe.Subscription);

    expect(track()).not.toHaveBeenCalled();
  });

  test('tolerates an unknown customer on deletion in test mode', async () => {
    vi.mocked(readD1SubscriptionDeletion).mockResolvedValue(null as never);

    await expect(
      SubscriptionHandler.handleSubscriptionDeleted({
        ...baseSubscription,
        status: 'canceled',
      } as unknown as Stripe.Subscription)
    ).resolves.toBeUndefined();
    expect(applyD1SubscriptionDeletion).not.toHaveBeenCalled();
  });
});
