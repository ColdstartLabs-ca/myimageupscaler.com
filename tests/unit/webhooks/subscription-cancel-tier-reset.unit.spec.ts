/**
 * Unit Tests: Subscription Cancellation — Tier Reset
 *
 * Verifies that handleSubscriptionDeleted resets subscription_tier to null
 * in the D1 profiles table when a subscription is canceled.
 *
 * Bug: After canceling, the sidebar showed "Starter Plan" instead of "Free Plan"
 * because subscription_tier was not cleared on cancellation.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { SubscriptionHandler } from '../../../app/api/webhooks/stripe/handlers/subscription.handler';
import Stripe from 'stripe';

const database = vi.hoisted(() => ({ prepare: vi.fn(), batch: vi.fn() }));
const state = vi.hoisted(() => ({ read: vi.fn() }));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => database,
}));
vi.mock('@server/cloudflare/auto-top-up-settlement', () => ({
  readD1BillingEmail: vi.fn().mockResolvedValue(null),
}));
vi.mock('@server/cloudflare/subscription-webhook-state', async importOriginal => ({
  ...(await importOriginal<object>()),
  readD1SubscriptionDeletion: state.read,
}));

vi.mock('@server/stripe', () => ({
  stripe: {
    subscriptions: {
      retrieve: vi.fn(),
    },
  },
}));

vi.mock('@shared/config/stripe', () => ({
  resolvePlanOrPack: vi.fn((priceId: string) => ({
    type: 'plan',
    key: 'starter',
    name: 'Starter',
    stripePriceId: priceId,
    priceInCents: 900,
    currency: 'usd',
    credits: 100,
    creditsPerCycle: 100,
  })),
  getPlanForPriceId: vi.fn(),
  assertKnownPriceId: vi.fn(),
}));

vi.mock('@shared/config/subscription.config', () => ({
  getTrialConfig: vi.fn(() => null),
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: new Proxy({} as Record<string, string>, {
    get(_, prop) {
      const defaults: Record<string, string> = {
        AMPLITUDE_API_KEY: 'test-amplitude-key',
        ENV: 'test',
      };
      return defaults[prop as string] ?? '';
    },
  }),
  isTest: vi.fn(() => true),
  isDevelopment: vi.fn(() => false),
}));

vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('@server/services/email.service', () => ({
  getEmailService: vi.fn(() => ({
    send: vi.fn(() => Promise.resolve()),
  })),
}));

import { trackServerEvent } from '@server/analytics';

describe('SubscriptionHandler.handleSubscriptionDeleted', () => {
  const mockCustomerId = 'cus_test_cancel_123';
  const mockUserId = 'user_test_cancel_123';
  const mockSubscriptionId = 'sub_test_cancel_123';

  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  /** Minimal Stripe subscription object for a canceled subscription */
  function makeDeletedSubscription(
    overrides: Partial<Stripe.Subscription> = {}
  ): Stripe.Subscription {
    return {
      id: mockSubscriptionId,
      customer: mockCustomerId,
      status: 'canceled',
      items: {
        data: [
          {
            price: {
              id: 'price_starter_monthly',
            },
          } as Stripe.SubscriptionItem,
        ],
        object: 'list',
        has_more: false,
        url: '/v1/subscription_items',
      },
      cancel_at_period_end: false,
      ...overrides,
    } as Stripe.Subscription;
  }

  /** SQL text of the statements prepared for the cancellation batch, in order. */
  const preparedSql = () => database.prepare.mock.calls.map(([sql]) => String(sql));

  beforeEach(() => {
    vi.clearAllMocks();
    database.prepare.mockImplementation((sql: string) => ({
      bind: (...values: unknown[]) => ({ sql, values }),
    }));
    database.batch.mockResolvedValue([
      { results: [{ id: mockSubscriptionId }] },
      { results: [{ id: mockUserId }] },
      { results: [{ status: 'canceled' }] },
    ]);
    state.read.mockResolvedValue({ userId: mockUserId, subscription: null });
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  test('should reset subscription_tier to null when subscription is deleted', async () => {
    await SubscriptionHandler.handleSubscriptionDeleted(makeDeletedSubscription());

    const profileUpdate = preparedSql().find(sql => sql.startsWith('UPDATE profiles'));
    expect(profileUpdate).toContain('subscription_tier = NULL');
  });

  test('should set subscription_status to canceled when subscription is deleted', async () => {
    await SubscriptionHandler.handleSubscriptionDeleted(makeDeletedSubscription());

    const profileUpdate = preparedSql().find(sql => sql.startsWith('UPDATE profiles'));
    expect(profileUpdate).toContain("subscription_status = 'canceled'");
    const subscriptionUpdate = preparedSql().find(sql => sql.startsWith('UPDATE subscriptions'));
    expect(subscriptionUpdate).toContain("status = 'canceled'");
  });

  test('should report the free plan to analytics once the profile was reset', async () => {
    await SubscriptionHandler.handleSubscriptionDeleted(makeDeletedSubscription());

    expect(trackServerEvent).toHaveBeenCalledWith(
      '$identify',
      expect.objectContaining({ $set: expect.objectContaining({ plan: 'free' }) }),
      expect.objectContaining({ userId: mockUserId })
    );
  });

  test('should keep the plan when another subscription is still active', async () => {
    database.batch.mockResolvedValue([
      { results: [{ id: mockSubscriptionId }] },
      { results: [] },
      { results: [{ status: 'canceled' }] },
    ]);

    await SubscriptionHandler.handleSubscriptionDeleted(makeDeletedSubscription());

    expect(trackServerEvent).not.toHaveBeenCalledWith(
      '$identify',
      expect.anything(),
      expect.anything()
    );
  });
});
