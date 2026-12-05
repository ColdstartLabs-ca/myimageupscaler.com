import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  configured: vi.fn(),
  observeTail: vi.fn(),
}));

vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: mocks.configured,
}));
vi.mock('@shared/config/env', () => ({
  serverEnv: { CRON_SECRET: 'tail-secret' },
}));

import { POST } from '@/app/api/cron/upscale-tail-refund/route';

const jobId = '11111111-1111-4111-8111-111111111111';

function request(body: unknown, secret = 'tail-secret'): NextRequest {
  return new NextRequest('https://myimageupscaler.com/api/cron/upscale-tail-refund', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cron-secret': secret },
    body: JSON.stringify(body),
  });
}

describe('POST /api/cron/upscale-tail-refund', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.configured.mockReturnValue({ authority: { observeTail: mocks.observeTail }, env: {} });
    mocks.observeTail.mockResolvedValue('handled');
  });

  it('routes an async Tail observation to the credit authority without refunding it', async () => {
    const response = await POST(request({ jobId, outcome: 'exception', rayId: 'abc-123' }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, refunded: false });
    expect(mocks.observeTail).toHaveBeenCalledWith(jobId, 'exception', 'active_ray:abc-123');
  });

  it('acknowledges a reservation the credit authority does not own without refunding it', async () => {
    mocks.observeTail.mockResolvedValue('legacy');
    const response = await POST(request({ jobId, outcome: 'exceededMemory', rayId: 'abc-123' }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, refunded: false });
  });

  it('fails closed when the credit authority lookup fails', async () => {
    mocks.observeTail.mockRejectedValue(new Error('unavailable'));
    const response = await POST(request({ jobId, outcome: 'exceededCpu', rayId: 'abc-123' }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ success: false, refunded: false });
  });

  it('rejects callers without the shared Tail Worker secret', async () => {
    const response = await POST(request({ jobId, outcome: 'exceededMemory' }, 'wrong'));

    expect(response.status).toBe(401);
    expect(mocks.observeTail).not.toHaveBeenCalled();
  });

  it('rejects client-controlled status codes and non-hard outcomes', async () => {
    const response = await POST(request({ jobId, outcome: 'ok', status: 503 }));

    expect(response.status).toBe(400);
    expect(mocks.observeTail).not.toHaveBeenCalled();
  });

  it('rejects UUID-shaped job IDs that are not UUIDv4', async () => {
    const response = await POST(
      request({
        jobId: '77777777-7777-7777-7777-777777777777',
        outcome: 'exception',
        rayId: 'abc-123',
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.observeTail).not.toHaveBeenCalled();
  });
});
