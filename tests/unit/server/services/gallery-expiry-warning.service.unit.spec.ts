import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PRD-SQR-04 Phase 2 - gallery expiry warning service unit tests.
 * Synthetic data only. The D1 binding and the D1 warning queue are mocked.
 */

const mocks = vi.hoisted(() => ({
  database: { prepare: vi.fn(), batch: vi.fn() },
  queueD1: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => mocks.database,
}));

vi.mock('@server/cloudflare/gallery-expiry-warnings', () => ({
  GALLERY_EXPIRY_WARNING_CAMPAIGN_KEY: 'gallery_expiry_warning',
  GALLERY_EXPIRY_CTA_DESTINATION: '/dashboard',
  GALLERY_EXPIRY_WARNING_INACTIVITY_DAYS: 180,
  queueD1GalleryExpiryWarnings: mocks.queueD1,
}));

import {
  GALLERY_EXPIRY_WARNING_CAMPAIGN_KEY,
  queueGalleryExpiryWarnings,
} from '@server/services/gallery-expiry-warning.service';

const RESULT = { scanned: 2, warned: 1, recovered: 1, failed: 0, alreadyDelivered: 0 };

describe('queueGalleryExpiryWarnings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queueD1.mockResolvedValue(RESULT);
  });

  it('delegates to the D1 warning queue with the D1 binding and returns its counts', async () => {
    await expect(queueGalleryExpiryWarnings({ limit: 10 })).resolves.toEqual(RESULT);

    expect(mocks.queueD1).toHaveBeenCalledWith(mocks.database, 10, expect.any(Date));
  });

  it('bounds the candidate request to 1..50', async () => {
    await queueGalleryExpiryWarnings({ limit: 999 });
    await queueGalleryExpiryWarnings({ limit: 0 });
    await queueGalleryExpiryWarnings();

    expect(mocks.queueD1.mock.calls.map(call => call[1])).toEqual([50, 1, 50]);
  });

  it('re-exports the campaign key from the D1 module', () => {
    expect(GALLERY_EXPIRY_WARNING_CAMPAIGN_KEY).toBe('gallery_expiry_warning');
  });
});
