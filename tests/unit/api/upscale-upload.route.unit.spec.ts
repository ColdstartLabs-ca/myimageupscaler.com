import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  batch: vi.fn(),
  presignPut: vi.fn(),
  buildInputKey: vi.fn((storagePath: string) => `inputs/${storagePath}`),
  serverEnv: { ENV: 'test', NODE_ENV: 'test' },
}));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));

vi.mock('@shared/config/env', () => ({ serverEnv: mocks.serverEnv }));
vi.mock('@server/services/r2-storage.service', () => ({
  presignPut: mocks.presignPut,
  buildInputKey: mocks.buildInputKey,
  R2_PRIVATE_BUCKET: 'miu-private',
}));

import { POST } from '@/app/api/upscale/upload/route';
import { IMAGE_VALIDATION } from '@shared/validation/upscale.schema';

function request(body: Record<string, unknown>): NextRequest {
  return requestWithUser('user-1', body);
}

function requestWithUser(userId: string, body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/upscale/upload', {
    method: 'POST',
    headers: { 'X-User-Id': userId, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function streamedRequest(chunks: Uint8Array[]): NextRequest {
  let nextChunk = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[nextChunk++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });

  return new NextRequest('http://localhost/api/upscale/upload', {
    method: 'POST',
    headers: { 'X-User-Id': 'user-1', 'content-type': 'application/json' },
    body,
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });
}

function setProfile(row: Record<string, unknown> | null): void {
  mocks.batch.mockResolvedValue([{ results: row ? [row] : [] }]);
}

describe('POST /api/upscale/upload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.context.mockReset();
    mocks.context.mockReturnValue({
      env: { APP_DB: { prepare: () => ({ bind: vi.fn() }), batch: mocks.batch } },
    });
    setProfile({
      subscription_status: null,
      subscription_tier: null,
      purchased_credits_balance: 0,
    });
    mocks.presignPut.mockResolvedValue('https://r2.example/presigned-put');
  });

  it('returns a user-scoped R2 presigned PUT for an allowed image', async () => {
    const response = await POST(
      request({
        filename: 'photo.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        jobId: '11111111-1111-4111-8111-111111111111',
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      storagePath: 'user-1/11111111-1111-4111-8111-111111111111.png',
      uploadUrl: 'https://r2.example/presigned-put',
    });
    expect(mocks.buildInputKey).toHaveBeenCalledWith(
      'user-1/11111111-1111-4111-8111-111111111111.png'
    );
    expect(mocks.presignPut).toHaveBeenCalledWith({
      bucket: 'miu-private',
      key: 'inputs/user-1/11111111-1111-4111-8111-111111111111.png',
      sizeBytes: 1024,
      contentType: 'image/png',
    });
  });

  it('grants upload using D1 account entitlements when configured', async () => {
    const bind = vi.fn();
    const db = {
      prepare: vi.fn(() => ({ bind })),
      batch: vi.fn().mockResolvedValue([
        {
          results: [
            {
              subscription_status: null,
              subscription_tier: null,
              purchased_credits_balance: 3,
            },
          ],
        },
      ]),
    };
    mocks.context.mockReturnValue({ env: { APP_DB: db } });
    const response = await POST(
      request({
        filename: 'paid.png',
        mimeType: 'image/png',
        sizeBytes: IMAGE_VALIDATION.MAX_SIZE_FREE + 1,
        jobId: '11111111-1111-4111-8111-111111111111',
      })
    );
    expect(response.status).toBe(200);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining('credit_balance_projection'));
    expect(bind).toHaveBeenCalledWith('user-1');
  });

  it('rejects a declared file above the free-tier limit before granting upload', async () => {
    const response = await POST(
      request({
        filename: 'large.png',
        mimeType: 'image/png',
        sizeBytes: IMAGE_VALIDATION.MAX_SIZE_FREE + 1,
        jobId: '11111111-1111-4111-8111-111111111111',
      })
    );

    expect(response.status).toBe(413);
    expect(mocks.presignPut).not.toHaveBeenCalled();
  });

  it('grants a paid upload for the reported 10.05 MiB JPEG regression', async () => {
    setProfile({
      subscription_status: 'active',
      subscription_tier: 'pro',
      purchased_credits_balance: 0,
    });

    const response = await POST(
      request({
        filename: 'os-x-yosemite-half-dome-yosemite-national-park-yosemite-4832x2718-4047.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 10_539_824,
        jobId: '11111111-1111-4111-8111-111111111111',
      })
    );

    expect(response.status).toBe(200);
  });

  it('rejects an oversized chunked grant body before account or storage access', async () => {
    const response = await POST(
      streamedRequest([new Uint8Array(8 * 1024), new Uint8Array([0x7b])])
    );

    expect(response.status).toBe(413);
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(mocks.presignPut).not.toHaveBeenCalled();
  });

  it('rejects inline imageData instead of silently stripping it', async () => {
    const response = await POST(
      request({
        filename: 'photo.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        jobId: '11111111-1111-4111-8111-111111111111',
        imageData: 'data:image/png;base64,large-inline-payload',
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(mocks.presignPut).not.toHaveBeenCalled();
  });

  it('rejects UUID-shaped job IDs that are not UUIDv4', async () => {
    const response = await POST(
      request({
        filename: 'photo.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        jobId: '77777777-7777-7777-7777-777777777777',
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(mocks.presignPut).not.toHaveBeenCalled();
  });

  it('still requires a database profile for non-mock users when the lookup fails', async () => {
    setProfile(null);

    const response = await POST(
      requestWithUser('real-user-id', {
        filename: 'photo.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        jobId: '11111111-1111-4111-8111-111111111111',
      })
    );

    expect(response.status).toBe(503);
    expect(mocks.presignPut).not.toHaveBeenCalled();
  });
});
