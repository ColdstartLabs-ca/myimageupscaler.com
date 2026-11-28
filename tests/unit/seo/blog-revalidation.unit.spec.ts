import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { SUPPORTED_LOCALES } from '@/i18n/config';

/**
 * A blog edit must reach readers on the next GET. `revalidatePath` alone purges by
 * `_N_T_` tag, so any tag miss in the OpenNext regional cache keeps stale HTML for
 * the whole page `revalidate` window. The blog mutations therefore also delete the
 * rendered entry from the OpenNext incremental cache (R2 + per-colo copy).
 */

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@lib/middleware/blogApiAuth', () => ({
  verifyBlogApiAuth: vi.fn().mockResolvedValue({ authenticated: true }),
  blogApiErrorResponse: vi.fn(
    (code: string, message: string, status: number) =>
      new Response(JSON.stringify({ code, message }), { status })
  ),
}));

vi.mock('@server/services/blog.service', () => ({
  getBlogPostBySlug: vi.fn(),
  updateBlogPost: vi.fn().mockResolvedValue({ id: 'post-1', slug: 'how-to-clear-up-a-photo' }),
  deleteBlogPost: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@server/monitoring/logger', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
  })),
}));

import { DELETE, PATCH } from '@/app/api/blog/posts/[slug]/route';
import { revalidateBlogPaths } from '@lib/blog/revalidate-blog-paths';

const SLUG = 'how-to-clear-up-a-photo';
const params = { params: Promise.resolve({ slug: SLUG }) };
const scope = globalThis as { incrementalCache?: { delete: (key: string) => Promise<void> } };

const request = (method: string, body?: unknown) =>
  new NextRequest(`http://localhost/api/blog/posts/${SLUG}`, {
    method,
    headers: { 'x-api-key': 'k', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });

type IDeleteMock = Mock<(key: string) => Promise<void>>;

const expectFullInvalidation = (deleteMock: IDeleteMock) => {
  for (const locale of SUPPORTED_LOCALES) {
    expect(revalidatePath).toHaveBeenCalledWith(`/${locale}/blog/${SLUG}`);
    expect(revalidatePath).toHaveBeenCalledWith(`/${locale}/blog`);
    expect(deleteMock).toHaveBeenCalledWith(`/${locale}/blog/${SLUG}`);
  }
  expect(deleteMock).toHaveBeenCalledWith(`/blog/${SLUG}`);
};

describe('blog mutations invalidate the tag cache and the incremental cache', () => {
  let deleteMock: IDeleteMock;
  const previous = scope.incrementalCache;

  beforeEach(() => {
    vi.mocked(revalidatePath).mockClear();
    deleteMock = vi.fn<(key: string) => Promise<void>>().mockResolvedValue(undefined);
    scope.incrementalCache = { delete: deleteMock };
  });

  afterEach(() => {
    scope.incrementalCache = previous;
  });

  it('PATCH revalidates every locale path and deletes the cached HTML entries', async () => {
    const response = await PATCH(request('PATCH', { title: 'New title' }), params);

    expect(response.status).toBe(200);
    expectFullInvalidation(deleteMock);
  });

  it('DELETE revalidates every locale path and deletes the cached HTML entries', async () => {
    const response = await DELETE(request('DELETE'), params);

    expect(response.status).toBe(200);
    expectFullInvalidation(deleteMock);
  });

  it('stays non-fatal when the OpenNext incremental cache is absent (next dev, tests)', async () => {
    delete scope.incrementalCache;

    await expect(revalidateBlogPaths(SLUG)).resolves.toBeUndefined();
    expect(revalidatePath).toHaveBeenCalledWith(`/en/blog/${SLUG}`);
  });

  it('stays non-fatal when the incremental cache delete rejects', async () => {
    deleteMock.mockRejectedValue(new Error('R2 unavailable'));

    await expect(revalidateBlogPaths(SLUG)).resolves.toBeUndefined();
    expect(revalidatePath).toHaveBeenCalledWith(`/en/blog/${SLUG}`);
  });
});
