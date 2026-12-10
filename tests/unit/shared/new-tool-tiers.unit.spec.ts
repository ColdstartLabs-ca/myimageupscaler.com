import { describe, expect, it } from 'vitest';
import { QUALITY_TIER_CONFIG, QUALITY_TIER_SCALES } from '@shared/types/coreflow.types';
import { MODEL_COSTS } from '@shared/config/model-costs.config';
import {
  calculateFinalProviderAwareCredits,
  getCreditsForTierAtScale,
} from '@shared/config/subscription.utils';
import { upscaleSchema } from '@shared/validation/upscale.schema';
import { buildModelInput } from '@server/services/replicate/builders/model-input.builder';
import { ModelRegistry } from '@server/services/model-registry';
import { detectMimeTypeFromUrl } from '@server/services/replicate/utils/output-parser';
import type { IUpscaleInput } from '@shared/validation/upscale.schema';

const imageData =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// The API request carries a storage path instead of image bytes.
const apiRequestFor = (qualityTier: 'colorize' | 'vectorize') => {
  const { imageData: _imageData, ...rest } = inputFor(qualityTier);
  return {
    ...rest,
    storagePath: 'uploads/u/input.png',
    jobId: '7d9f1f3e-6a3b-4a8e-9a65-1f0d2c3b4a5e',
  };
};

const inputFor = (qualityTier: 'colorize' | 'vectorize', scale: 2 | 4 = 2): IUpscaleInput => ({
  imageData,
  mimeType: 'image/png',
  config: {
    qualityTier,
    scale,
    additionalOptions: {
      smartAnalysis: false,
      enhance: true,
      enhanceFaces: false,
      preserveText: false,
    },
  },
});

describe('colorize tier (Nano Banana 3 with a colorize prompt)', () => {
  it('reuses the nano-banana-pro model with a prompt that replaces the generic one', () => {
    const tier = QUALITY_TIER_CONFIG.colorize;
    expect(tier.modelId).toBe('nano-banana-pro');
    expect(tier.genericPromptOverride).toBe(true);
    expect(tier.customPrompt).toMatch(/coloriz/i);
    expect(QUALITY_TIER_SCALES.colorize).toEqual([2, 4]);
  });

  it('charges 5 credits at 2x and 10 at 4x', () => {
    expect(getCreditsForTierAtScale('colorize', 2)).toBe(5);
    expect(getCreditsForTierAtScale('colorize', 4)).toBe(10);
    expect(
      calculateFinalProviderAwareCredits({
        modelId: 'nano-banana-pro',
        qualityTier: 'colorize',
        scale: 2,
      }).finalCredits
    ).toBe(5);
  });

  it('sends the colorize prompt to Nano Banana 3 at 2K', () => {
    const input = buildModelInput('nano-banana-pro', inputFor('colorize'));
    expect(input).toMatchObject({
      prompt: QUALITY_TIER_CONFIG.colorize.customPrompt,
      resolution: '2K',
      image_input: [imageData],
    });
  });

  it('is a paid tier accepted by the API schema', () => {
    expect(MODEL_COSTS.PREMIUM_QUALITY_TIERS).toContain('colorize');
    expect(upscaleSchema.safeParse(apiRequestFor('colorize')).success).toBe(true);
  });
});

describe('vectorize tier (recraft-ai/recraft-vectorize, SVG output)', () => {
  it('runs recraft-vectorize as an enhancement-only tier', () => {
    expect(QUALITY_TIER_CONFIG.vectorize.modelId).toBe('recraft-vectorize');
    expect(QUALITY_TIER_SCALES.vectorize).toEqual([]);
    const model = ModelRegistry.getInstance().getModel('recraft-vectorize');
    expect(model?.modelVersion).toMatch(/^recraft-ai\/recraft-vectorize/);
    expect(model?.supportedScales).toEqual([]);
    expect(model?.tierRestriction).toBe('hobby');
  });

  it('charges 1 credit', () => {
    expect(getCreditsForTierAtScale('vectorize', 2)).toBe(1);
    expect(
      calculateFinalProviderAwareCredits({
        modelId: 'recraft-vectorize',
        qualityTier: 'vectorize',
        scale: 2,
      }).finalCredits
    ).toBe(1);
  });

  it('builds an image-only provider input', () => {
    expect(buildModelInput('recraft-vectorize', inputFor('vectorize'))).toEqual({
      image: imageData,
    });
  });

  it('is a paid tier accepted by the API schema', () => {
    expect(MODEL_COSTS.PREMIUM_QUALITY_TIERS).toContain('vectorize');
    expect(upscaleSchema.safeParse(apiRequestFor('vectorize')).success).toBe(true);
  });

  it('types an .svg output as image/svg+xml', () => {
    expect(detectMimeTypeFromUrl('https://replicate.delivery/xezq/abc/output.svg')).toBe(
      'image/svg+xml'
    );
    expect(detectMimeTypeFromUrl('https://replicate.delivery/xezq/abc/output.png')).toBe(
      'image/png'
    );
  });
});
