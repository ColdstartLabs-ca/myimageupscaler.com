import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const { listImages, getUsage } = vi.hoisted(() => ({
  listImages: vi.fn(),
  getUsage: vi.fn(),
}));

vi.mock('@server/services/galleryStorage.service', () => ({ listImages, getUsage }));
vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    flush: async () => {},
  }),
}));

import { GET } from '@app/api/gallery/route';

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
