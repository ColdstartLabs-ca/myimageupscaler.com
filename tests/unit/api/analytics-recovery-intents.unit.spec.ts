import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const captureAnalyticsIntentMock = vi.hoisted(() => vi.fn());
const trackServerEventMock = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const getUserMock = vi.hoisted(() => vi.fn());
const configuredDatabaseMock = vi.hoisted(() => vi.fn());
const verifyApiAuthMock = vi.hoisted(() => vi.fn());

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: configuredDatabaseMock,
}));
vi.mock('@lib/middleware/auth', () => ({
  verifyApiAuth: verifyApiAuthMock,
}));

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  flush: vi.fn(() => Promise.resolve()),
}));

vi.mock('@server/services/revenue-recovery.service', () => ({
  getRevenueRecoveryService: vi.fn(() => ({
    captureAnalyticsIntent: captureAnalyticsIntentMock,
  })),
}));

vi.mock('@server/analytics', () => ({
  trackServerEvent: trackServerEventMock,
}));

vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: {
    auth: {
      getUser: getUserMock,
    },
  },
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: {
    ENV: 'test',
    AMPLITUDE_API_KEY: 'test_key',
  },
}));

vi.mock('@server/monitoring/logger', () => ({
  createLogger: vi.fn(() => mockLogger),
}));

import { POST } from '@app/api/analytics/event/route';

function createRequest(body: Record<string, unknown>, token?: string): NextRequest {
  return {
    json: () => Promise.resolve(body),
    headers: {
      get: vi.fn((key: string) => {
        if (key === 'content-length') return '100';
        if (key === 'authorization' && token) return `Bearer ${token}`;
        return null;
      }),
    },
  } as unknown as NextRequest;
}

describe('POST /api/analytics/event recovery intents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configuredDatabaseMock.mockReturnValue(undefined);
    captureAnalyticsIntentMock.mockResolvedValue(true);
    trackServerEventMock.mockResolvedValue(true);
    getUserMock.mockResolvedValue({ data: { user: null }, error: null });
  });

  test('should capture checkout recovery intent for authenticated analytics events', async () => {
    const response = await POST(
      createRequest(
        {
          eventName: 'checkout_opened',
          properties: {
            priceId: 'price_medium',
            selectedType: 'pack',
            selectedKey: 'medium',
          },
          sessionId: 'session_123',
        },
        'test_token_user_analytics'
      )
    );

    expect(response.status).toBe(200);
    expect(captureAnalyticsIntentMock).toHaveBeenCalledWith({
      userId: 'user_analytics',
      eventName: 'checkout_opened',
      properties: expect.objectContaining({
        priceId: 'price_medium',
        selectedType: 'pack',
        selectedKey: 'medium',
      }),
      sessionId: 'session_123',
    });
  });

  test('should not provide user id for anonymous recovery analytics events', async () => {
    const response = await POST(
      createRequest({
        eventName: 'checkout_opened',
        properties: { selectedType: 'pack' },
        sessionId: 'session_anonymous',
      })
    );

    expect(response.status).toBe(200);
    expect(captureAnalyticsIntentMock).toHaveBeenCalledWith({
      userId: undefined,
      eventName: 'checkout_opened',
      properties: expect.objectContaining({ selectedType: 'pack' }),
      sessionId: 'session_anonymous',
    });
  });

  test('binds D1 recovery intent to the verified native session owner', async () => {
    configuredDatabaseMock.mockReturnValue({});
    verifyApiAuthMock.mockResolvedValue({ user: { id: 'native-owner' } });
    const response = await POST(
      new NextRequest('https://trial.example/api/analytics/event', {
        method: 'POST',
        headers: { cookie: 'native=fixture', 'content-length': '100', 'x-user-id': 'forged' },
        body: JSON.stringify({ eventName: 'checkout_opened', properties: { userId: 'forged' } }),
      })
    );

    expect(response.status).toBe(200);
    expect(captureAnalyticsIntentMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'native-owner', properties: {} })
    );
  });

  test('rejects a cross-origin native session before capturing shopping intent', async () => {
    configuredDatabaseMock.mockReturnValue({});
    verifyApiAuthMock.mockResolvedValue({ error: NextResponse.json({}, { status: 403 }) });
    const response = await POST(
      new NextRequest('https://trial.example/api/analytics/event', {
        method: 'POST',
        headers: { cookie: 'native=fixture', 'content-length': '100' },
        body: JSON.stringify({ eventName: 'checkout_opened' }),
      })
    );

    expect(response.status).toBe(403);
    expect(captureAnalyticsIntentMock).not.toHaveBeenCalled();
  });

  test('should reject invalid funnel schema version', async () => {
    const response = await POST(
      createRequest({
        eventName: 'checkout_opened',
        properties: { funnelSchemaVersion: '999' },
        sessionId: 'session_bad_version',
      })
    );

    expect(response.status).toBe(400);
    expect(trackServerEventMock).not.toHaveBeenCalled();
  });

  test('should attach authenticated user id server-side and discard spoofed identity', async () => {
    await POST(
      createRequest(
        {
          eventName: 'checkout_opened',
          properties: {
            funnelSchemaVersion: '1',
            userId: 'spoofed-user',
            user_id: 'spoofed-user',
          },
          sessionId: 'session_secure_identity',
        },
        'test_token_real-user'
      )
    );

    expect(trackServerEventMock).toHaveBeenCalledWith(
      'checkout_opened',
      expect.not.objectContaining({ userId: expect.anything(), user_id: expect.anything() }),
      expect.objectContaining({ userId: 'real-user' })
    );
  });
});
