import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const { listImages, getUsage, saveImage } = vi.hoisted(() => ({
  listImages: vi.fn(),
  getUsage: vi.fn(),
  saveImage: vi.fn(),
}));

vi.mock('@server/services/galleryStorage.service', () => ({ listImages, getUsage, saveImage }));
vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    flush: async () => {},
  }),
}));

import { CutoverWriteFencedError } from '@server/cloudflare/cutover-write';
import { GET, POST } from '@app/api/gallery/route';

it('uses default page and order for the usage-only gallery request', async () => {
  listImages.mockResolvedValue({ images: [], total: 0, page: 1, page_size: 1, has_more: false });
  getUsage.mockResolvedValue({ current_count: 0, max_allowed: 3, can_save_more: true });
  const response = await GET(
    new NextRequest('https://preview.example.test/api/gallery?page_size=1', {
      headers: { 'X-User-Id': 'owner' },
    })
  );
  expect(response.status).toBe(200);
  expect(listImages).toHaveBeenCalledWith('owner', 1, 1, 'created_at_desc');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
});

it('returns a retryable response when gallery storage is fenced', async () => {
  saveImage.mockRejectedValueOnce(new CutoverWriteFencedError());
  const response = await POST(
    new NextRequest('https://preview.example.test/api/gallery', {
      method: 'POST',
      headers: { 'X-User-Id': 'owner', 'content-type': 'application/json' },
      body: JSON.stringify({
        imageUrl: 'https://replicate.delivery/example/image.webp',
        filename: 'image.webp',
      }),
    })
  );
  expect(response.status).toBe(503);
  expect(response.headers.get('retry-after')).toBe('3');
});
