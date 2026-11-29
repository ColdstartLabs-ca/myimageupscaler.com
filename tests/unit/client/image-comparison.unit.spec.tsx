/**
 * Unit tests for ImageComparison component
 * Tests explicit transparency and checkerboard background handling
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import React from 'react';

// Mock lucide-react icons
vi.mock('lucide-react', () => ({
  ArrowLeftRight: () => null,
  Check: () => null,
  Download: () => null,
  ImagePlus: () => null,
  ZoomIn: () => null,
  ZoomOut: () => null,
}));

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

const trackMock = vi.fn();
vi.mock('@client/analytics/analyticsClient', () => ({
  analytics: { track: (...args: unknown[]) => trackMock(...args) },
}));

// Mock Button component
vi.mock('@client/components/ui/Button', () => ({
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button onClick={onClick} data-testid="download-button">
      {children}
    </button>
  ),
}));

// Mock useRegionTier to prevent fetch('/api/geo') in tests
vi.mock('@client/hooks/useRegionTier', () => ({
  useRegionTier: () => ({
    tier: 'standard',
    pricingRegion: 'standard',
    discountPercent: 0,
    isRestricted: false,
    isLoading: false,
  }),
}));

describe('ImageComparison', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('transparency handling', () => {
    // The enhanced image's own wrapper carries the transparency treatment. The
    // outer frame always has a checkerboard that the opaque surface covers.
    const enhancedLayer = (container: HTMLElement) =>
      container.querySelector('img[alt="Enhanced image result"]')!.parentElement!;

    it('does not treat an opaque result delivered as a blob: URL as transparent', async () => {
      const { ImageComparison } =
        await import('@/client/components/features/image-processing/ImageComparison');

      const { container } = render(
        <ImageComparison
          beforeUrl="blob:https://example.com/before"
          afterUrl="blob:https://example.com/abc123"
          onDownload={() => {}}
        />
      );

      // API-backed upscales are streamed into blob: URLs; the URL scheme says
      // nothing about alpha, so no checkerboard may be painted behind them.
      expect(enhancedLayer(container).className).not.toContain('bg-checkerboard');
      expect(enhancedLayer(container).parentElement!.className).toContain('bg-surface-light');
      expect(trackMock).toHaveBeenCalledWith('image_preview_viewed', { hasTransparency: false });
    });

    it('should not apply checkerboard for regular URLs when hasTransparency is false', async () => {
      const { ImageComparison } =
        await import('@/client/components/features/image-processing/ImageComparison');

      const { container } = render(
        <ImageComparison
          beforeUrl="https://example.com/before.jpg"
          afterUrl="https://example.com/after.jpg"
          onDownload={() => {}}
          hasTransparency={false}
        />
      );

      // The inner container should use bg-surface-light, not bg-checkerboard
      const imagesContainer = container.querySelector('[class*="bg-surface-light"]');
      expect(imagesContainer).toBeTruthy();
    });

    it('should apply checkerboard when hasTransparency is explicitly true', async () => {
      const { ImageComparison } =
        await import('@/client/components/features/image-processing/ImageComparison');

      const { container } = render(
        <ImageComparison
          beforeUrl="https://example.com/before.jpg"
          afterUrl="https://example.com/after.png"
          onDownload={() => {}}
          hasTransparency={true}
        />
      );

      expect(enhancedLayer(container).className).toContain('bg-checkerboard');
    });

    it('should export ImageComparison component', async () => {
      const { ImageComparison } =
        await import('@/client/components/features/image-processing/ImageComparison');
      expect(ImageComparison).toBeDefined();
      expect(typeof ImageComparison).toBe('function');
    });
  });
});
