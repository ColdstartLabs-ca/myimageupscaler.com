import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { getPlanByKey } from '@shared/config/subscription.utils';

const mocks = vi.hoisted(() => ({
  verifyApiAuth: vi.fn(),
  readActive: vi.fn(),
  readTreatment: vi.fn(),
  readAccepted: vi.fn(),
  changeD1Subscription: vi.fn(),
  database: { prepare: vi.fn(), batch: vi.fn() },
}));

vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: mocks.verifyApiAuth }));
vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => mocks.database,
}));
vi.mock('@server/cloudflare/subscription-management', () => ({
  readD1ActiveSubscription: mocks.readActive,
}));
vi.mock('@server/cloudflare/subscription-retention', () => ({
  readD1RetentionTreatment: mocks.readTreatment,
  readD1AcceptedRetention: mocks.readAccepted,
}));
vi.mock('@server/cloudflare/subscription-plan-change', () => ({
  changeD1Subscription: mocks.changeD1Subscription,
  D1PlanChangeConflict: class extends Error {
    constructor(
      message: string,
      readonly code = 'PLAN_CHANGE_CONFLICT',
      readonly status = 409
    ) {
      super(message);
    }
  },
}));

import { POST, PUT } from '@/app/api/subscriptions/retention-offer/route';
import { D1PlanChangeConflict } from '@server/cloudflare/subscription-plan-change';

const proPriceId = getPlanByKey('pro')?.stripePriceId;
const hobbyPriceId = getPlanByKey('hobby')?.stripePriceId;

function request(method: 'POST' | 'PUT', body: unknown = { reason: 'too_expensive' }) {
  return new NextRequest('http://localhost/api/subscriptions/retention-offer', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('subscription retention offer route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyApiAuth.mockResolvedValue({ user: { id: 'user-1' } });
    mocks.readActive.mockResolvedValue({
      id: 'sub-1',
      price_id: proPriceId,
      cancel_at_period_end: 0,
      scheduled_price_id: null,
    });
    mocks.readTreatment.mockResolvedValue(true);
    mocks.changeD1Subscription.mockResolvedValue({ status: 'scheduled' });
  });

  test('requires authentication', async () => {
    mocks.verifyApiAuth.mockResolvedValue({
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    });
    expect((await POST(request('POST'))).status).toBe(401);
    expect((await PUT(request('PUT'))).status).toBe(401);
  });

  test('rejects client-supplied retention offer fields', async () => {
    const shown = await POST(request('POST', { reason: 'too_expensive', targetPriceId: 'x' }));
    expect(shown.status).toBe(400);
    const accepted = await PUT(request('PUT', { reason: 'too_expensive', targetPriceId: 'x' }));
    expect(accepted.status).toBe(400);
    expect(mocks.changeD1Subscription).not.toHaveBeenCalled();
  });

  test('uses the authoritative subscription and returns only the approved lower plan', async () => {
    const response = await POST(request('POST'));
    expect(response.status).toBe(200);
    expect((await response.json()).data.offer).toMatchObject({ targetPlanKey: 'hobby' });
    expect(mocks.readTreatment).toHaveBeenCalledWith(
      mocks.database,
      'user-1',
      expect.objectContaining({
        subscriptionId: 'sub-1',
        currentPriceId: proPriceId,
        targetPriceId: hobbyPriceId,
        currentMonthlyCents: 4900,
        targetMonthlyCents: 1900,
      }),
      true
    );
  });

  test('suppresses the offer after a downgrade is already scheduled', async () => {
    mocks.readActive.mockResolvedValue({
      id: 'sub-1',
      price_id: proPriceId,
      cancel_at_period_end: 0,
      scheduled_price_id: hobbyPriceId,
    });
    const response = await POST(request('POST'));
    expect(await response.json()).toEqual({ data: { offer: null } });
    expect(mocks.readTreatment).not.toHaveBeenCalled();
  });

  test('keeps the holdout from seeing or accepting an offer', async () => {
    mocks.readTreatment.mockResolvedValue(false);
    expect(await (await POST(request('POST'))).json()).toEqual({ data: { offer: null } });
    const accepted = await PUT(request('PUT'));
    expect(accepted.status).toBe(409);
    expect(mocks.changeD1Subscription).not.toHaveBeenCalled();
  });

  test('returns no offer for product-quality reasons', async () => {
    const response = await POST(request('POST', { reason: 'technical_issues' }));
    expect(await response.json()).toEqual({ data: { offer: null } });
  });

  test('rejects acceptance without an active subscription or with cancellation scheduled', async () => {
    mocks.readActive.mockResolvedValue(null);
    expect((await PUT(request('PUT'))).status).toBe(400);
    mocks.readActive.mockResolvedValue({
      id: 'sub-1',
      price_id: proPriceId,
      cancel_at_period_end: 1,
      scheduled_price_id: null,
    });
    expect((await PUT(request('PUT'))).status).toBe(409);
  });

  test('schedules only the server-resolved lower plan through the D1 plan change', async () => {
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { status: 'scheduled' } });
    expect(mocks.changeD1Subscription).toHaveBeenCalledWith(
      mocks.database,
      'user-1',
      expect.objectContaining({ key: 'hobby' }),
      hobbyPriceId,
      expect.objectContaining({ subscriptionId: 'sub-1', targetPriceId: hobbyPriceId })
    );
  });

  test('returns the existing scheduled downgrade on retry without another Stripe change', async () => {
    mocks.readActive.mockResolvedValue({
      id: 'sub-1',
      price_id: proPriceId,
      cancel_at_period_end: 0,
      scheduled_price_id: hobbyPriceId,
    });
    mocks.readAccepted.mockResolvedValue('2027-01-01T00:00:00.000Z');
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        status: 'scheduled',
        idempotent_replay: true,
        effective_date: '2027-01-01T00:00:00.000Z',
      },
    });
    expect(mocks.changeD1Subscription).not.toHaveBeenCalled();
  });

  test('rejects a pre-existing normal downgrade instead of claiming it as retention', async () => {
    mocks.readActive.mockResolvedValue({
      id: 'sub-1',
      price_id: proPriceId,
      cancel_at_period_end: 0,
      scheduled_price_id: hobbyPriceId,
    });
    mocks.readAccepted.mockResolvedValue(null);
    expect((await PUT(request('PUT'))).status).toBe(409);
    expect(mocks.changeD1Subscription).not.toHaveBeenCalled();
  });

  test('reports processing for an interrupted claim without replaying Stripe', async () => {
    mocks.changeD1Subscription.mockRejectedValue(
      new D1PlanChangeConflict('A plan change is already in progress')
    );
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      data: { status: 'processing', idempotent_replay: true },
    });
  });

  test('maps other plan change conflicts and unexpected failures', async () => {
    mocks.changeD1Subscription.mockRejectedValueOnce(
      new D1PlanChangeConflict('Subscription changed', 'SUBSCRIPTION_CHANGED', 409)
    );
    const conflict = await PUT(request('PUT'));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: 'Subscription changed' });

    mocks.changeD1Subscription.mockRejectedValueOnce(new Error('Stripe unavailable'));
    const failed = await PUT(request('PUT'));
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: 'Unable to process retention offer' });
  });
});
