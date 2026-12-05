import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../../../app/api/webhooks/stripe/route';

const cloudflareContext = vi.hoisted(() => vi.fn());
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: cloudflareContext }));

vi.mock('@server/stripe', () => ({
  stripe: {
    webhooks: {
      constructEventAsync: vi.fn(),
    },
    subscriptions: {
      retrieve: vi.fn(),
    },
  },
  STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: {
    STRIPE_SECRET_KEY: 'sk_test_dummy_key',
    ENV: 'test',
  },
  clientEnv: {},
}));

describe('Stripe Webhook Idempotency', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cloudflareContext.mockReturnValue(undefined);
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  test('requires a durable receipt before a delivery can fulfill', async () => {
    const event = {
      id: 'evt_d1_failure',
      type: 'checkout.session.completed',
      data: {
        object: {
          mode: 'payment',
          payment_status: 'paid',
          metadata: { user_id: 'owner', credits: '6' },
        },
      },
    };
    const prepare = vi.fn().mockReturnValue({ bind: vi.fn() });
    const batch = vi.fn().mockRejectedValue(new Error('D1 receipts unavailable'));
    cloudflareContext.mockReturnValue({ env: { APP_DB: { prepare, batch } } });
    const request = new NextRequest('http://localhost/api/webhooks/stripe', {
      method: 'POST',
      body: JSON.stringify(event),
      headers: { 'stripe-signature': 'test_signature' },
    });
    const response = await POST(request);
    expect(response.status).toBe(500);
    expect((await response.json()).error).toContain('receipts unavailable');
    expect(batch).toHaveBeenCalledOnce();
  });
});
