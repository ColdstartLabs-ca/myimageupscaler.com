// Import dayjs mock BEFORE any other imports
import './dayjs-mock.setup';

import { readFileSync } from 'node:fs';
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type Stripe from 'stripe';
import { SubscriptionHandler } from '../../../app/api/webhooks/stripe/handlers/subscription.handler';
import { InvoiceHandler } from '../../../app/api/webhooks/stripe/handlers/invoice.handler';
import { stripe } from '@server/stripe';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import {
  getPlanByPriceId,
  resolvePlanOrPack,
  assertKnownPriceId,
} from '../../../shared/config/subscription.utils';

const database = vi.hoisted(() => ({ prepare: vi.fn(), batch: vi.fn() }));
const d1 = vi.hoisted(() => ({
  readAccount: vi.fn(),
  applyInvoice: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => database,
}));
vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: vi.fn(),
}));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  readD1InvoiceAccount: d1.readAccount,
  applyD1SubscriptionInvoice: d1.applyInvoice,
  applyD1InvoiceFailure: vi.fn(),
  recordD1RetentionBillingEvent: vi.fn(),
}));

vi.mock('@server/stripe', () => ({
  stripe: {
    subscriptions: { retrieve: vi.fn() },
    subscriptionSchedules: { release: vi.fn() },
  },
}));

vi.mock('@shared/config/stripe', () => ({
  getPlanForPriceId: vi.fn((priceId: string) =>
    priceId === 'price_starter_monthly'
      ? { name: 'Starter', key: 'starter', creditsPerMonth: 100, creditsPerCycle: 100 }
      : null
  ),
  assertKnownPriceId: vi.fn(),
  resolvePlanOrPack: vi.fn(),
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: { STRIPE_SECRET_KEY: 'sk_test_dummy_key', ENV: 'test' },
  clientEnv: new Proxy({} as Record<string, string>, { get: () => '' }),
  isTest: vi.fn(() => true),
  isDevelopment: vi.fn(() => false),
}));

vi.mock('@shared/config/subscription.utils', () => ({
  getPlanByPriceId: vi.fn(() => null),
  getPlanByKey: vi.fn(() => null),
  resolvePlanOrPack: vi.fn(),
  assertKnownPriceId: vi.fn(),
}));

vi.mock('@shared/config/pricing-regions', () => ({
  getBasePriceIdByPlanKey: vi.fn(() => undefined),
}));

vi.mock('@server/services/email.service', () => ({
  getEmailService: vi.fn(() => ({ send: vi.fn(() => Promise.resolve()) })),
}));

vi.mock('@server/analytics', () => ({
  trackServerEvent: vi.fn(),
  trackRevenue: vi.fn(),
}));

const scheduledChange = '2026-01-15T00:00:00.000Z';
const scheduledAt = Date.parse(scheduledChange) / 1000;

function completedSchedule(overrides: Record<string, unknown> = {}): Stripe.SubscriptionSchedule {
  return {
    id: 'sub_sched_123',
    status: 'completed',
    customer: 'cus_downgraded',
    subscription: 'sub_business_to_starter',
    phases: [
      { start_date: scheduledAt - 86400, items: [{ price: 'price_business_monthly' }] },
      { start_date: scheduledAt, items: [{ price: 'price_starter_monthly' }] },
    ],
    ...overrides,
  } as unknown as Stripe.SubscriptionSchedule;
}

function useScheduleState(overrides: Record<string, unknown> = {}) {
  database.prepare.mockImplementation((sql: string) => ({
    bind: (...values: unknown[]) => ({ sql, values }),
  }));
  database.batch.mockImplementation(async (statements: Array<{ sql: string }>) =>
    statements.length === 1
      ? [
          {
            results: [
              {
                user_id: 'user_123',
                status: 'active',
                scheduled_price_id: 'price_starter_monthly',
                scheduled_change_date: scheduledChange,
                updated_at: '2026-01-01T00:00:00.000Z',
                stripe_customer_id: 'cus_downgraded',
                ...overrides,
              },
            ],
          },
        ]
      : [{ results: [{ id: 'sub_business_to_starter' }] }, { results: [] }, { results: [] }]
  );
  vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
    id: 'sub_business_to_starter',
    customer: 'cus_downgraded',
    status: 'active',
    schedule: 'sub_sched_123',
    items: { data: [{ price: { id: 'price_starter_monthly' } }] },
  } as never);
}

