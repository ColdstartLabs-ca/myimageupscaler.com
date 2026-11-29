/**
 * Gallery save must keep browser-held results on the multipart upload path.
 * A blob: URL is local to the tab, so the JSON remote-URL contract can only
 * reject it with a generic validation error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const showToast = vi.fn();
const track = vi.fn();

vi.mock('@client/store/toastStore', () => ({
  useToastStore: () => ({ showToast }),
}));
vi.mock('@client/analytics/analyticsClient', () => ({
  analytics: { track: (...args: unknown[]) => track(...args) },
}));
vi.mock('@shared/utils/supabase/client', () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'token' } } }),
    },
  }),
}));

const BLOB_URL = 'blob:https://myimageupscaler.com/opaque-result';

function mockFetch(resultBlob: Blob) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    // Plain object: jsdom Blobs lose their MIME type through undici's Response.
    if (url === BLOB_URL) return { ok: true, status: 200, blob: async () => resultBlob };
    if (url === '/api/gallery') {
      return new Response(
        JSON.stringify({ success: true, data: { id: 'saved-1' }, usage: { current_count: 1 } }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

describe('useGallery blob save fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Optional WebP optimization fails, e.g. full-size decode/canvas pressure.
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('decode failed');
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uploads the original blob through multipart when WebP conversion fails', async () => {
    const calls = mockFetch(new Blob([new Uint8Array(1024)], { type: 'image/png' }));
    const { useGallery } = await import('@/client/hooks/useGallery');
    const { result } = renderHook(() => useGallery());

    let saved = false;
    await act(async () => {
      saved = await result.current.saveImage({
        imageUrl: BLOB_URL,
        filename: 'photo.jpg',
        width: 4992,
        height: 3328,
        modelUsed: 'quick',
        processingMode: 'upscale',
      });
    });

    const galleryCalls = calls.filter(call => call.url === '/api/gallery');
    expect(galleryCalls).toHaveLength(1);
    expect(galleryCalls[0].init?.body).toBeInstanceOf(FormData);
    const form = galleryCalls[0].init?.body as FormData;
    expect((form.get('file') as File).type).toBe('image/png');
    expect(form.get('width')).toBe('4992');
    expect(form.get('height')).toBe('3328');
    expect(saved).toBe(true);
  });

  it('never sends a blob: URL to the JSON gallery contract', async () => {
    const calls = mockFetch(new Blob([new Uint8Array(1024)], { type: 'image/png' }));
    const { useGallery } = await import('@/client/hooks/useGallery');
    const { result } = renderHook(() => useGallery());

    await act(async () => {
      await result.current.saveImage({ imageUrl: BLOB_URL, filename: 'photo.jpg' });
    });

    for (const call of calls.filter(c => c.url === '/api/gallery')) {
      expect(typeof call.init?.body === 'string' ? call.init.body : '').not.toContain('blob:');
    }
  });

  it('reports a size-specific error without a malformed request when the original exceeds 10 MB', async () => {
    const calls = mockFetch(
      new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'image/png' })
    );
    const { useGallery } = await import('@/client/hooks/useGallery');
    const { result } = renderHook(() => useGallery());

    let saved = true;
    await act(async () => {
      saved = await result.current.saveImage({ imageUrl: BLOB_URL, filename: 'photo.jpg' });
    });

    expect(saved).toBe(false);
    expect(calls.filter(call => call.url === '/api/gallery')).toHaveLength(0);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: expect.stringMatching(/10 ?MB/) })
    );
    expect(track).toHaveBeenCalledWith(
      'gallery_save_failed',
      expect.objectContaining({ stage: 'payload_validation', reason: 'file_too_large' })
    );
  });
});
