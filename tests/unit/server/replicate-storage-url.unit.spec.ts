import { describe, expect, it } from 'vitest';

import { buildModelInput } from '@server/services/replicate/builders/model-input.builder';
import { createModelInputContext } from '@server/services/replicate/builders/model-input.types';
import { DEFAULT_ENHANCEMENT_SETTINGS } from '@shared/types/coreflow.types';

describe('Replicate storage URL input', () => {
  it('preserves an HTTPS image reference instead of wrapping it as base64', () => {
    const signedUrl =
      'https://example.supabase.co/storage/v1/object/sign/upscale-inputs/user/image.png?token=signed';

    const context = createModelInputContext({
      imageData: signedUrl,
      mimeType: 'image/png',
      config: {
        qualityTier: 'quick',
        scale: 2,
        additionalOptions: DEFAULT_ENHANCEMENT_SETTINGS,
      },
    });

    expect(context.imageDataUrl).toBe(signedUrl);
  });

  it('preserves validated dimensions for URL-backed Seedream inputs', () => {
    const signedUrl =
      'https://example.supabase.co/storage/v1/object/sign/upscale-inputs/user/image.png?token=signed';

    const input = buildModelInput('seedream', {
      imageData: signedUrl,
      mimeType: 'image/png',
      originalWidth: 3000,
      originalHeight: 2000,
      config: {
        qualityTier: 'seedream-edit',
        scale: 2,
        additionalOptions: DEFAULT_ENHANCEMENT_SETTINGS,
      },
    });

    // The validated 3000x2000 dimensions push the 2x target past 2K, so seedream-5-lite gets 3K.
    expect(input).toMatchObject({
      image_input: [signedUrl],
      size: '3K',
    });
  });
});