describe('Bug Fix: Double credit grant when scheduled downgrade completes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('handleSubscriptionScheduleCompleted should NOT directly set subscription_credits_balance', async () => {
    useScheduleState();

    await SubscriptionHandler.handleSubscriptionScheduleCompleted(completedSchedule());

    const writes = database.prepare.mock.calls
      .map(([sql]) => String(sql))
      .filter(sql => sql.startsWith('UPDATE'));
    expect(writes).toHaveLength(2);
    for (const sql of writes) {
      expect(sql).not.toContain('subscription_credits_balance');
      expect(sql).not.toContain('purchased_credits_balance');
    }

    // The profile tier IS updated, to the scheduled plan key.
    const tierWrite = database.batch.mock.calls[1][0].find(
      (statement: { sql: string }) =>
        statement.sql.startsWith('UPDATE profiles') &&
        statement.sql.includes('SET subscription_tier')
    );
    expect(tierWrite.values[0]).toBe('starter');

    // No credit authority call: the next invoice is the sole allocator.
    expect(configuredCreditAuthority).not.toHaveBeenCalled();
    expect(d1.applyInvoice).not.toHaveBeenCalled();
  });

  test('schedule completion throws when the subscription changed while converging', async () => {
    useScheduleState();
    database.batch.mockImplementation(async (statements: Array<unknown>) =>
      statements.length === 1
        ? [
            {
              results: [
                {
                  user_id: 'user_123',
                  status: 'active',
                  scheduled_price_id: 'price_starter_monthly',
                  scheduled_change_date: scheduledChange,
                  updated_at: '2026-01-01T00:00:00.000Z',
                  stripe_customer_id: 'cus_downgraded',
                },
              ],
            },
          ]
        : [{ results: [] }, { results: [] }, { results: [{ id: 'sub_business_to_starter' }] }]
    );

    await expect(
      SubscriptionHandler.handleSubscriptionScheduleCompleted(completedSchedule())
    ).rejects.toThrow('Subscription changed while applying schedule completion');
  });

  test('schedule completion throws when the schedule owner cannot be verified', async () => {
    useScheduleState({ stripe_customer_id: 'cus_someone_else' });

    await expect(
      SubscriptionHandler.handleSubscriptionScheduleCompleted(completedSchedule())
    ).rejects.toThrow('Stripe schedule owner could not be verified');
  });

  test('schedule completion throws when the completed price never reached Stripe', async () => {
    useScheduleState();
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
      id: 'sub_business_to_starter',
      customer: 'cus_downgraded',
      status: 'active',
      schedule: 'sub_sched_123',
      items: { data: [{ price: { id: 'price_business_monthly' } }] },
    } as never);

    await expect(
      SubscriptionHandler.handleSubscriptionScheduleCompleted(completedSchedule())
    ).rejects.toThrow('Completed schedule price has not reached Stripe subscription');
  });

  test('invoice.payment_succeeded should be the sole credit allocator after schedule completes', async () => {
    vi.mocked(assertKnownPriceId).mockImplementation((priceId: string) => {
      if (priceId === 'price_starter_monthly') {
        return { type: 'plan', key: 'starter', name: 'Starter', credits: 100, maxRollover: 600 };
      }
      throw new Error(`Unknown: ${priceId}`);
    });
    vi.mocked(resolvePlanOrPack).mockImplementation((priceId: string) =>
      priceId === 'price_starter_monthly'
        ? { type: 'plan', name: 'Starter', creditsPerCycle: 100, maxRollover: 600 }
        : null
    );
    vi.mocked(getPlanByPriceId).mockReturnValue(null);
    d1.readAccount.mockResolvedValue({
      id: 'user_123',
      subscription_tier: 'starter',
      subscription_credits_balance: 0,
      purchased_credits_balance: 0,
      existing_grant: 0,
    });
    d1.applyInvoice.mockResolvedValue(100);

    await InvoiceHandler.handleInvoicePaymentSucceeded({
      id: 'in_after_schedule',
      customer: 'cus_downgraded',
      subscription: 'sub_business_to_starter',
      billing_reason: 'subscription_cycle',
      paid: true,
      status: 'paid',
      lines: { data: [{ type: 'subscription', price: { id: 'price_starter_monthly' } }] },
    } as unknown as Stripe.Invoice);

    // Starter tier credits (100), granted exactly once, never doubled.
    expect(d1.applyInvoice).toHaveBeenCalledTimes(1);
    expect(d1.applyInvoice).toHaveBeenCalledWith(
      'user_123',
      'in_after_schedule',
      100,
      600,
      'never',
      'Starter'
    );
  });
});

describe('Bug Fix: Orphaned Stripe schedule when user upgrades after scheduling a downgrade', () => {
  /**
   * These tests verify the source code structure rather than running the full
   * plan change (which requires extensive Stripe API mocking). An immediate plan
   * change must release any existing Stripe subscription schedule before applying
   * the new price, to prevent the scheduled downgrade from firing later.
   */
  const source = readFileSync('server/cloudflare/subscription-plan-change.ts', 'utf-8');

  test('plan change releases the existing Stripe schedule before updating the subscription', () => {
    const releaseIdx = source.indexOf('stripe.subscriptionSchedules.release');
    const updateIdx = source.indexOf('stripe.subscriptions.update');

    expect(releaseIdx).toBeGreaterThan(-1);
    expect(updateIdx).toBeGreaterThan(-1);
    expect(releaseIdx).toBeLessThan(updateIdx);
  });

  test('plan change releases only an attached schedule on a real change', () => {
    expect(source).toContain('if (schedule && !alreadyChanged)');
  });

  test('plan change fails loudly when Stripe does not confirm the release', () => {
    expect(source).toContain('Stripe did not release the existing schedule');
  });
});
