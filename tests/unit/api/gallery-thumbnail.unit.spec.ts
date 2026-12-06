/**
 * Gallery Thumbnail Route Unit Tests (SQR02)
 *
 * Contract under test for GET /api/gallery/thumb/[id]:
 * - 401 without the middleware-supplied X-User-Id header.
 * - 400 for an id that is not a UUID v4.
 * - Loads `id, user_id, storage_path` by id; 404 when missing.
 * - 403 for another owner BEFORE any presign or fetch.
 * - Owner: presigns `miu-private` `saved/<storage_path>` for 3600s and proxies it
 *   through Cloudflare Image Resizing (width 400, format auto, redirect error,
 *   cache no-store), streaming the image with a private no-store nosniff response.
 * - A non-OK transform falls back to a plain fetch without cf options.
 * - Fallback failure or a non-image payload fails with 502.
 * - The presigned URL is never returned to the client.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  batch: vi.fn(),
  cloudflare: vi.fn(),
  presignGet: vi.fn(),
  buildSavedKey: vi.fn((storagePath: string) => `saved/${storagePath}`),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: h.cloudflare }));

vi.mock('@server/services/r2-storage.service', () => ({
  presignGet: h.presignGet,
  buildSavedKey: h.buildSavedKey,
  R2_PRIVATE_BUCKET: 'miu-private',
}));

vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
  }),
}));

import { GET } from '@/app/api/gallery/thumb/[id]/route';

const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

const SIGNED_URL = 'https://r2.example/signed-thumb';
const VALID_ID = '11111111-1111-4111-8111-111111111111';
const STORAGE_PATH = 'user-1/abc.webp';

function request(userId?: string, pathId = VALID_ID) {
  const headers: Record<string, string> = {};
  if (userId) headers['X-User-Id'] = userId;
  return new NextRequest(`http://localhost/api/gallery/thumb/${pathId}`, {
    method: 'GET',
    headers,
  });
}

function ctx(id = VALID_ID) {
  return { params: Promise.resolve({ id }) };
}

function setD1(row: unknown, registryRows: unknown[] = [], registryError: unknown = null) {
  h.batch.mockImplementation(async (statements: { sql: string }[]) => {
    const [{ sql }] = statements;
    if (sql.includes('FROM saved_images')) return [{ results: row ? [row] : [] }];
    if (sql.includes('FROM gallery_expiry_backups')) {
      if (registryError) throw new Error('registry down');
      return [{ results: registryRows }];
    }
    throw new Error(`unexpected query: ${sql}`);
  });
}

function imageResponse(contentType = 'image/webp', bytes = [1, 2, 3]) {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

describe('GET /api/gallery/thumb/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.cloudflare.mockReturnValue({
      env: {
        APP_DB: {
          prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ sql, values }) }),
          batch: h.batch,
        },
      },
    });
    setD1(null);
    h.presignGet.mockResolvedValue(SIGNED_URL);
    fetchMock.mockResolvedValue(imageResponse());
  });

  test('returns 401 when the middleware user header is missing', async () => {
    const res = await GET(request(undefined), ctx());
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('returns 400 for an id that is not a UUID v4', async () => {
    const asShapedButNotV4 = '11111111-1111-7111-8111-111111111111';
    expect((await GET(request('user-1', 'not-a-uuid'), ctx('not-a-uuid'))).status).toBe(400);
    expect((await GET(request('user-1', asShapedButNotV4), ctx(asShapedButNotV4))).status).toBe(
      400
    );
    expect(h.presignGet).not.toHaveBeenCalled();
  });

  test('returns 404 when the image row does not exist', async () => {
    setD1(null);
    const res = await GET(request('user-1'), ctx());
    expect(res.status).toBe(404);
    expect(h.presignGet).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('returns 403 for another owner before signing or fetching', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'someone-else',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });
    const res = await GET(request('user-1'), ctx());
    expect(res.status).toBe(403);
    expect(h.presignGet).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('presigns the saved key and proxies the transformed image', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'user-1',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });

    const res = await GET(request('user-1'), ctx());

    expect(h.buildSavedKey).toHaveBeenCalledWith(STORAGE_PATH);
    expect(h.presignGet).toHaveBeenCalledWith('miu-private', `saved/${STORAGE_PATH}`, 3600);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(calledUrl).toBe(SIGNED_URL);
    expect(init.cf).toMatchObject({ image: { width: 400, format: 'auto' } });
    expect(init.redirect).toBe('manual');
    expect(init.cache).toBe('no-store');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/webp');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('cache-control')).toContain('private');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.byteLength).toBe(3);
  });

  test.each([false, true])(
    'uses workerd-supported manual redirects with fallback=%s',
    async fallback => {
      setD1({
        id: VALID_ID,
        user_id: 'user-1',
        storage_path: STORAGE_PATH,
        storage_backend: 'r2',
      });
      fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
        if (init.redirect === 'error') throw new TypeError('Invalid redirect value: error');
        if (fallback && fetchMock.mock.calls.length === 1)
          return new Response(null, { status: 500 });
        return imageResponse();
      });
      const res = await GET(request('user-1'), ctx());
      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(fallback ? 2 : 1);
      for (const [url, init] of fetchMock.mock.calls) {
        expect(url).toBe(SIGNED_URL);
        expect(init.redirect).toBe('manual');
      }
    }
  );

  test('rejects redirect responses without fetching their Location', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'user-1',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });
    fetchMock.mockImplementation(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://other.example/private-image' },
        })
    );
    const res = await GET(request('user-1'), ctx());
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('location')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe(SIGNED_URL);
      expect(init.redirect).toBe('manual');
    }
  });

  test('falls back to a plain fetch when the transform is not OK', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'user-1',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fetchMock.mockResolvedValueOnce(imageResponse('image/png'));

    const res = await GET(request('user-1'), ctx());

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const fallbackInit = fetchMock.mock.calls[1][1] as Record<string, unknown> | undefined;
    expect(fallbackInit?.cf).toBeUndefined();
    expect(fallbackInit?.redirect).toBe('manual');
    expect(res.headers.get('content-type')).toContain('image/png');
  });

  test('falls back when the transform fetch throws', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'user-1',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });
    fetchMock.mockRejectedValueOnce(new Error('transformation unavailable'));
    fetchMock.mockResolvedValueOnce(imageResponse('image/png'));
    const res = await GET(request('user-1'), ctx());
    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[1][1].cf).toBeUndefined();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  test('returns 502 when the fallback fetch fails', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'user-1',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fetchMock.mockRejectedValueOnce(new Error('network down'));

    const res = await GET(request('user-1'), ctx());
    expect(res.status).toBe(502);
  });

  test('returns 502 when the upstream payload is not an image', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'user-1',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });
    fetchMock.mockResolvedValueOnce(
      new Response('not an image', { status: 200, headers: { 'content-type': 'text/html' } })
    );

    const res = await GET(request('user-1'), ctx());
    expect(res.status).toBe(502);
  });

  test('never returns the presigned URL to the client', async () => {
    setD1({
      id: VALID_ID,
      user_id: 'user-1',
      storage_path: STORAGE_PATH,
      storage_backend: 'r2',
    });

    const res = await GET(request('user-1'), ctx());

    const headerValues = [...res.headers.entries()].flat().join(' ');
    const body = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()));
    expect(headerValues).not.toContain(SIGNED_URL);
    expect(body).not.toContain(SIGNED_URL);
  });

  test('serves a deleting image from its immutable archive key', async () => {
    const sha = 'a'.repeat(64);
    setD1({ id: VALID_ID, user_id: 'user-1', storage_path: STORAGE_PATH, storage_backend: 'r2' }, [
      {
        image_id: VALID_ID,
        user_id: 'user-1',
        storage_path: STORAGE_PATH,
        sha256: sha,
        archive_key: `archive/gallery/${VALID_ID}/${sha}`,
      },
    ]);

    const res = await GET(request('user-1'), ctx());

    expect(h.presignGet).toHaveBeenCalledWith(
      'miu-private',
      `archive/gallery/${VALID_ID}/${sha}`,
      3600
    );
    expect(res.status).toBe(200);
  });

  test('binds the archive proof lookup to the caller and the owned image id', async () => {
    const sha = 'a'.repeat(64);
    const archiveKey = `archive/gallery/${VALID_ID}/${sha}`;
    setD1({ id: VALID_ID, user_id: 'user-1', storage_path: STORAGE_PATH, storage_backend: 'r2' }, [
      {
        image_id: VALID_ID,
        user_id: 'user-1',
        storage_path: STORAGE_PATH,
        sha256: sha,
        archive_key: archiveKey,
      },
    ]);
    const response = await GET(request('user-1'), ctx());
    expect(response.status).toBe(200);
    expect(h.batch.mock.calls[1]?.[0][0]).toEqual({
      sql: expect.stringMatching(/WHERE user_id = \?/),
      values: ['user-1', JSON.stringify([VALID_ID])],
    });
    expect(h.presignGet).toHaveBeenCalledWith('miu-private', archiveKey, 3600);
  });

  test('checks ownership before any archive lookup or signing', async () => {
    const sha = 'a'.repeat(64);
    setD1(
      { id: VALID_ID, user_id: 'someone-else', storage_path: STORAGE_PATH, storage_backend: 'r2' },
      [
        {
          image_id: VALID_ID,
          user_id: 'someone-else',
          storage_path: STORAGE_PATH,
          sha256: sha,
          archive_key: `archive/gallery/${VALID_ID}/${sha}`,
        },
      ]
    );

    const res = await GET(request('user-1'), ctx());

    expect(res.status).toBe(403);
    expect(h.batch).toHaveBeenCalledTimes(1);
    expect(h.presignGet).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('fails closed when the expiry registry lookup errors', async () => {
    setD1(
      { id: VALID_ID, user_id: 'user-1', storage_path: STORAGE_PATH, storage_backend: 'r2' },
      [],
      {
        message: 'registry down',
      }
    );

    const res = await GET(request('user-1'), ctx());

    expect(res.status).toBe(502);
    expect(h.presignGet).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each(['gcs', undefined])(
    'returns 502 for an unsupported backend without signing or fetching (%s)',
    async backend => {
      setD1({
        id: VALID_ID,
        user_id: 'user-1',
        storage_path: STORAGE_PATH,
        storage_backend: backend,
      });

      const res = await GET(request('user-1'), ctx());

      expect(res.status).toBe(502);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(h.batch).toHaveBeenCalledTimes(1);
      expect(h.presignGet).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );
});
