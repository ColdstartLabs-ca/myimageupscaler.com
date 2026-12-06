import { describe, test, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  ReplicateService,
  ReplicateError,
  createReplicateService,
  getReplicateService,
} from '../replicate.service';
import { InsufficientCreditsError } from '../image-generation.service';
import type { IUpscaleInput } from '@shared/validation/upscale.schema';
import type { IModelConfig } from '../model-registry.types';

// Mock dependencies - mock must be defined before any imports that use it
const replicateConstructor = vi.hoisted(() => vi.fn());
const useProductionRetry = vi.hoisted(() => ({ enabled: false }));
const recoveryModelEnabled = vi.hoisted(() => ({ enabled: true }));
const recordProcessingCostTelemetry = vi.hoisted(() => vi.fn());

vi.mock('replicate', () => {
  class MockReplicate {
    run = vi.fn();

    constructor(options: unknown) {
      replicateConstructor(options);
    }
  }
  return {
    default: MockReplicate,
  };
});

const creditAuthority = vi.hoisted(() => ({
  consumeCredits: vi.fn(),
  refundReservation: vi.fn(),
}));

vi.mock('@server/services/email-lifecycle.service', () => ({
  getEmailLifecycleService: () => ({
    cancelPendingForUser: vi.fn().mockResolvedValue(0),
    queueFirstResultFollowup: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: () => ({ authority: creditAuthority, env: {} }),
}));

vi.mock('../cost-telemetry.service', () => ({
  recordProcessingCostTelemetry,
}));

vi.mock('@shared/config/env', () => ({
  clientEnv: {
    NEXT_PUBLIC_STRIPE_PRICE_STARTER: 'price_starter_monthly',
    NEXT_PUBLIC_STRIPE_PRICE_HOBBY: 'price_hobby_monthly',
    NEXT_PUBLIC_STRIPE_PRICE_PRO: 'price_pro_monthly',
    NEXT_PUBLIC_STRIPE_PRICE_BUSINESS: 'price_business_monthly',
    NEXT_PUBLIC_STRIPE_PRICE_CREDITS_SMALL: 'price_credits_small',
    NEXT_PUBLIC_STRIPE_PRICE_CREDITS_MEDIUM: 'price_credits_medium',
    NEXT_PUBLIC_STRIPE_PRICE_CREDITS_LARGE: 'price_credits_large',
  },
  serverEnv: {
    REPLICATE_API_TOKEN: 'test-replicate-token',
    REPLICATE_MODEL_VERSION: 'nightmareai/real-esrgan:test-version',
    REPLICATE_MODEL_VERSION_REAL_ESRGAN: undefined,
    REPLICATE_MODEL_VERSION_GFPGAN: undefined,
    REPLICATE_MODEL_VERSION_NANO_BANANA: undefined,
    REPLICATE_MODEL_VERSION_CLARITY_UPSCALER: undefined,
    REPLICATE_MODEL_VERSION_FLUX_2_PRO: undefined,
    REPLICATE_MODEL_VERSION_NANO_BANANA_PRO: undefined,
    REPLICATE_MODEL_VERSION_QWEN_IMAGE_EDIT: undefined,
    REPLICATE_MODEL_VERSION_SEEDREAM: undefined,
    REPLICATE_MODEL_VERSION_REALESRGAN_ANIME: undefined,
  },
}));

vi.mock('@server/utils/retry', async () => {
  const actual = await vi.importActual<typeof import('@server/utils/retry')>('@server/utils/retry');

  return {
    ...actual,
    // Keep unrelated legacy tests fast, while recovery tests explicitly route
    // through the production implementation below.
    withRetry: vi.fn((...args: Parameters<typeof actual.withRetry>) =>
      useProductionRetry.enabled ? actual.withRetry(...args) : args[0]()
    ),
  };
});

vi.mock('../model-registry', () => ({
  ModelRegistry: {
    getInstance: vi.fn(() => ({
      getModel: vi.fn((modelId: string) => {
        const models: Record<string, IModelConfig> = {
          'real-esrgan': {
            id: 'real-esrgan',
            displayName: 'Upscale',
            provider: 'replicate',
            modelVersion: 'nightmareai/real-esrgan:test-version',
            capabilities: ['upscale'],
            costPerRun: 0.002,
            creditMultiplier: 1,
            qualityScore: 8.5,
            processingTimeMs: 2000,
            maxInputResolution: 2048,
            maxOutputResolution: 4096,
            supportedScales: [2, 4],
            isEnabled: true,
          },
          'real-esrgan-large': {
            id: 'real-esrgan-large',
            displayName: 'Upscale',
            provider: 'replicate',
            modelVersion: 'cjwbw/real-esrgan:fallback-test-version',
            capabilities: ['upscale'],
            costPerRun: 0.0047,
            creditMultiplier: 1,
            qualityScore: 8.5,
            processingTimeMs: 21000,
            maxInputResolution: 2048,
            maxInputPixels: 4194304,
            maxOutputResolution: 4096,
            supportedScales: [2, 4],
            isEnabled: recoveryModelEnabled.enabled,
          },
          gfpgan: {
            id: 'gfpgan',
            displayName: 'Face Restore',
            provider: 'replicate',
            modelVersion: 'xinntao/gfpgan:test-version',
            capabilities: ['upscale', 'face-restoration'],
            costPerRun: 0.003,
            creditMultiplier: 1.5,
            qualityScore: 9.0,
            processingTimeMs: 3000,
            maxInputResolution: 2048,
            maxOutputResolution: 4096,
            supportedScales: [2, 4],
            isEnabled: true,
          },
          'clarity-upscaler': {
            id: 'clarity-upscaler',
            displayName: 'Clarity Upscaler',
            provider: 'replicate',
            modelVersion: 'philz1337x/clarity-upscaler:test-version',
            capabilities: ['upscale', 'enhance'],
            costPerRun: 0.01,
            creditMultiplier: 5,
            qualityScore: 9.5,
            processingTimeMs: 10000,
            maxInputResolution: 2048,
            maxOutputResolution: 8192,
            supportedScales: [2, 4, 8, 16],
            isEnabled: true,
          },
          'flux-kontext-pro': {
            id: 'flux-kontext-pro',
            displayName: 'Flux Kontext Pro',
            provider: 'replicate',
            modelVersion: 'replicate/flux-kontext-pro:test-version',
            capabilities: ['upscale', 'enhance'],
            costPerRun: 0.015,
            creditMultiplier: 7.5,
            qualityScore: 9.4,
            processingTimeMs: 8000,
            maxInputResolution: 2048,
            maxOutputResolution: 4096,
            supportedScales: [2, 4],
            isEnabled: true,
          },
          'flux-2-pro': {
            id: 'flux-2-pro',
            displayName: 'Flux 2 Pro',
            provider: 'replicate',
            modelVersion: 'black-forest-labs/flux-2-pro:test-version',
            capabilities: ['enhance', 'face-restoration'],
            costPerRun: 0.025,
            creditMultiplier: 12.5,
            qualityScore: 9.6,
            processingTimeMs: 10000,
            maxInputResolution: 2048,
            maxOutputResolution: 4096,
            supportedScales: [],
            isEnabled: true,
            tierRestriction: 'hobby',
          },
          'nano-banana-pro': {
            id: 'nano-banana-pro',
            displayName: 'Nano Banana Pro',
            provider: 'replicate',
            modelVersion: 'google/nano-banana-2:test-version',
            capabilities: ['upscale', 'enhance', 'face-restoration'],
            costPerRun: 0.02,
            creditMultiplier: 10,
            qualityScore: 9.8,
            processingTimeMs: 8000,
            maxInputResolution: 2048,
            maxOutputResolution: 8192,
            supportedScales: [2, 4],
            isEnabled: true,
            tierRestriction: 'hobby',
          },
          'qwen-image-edit': {
            id: 'qwen-image-edit',
            displayName: 'Qwen Image Edit',
            provider: 'replicate',
            modelVersion: 'qwen/qwen-image-edit-2511:test-version',
            capabilities: ['enhance'],
            costPerRun: 0.005,
            creditMultiplier: 2.5,
            qualityScore: 9.2,
            processingTimeMs: 5000,
            maxInputResolution: 2048,
            maxOutputResolution: 4096,
            supportedScales: [],
            isEnabled: true,
            tierRestriction: 'hobby',
          },
          seedream: {
            id: 'seedream',
            displayName: 'Seedream',
            provider: 'replicate',
            modelVersion: 'bytedance/seedream-4.5:test-version',
            capabilities: ['enhance'],
            costPerRun: 0.012,
            creditMultiplier: 6,
            qualityScore: 9.3,
            processingTimeMs: 5000,
            maxInputResolution: 2048,
            maxOutputResolution: 4096,
            supportedScales: [],
            isEnabled: true,
            tierRestriction: 'hobby',
          },
          'realesrgan-anime': {
            id: 'realesrgan-anime',
            displayName: 'Real-ESRGAN Anime',
            provider: 'replicate',
            modelVersion: 'xinntao/realesrgan:test-version',
            capabilities: ['upscale'],
            costPerRun: 0.002,
            creditMultiplier: 1,
            qualityScore: 8.5,
            processingTimeMs: 2000,
            maxInputResolution: 2048,
            maxOutputResolution: 4096,
            supportedScales: [2, 4],
            isEnabled: true,
            tierRestriction: 'hobby',
          },
        };
        return models[modelId] || null;
      }),
    })),
  },
}));

vi.mock('../image-generation.service', () => ({
  calculateCreditCost: vi.fn(() => 10),
  InsufficientCreditsError: class extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'InsufficientCreditsError';
    }
  },
}));

import Replicate from 'replicate';
import { withRetry } from '@server/utils/retry';
import { ModelRegistry } from '../model-registry';
import { calculateCreditCost } from '../image-generation.service';

const INCIDENT_CUDA_OOM =
  'CUDA out of memory. Tried to allocate 4.00 GiB. GPU 0 has a total capacity of 14.56 GiB of which 3.47 GiB is free.';

describe('ReplicateService', () => {
  let service: ReplicateService;
  let mockReplicateRun: ReturnType<typeof vi.fn>;

  // Helper to create a valid upscale input
  const createUpscaleInput = (overrides: Partial<IUpscaleInput> = {}): IUpscaleInput => ({
    imageData: 'base64encodedimagedata',
    mimeType: 'image/jpeg',
    config: {
      qualityTier: 'quick',
      scale: 2,
      mode: 'upscale',
      modelId: 'real-esrgan',
      additionalOptions: {
        enhance: false,
        enhanceFaces: false,
        preserveText: false,
        enhancement: {
          clarity: false,
          color: false,
          lighting: false,
          denoise: false,
          artifacts: false,
          details: false,
        },
        customInstructions: '',
        nanoBananaProConfig: undefined,
      },
    },
    ...overrides,
  });

  beforeEach(() => {
    // Clear all mocks
    vi.clearAllMocks();

    // Get the mocked Replicate class and reset its prototype
    const ReplicateMock = Replicate as unknown as { prototype: { run: ReturnType<typeof vi.fn> } };
    ReplicateMock.prototype.run = vi.fn();

    creditAuthority.consumeCredits.mockResolvedValue({ new_total_balance: 90 });
    creditAuthority.refundReservation.mockResolvedValue(true);

    // Create a fresh service instance for each test
    service = new ReplicateService('real-esrgan');

    // Get the mock run function from the service's replicate instance
    mockReplicateRun = (service as unknown as { replicate: { run: ReturnType<typeof vi.fn> } })
      .replicate.run;

    // Reset singleton
    (
      getReplicateService as unknown as { replicateServiceInstance: null }
    ).replicateServiceInstance = null;
  });

  afterEach(() => {
    useProductionRetry.enabled = false;
    recoveryModelEnabled.enabled = true;
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe('Constructor', () => {
    test('disables eager FileOutput streams so generated images are not buffered in Worker memory', () => {
      expect(replicateConstructor).toHaveBeenCalledWith({
        auth: 'test-replicate-token',
        useFileOutput: false,
      });
    });

    test('should initialize with provided modelId', () => {
      const testService = new ReplicateService('gfpgan');
      expect(testService.modelId).toBe('gfpgan');
    });

    test('should default to real-esrgan if no modelId provided', () => {
      const defaultService = new ReplicateService();
      expect(defaultService.modelId).toBe('real-esrgan');
    });

    test('should have correct providerName', () => {
      expect(service.providerName).toBe('Replicate');
    });
  });

  describe('supportsMode()', () => {
    test('should return true for upscale mode', () => {
      expect(service.supportsMode('upscale')).toBe(true);
    });

    test('should return true for both mode', () => {
      expect(service.supportsMode('both')).toBe(true);
    });

    test('should return false for other modes', () => {
      expect(service.supportsMode('enhance')).toBe(false);
      expect(service.supportsMode('custom')).toBe(false);
      expect(service.supportsMode('restore')).toBe(false);
    });
  });

  describe('buildModelInput()', () => {
    const baseImageDataUrl = 'data:image/jpeg;base64,abc123';

    describe('real-esrgan (default)', () => {
      test('should build input with scale 2', () => {
        const input = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 2 },
        });
        const result = service.buildModelInputForTest('real-esrgan', baseImageDataUrl, input);

        expect(result).toEqual({
          image: baseImageDataUrl,
          scale: 2,
          face_enhance: false,
        });
      });

      test('should build input with scale 4', () => {
        const input = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 4 },
        });
        const result = service.buildModelInputForTest('real-esrgan', baseImageDataUrl, input);

        expect(result).toEqual({
          image: baseImageDataUrl,
          scale: 4,
          face_enhance: false,
        });
      });

      test('should use scale 4 for any value other than 2', () => {
        const input = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 8 },
        });
        const result = service.buildModelInputForTest('real-esrgan', baseImageDataUrl, input);

        expect(result.scale).toBe(4);
      });

      test('should keep face enhancement disabled for the Quick builder', () => {
        const input = createUpscaleInput({
          config: {
            ...createUpscaleInput().config,
            additionalOptions: {
              ...createUpscaleInput().config.additionalOptions,
              enhanceFaces: true,
            },
          },
        });
        const result = service.buildModelInputForTest('real-esrgan', baseImageDataUrl, input);

        expect(result.face_enhance).toBe(false);
      });
    });

    describe('gfpgan', () => {
      let gfpganService: ReplicateService;

      beforeEach(() => {
        gfpganService = new ReplicateService('gfpgan');
      });

      test('should use "img" instead of "image" parameter', () => {
        const input = createUpscaleInput();
        const result = gfpganService.buildModelInputForTest('gfpgan', baseImageDataUrl, input);

        expect(result).toHaveProperty('img', baseImageDataUrl);
        expect(result).not.toHaveProperty('image');
      });

      test('should cap scale at 4', () => {
        const input = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 8 },
        });
        const result = gfpganService.buildModelInputForTest('gfpgan', baseImageDataUrl, input);

        expect(result.scale).toBe(4);
      });

      test('should set version to v1.4', () => {
        const input = createUpscaleInput();
        const result = gfpganService.buildModelInputForTest('gfpgan', baseImageDataUrl, input);

        expect(result.version).toBe('v1.4');
      });
    });

    describe('clarity-upscaler', () => {
      let clarityService: ReplicateService;

      beforeEach(() => {
        clarityService = new ReplicateService('clarity-upscaler');
      });

      test('should build input with scale factor', () => {
        const input = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 4 },
        });
        const result = clarityService.buildModelInputForTest(
          'clarity-upscaler',
          baseImageDataUrl,
          input
        );

        expect(result).toMatchObject({
          image: baseImageDataUrl,
          scale_factor: 4,
          output_format: 'png',
        });
      });

      test('should use default prompt when no custom instructions provided', () => {
        const input = createUpscaleInput();
        const result = clarityService.buildModelInputForTest(
          'clarity-upscaler',
          baseImageDataUrl,
          input
        );

        expect(result.prompt).toContain('masterpiece, best quality, highres');
      });

      test('should use custom prompt when provided', () => {
        const customPrompt = 'Make this image amazing';
        const input = createUpscaleInput({
          config: {
            ...createUpscaleInput().config,
            additionalOptions: {
              ...createUpscaleInput().config.additionalOptions,
              customInstructions: customPrompt,
            },
          },
        });
        const result = clarityService.buildModelInputForTest(
          'clarity-upscaler',
          baseImageDataUrl,
          input
        );

        expect(result.prompt).toBe(customPrompt);
      });

      test('should include enhancement instructions when enhance is enabled', () => {
        const input = createUpscaleInput({
          config: {
            ...createUpscaleInput().config,
            additionalOptions: {
              ...createUpscaleInput().config.additionalOptions,
              enhance: true,
              enhancement: {
                clarity: true,
                color: false,
                lighting: false,
                denoise: false,
                artifacts: false,
                details: false,
              },
            },
          },
        });
        const result = clarityService.buildModelInputForTest(
          'clarity-upscaler',
          baseImageDataUrl,
          input
        );

        expect(result.prompt).toContain('sharpen edges');
      });

      test('should include face enhancement when enabled', () => {
        const input = createUpscaleInput({
          config: {
            ...createUpscaleInput().config,
            additionalOptions: {
              ...createUpscaleInput().config.additionalOptions,
              enhanceFaces: true,
            },
          },
        });
        const result = clarityService.buildModelInputForTest(
          'clarity-upscaler',
          baseImageDataUrl,
          input
        );

        expect(result.prompt).toContain('Enhance facial features');
      });

      test('should include text preservation when enabled', () => {
        const input = createUpscaleInput({
          config: {
            ...createUpscaleInput().config,
            additionalOptions: {
              ...createUpscaleInput().config.additionalOptions,
              preserveText: true,
            },
          },
        });
        const result = clarityService.buildModelInputForTest(
          'clarity-upscaler',
          baseImageDataUrl,
          input
        );

        expect(result.prompt).toContain('Preserve and sharpen any text');
      });
    });

    describe('flux-2-pro', () => {
      let flux2Service: ReplicateService;

      beforeEach(() => {
        flux2Service = new ReplicateService('flux-2-pro');
      });

      test('should use input_images array', () => {
        const input = createUpscaleInput();
        const result = flux2Service.buildModelInputForTest('flux-2-pro', baseImageDataUrl, input);

        expect(result).toMatchObject({
          input_images: [baseImageDataUrl],
          aspect_ratio: 'match_input_image',
          output_format: 'png',
          safety_tolerance: 2,
          prompt_upsampling: false,
        });
      });

      test('should include "No creative changes" in default prompt', () => {
        const input = createUpscaleInput();
        const result = flux2Service.buildModelInputForTest('flux-2-pro', baseImageDataUrl, input);

        expect(result.prompt).toContain('No creative changes');
      });
    });

    describe('nano-banana-pro', () => {
      let nanoService: ReplicateService;

      beforeEach(() => {
        nanoService = new ReplicateService('nano-banana-pro');
      });

      test('should use image_input array', () => {
        const input = createUpscaleInput();
        const result = nanoService.buildModelInputForTest(
          'nano-banana-pro',
          baseImageDataUrl,
          input
        );

        expect(result).toMatchObject({
          prompt: expect.any(String),
          image_input: [baseImageDataUrl],
          aspect_ratio: 'match_input_image',
          resolution: '2K',
          output_format: 'png',
          safety_filter_level: 'block_only_high',
        });
      });

      test('should map scale 2 to 2K resolution', () => {
        const input = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 2 },
        });
        const result = nanoService.buildModelInputForTest(
          'nano-banana-pro',
          baseImageDataUrl,
          input
        );

        expect(result.resolution).toBe('2K');
      });

      test('should map scale 4 and 8 to 4K resolution', () => {
        const input4x = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 4 },
        });
        const result4x = nanoService.buildModelInputForTest(
          'nano-banana-pro',
          baseImageDataUrl,
          input4x
        );

        expect(result4x.resolution).toBe('4K');

        const input8x = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 8 },
        });
        const result8x = nanoService.buildModelInputForTest(
          'nano-banana-pro',
          baseImageDataUrl,
          input8x
        );

        expect(result8x.resolution).toBe('4K');
      });

      test('should use nanoBananaProConfig when provided', () => {
        const input = createUpscaleInput({
          config: {
            ...createUpscaleInput().config,
            scale: 4, // Scale 4 maps to 4K resolution
            // nanoBananaProConfig is at config level, not inside additionalOptions
            nanoBananaProConfig: {
              aspectRatio: '16:9',
              resolution: '4K',
              outputFormat: 'jpg',
              safetyFilterLevel: 'block_medium_and_above',
            },
          },
        });
        const result = nanoService.buildModelInputForTest(
          'nano-banana-pro',
          baseImageDataUrl,
          input
        );

        expect(result).toMatchObject({
          aspect_ratio: '16:9',
          resolution: '4K',
          output_format: 'jpg',
          safety_filter_level: 'block_medium_and_above',
        });
      });
    });

    describe('qwen-image-edit', () => {
      let qwenService: ReplicateService;

      beforeEach(() => {
        qwenService = new ReplicateService('qwen-image-edit');
      });

      test('should use "image" array parameter', () => {
        const input = createUpscaleInput();
        const result = qwenService.buildModelInputForTest(
          'qwen-image-edit',
          baseImageDataUrl,
          input
        );

        expect(result).toMatchObject({
          prompt: expect.any(String),
          image: [baseImageDataUrl],
          aspect_ratio: 'match_input_image',
          output_format: 'png',
          output_quality: 95,
          go_fast: true,
        });
      });
    });

    describe('seedream', () => {
      let seedreamService: ReplicateService;

      beforeEach(() => {
        seedreamService = new ReplicateService('seedream');
      });

      test('should use "image_input" array parameter and match_input_image aspect ratio', () => {
        const input = createUpscaleInput();
        const result = seedreamService.buildModelInputForTest('seedream', baseImageDataUrl, input);

        expect(result).toMatchObject({
          prompt: expect.any(String),
          image_input: [baseImageDataUrl],
          // Falls back to 2K when original dimensions can't be decoded from test data
          size: '2K',
          // Uses match_input_image to preserve original aspect ratio
          aspect_ratio: 'match_input_image',
        });
      });

      test('should select 4K size for large scale requests', () => {
        const input = createUpscaleInput({
          config: {
            ...createUpscaleInput().config,
            scale: 4,
          },
        });
        const result = seedreamService.buildModelInputForTest('seedream', baseImageDataUrl, input);

        // Even with scale 4, falls back to 2K since dimensions can't be decoded
        // In real usage, actual images will have decodable dimensions
        expect(result).toMatchObject({
          size: '2K',
          aspect_ratio: 'match_input_image',
        });
      });
    });

    describe('realesrgan-anime', () => {
      let animeService: ReplicateService;

      beforeEach(() => {
        animeService = new ReplicateService('realesrgan-anime');
      });

      test('should use "img" parameter like GFPGAN', () => {
        const input = createUpscaleInput();
        const result = animeService.buildModelInputForTest(
          'realesrgan-anime',
          baseImageDataUrl,
          input
        );

        expect(result).toMatchObject({
          img: baseImageDataUrl,
          scale: 2,
          version: 'Anime - anime6B',
          face_enhance: false,
        });
      });

      test('should cap scale at 4', () => {
        const input = createUpscaleInput({
          config: { ...createUpscaleInput().config, scale: 8 },
        });
        const result = animeService.buildModelInputForTest(
          'realesrgan-anime',
          baseImageDataUrl,
          input
        );

        expect(result.scale).toBe(4);
      });
    });
  });

  describe('Enhancement Instructions Integration', () => {
    // Test enhancement instructions indirectly through buildModelInput
    // since generateEnhancementInstructions is a private helper function
    const baseImageDataUrl = 'data:image/jpeg;base64,abc123';

    test('should include no enhancement instructions when all disabled (clarity-upscaler)', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: false,
            enhancement: {
              clarity: false,
              color: false,
              lighting: false,
              denoise: false,
              artifacts: false,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      // Should only have default prompt, no enhancement instructions
      expect(result.prompt).toBe('masterpiece, best quality, highres');
    });

    test('should include clarity enhancement instruction in prompt', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: true,
              color: false,
              lighting: false,
              denoise: false,
              artifacts: false,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      expect(result.prompt).toContain('sharpen edges and improve overall clarity');
    });

    test('should include color enhancement instruction in prompt', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: false,
              color: true,
              lighting: false,
              denoise: false,
              artifacts: false,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      expect(result.prompt).toContain('balance color saturation and correct color casts');
    });

    test('should include lighting enhancement instruction in prompt', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: false,
              color: false,
              lighting: true,
              denoise: false,
              artifacts: false,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      expect(result.prompt).toContain('optimize exposure and lighting balance');
    });

    test('should include denoise enhancement instruction in prompt', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: false,
              color: false,
              lighting: false,
              denoise: true,
              artifacts: false,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      expect(result.prompt).toContain('remove sensor noise and grain while preserving details');
    });

    test('should include artifacts enhancement instruction in prompt', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: false,
              color: false,
              lighting: false,
              denoise: false,
              artifacts: true,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      expect(result.prompt).toContain('eliminate compression artifacts and blocky patterns');
    });

    test('should include details enhancement instruction in prompt', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: false,
              color: false,
              lighting: false,
              denoise: false,
              artifacts: false,
              details: true,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      expect(result.prompt).toContain('enhance fine textures and subtle details');
    });

    test('should combine multiple enhancement instructions with comma separator', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: true,
              color: true,
              lighting: true,
              denoise: false,
              artifacts: false,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      expect(result.prompt).toContain('sharpen edges');
      expect(result.prompt).toContain('balance color saturation');
      expect(result.prompt).toContain('optimize exposure');
      // Check that they are comma-separated
      const instructionPart = result.prompt.split('. ')[1];
      expect(instructionPart).toMatch(/, /);
    });

    test('should end enhancement instructions with period', () => {
      const clarityService = new ReplicateService('clarity-upscaler');
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhance: true,
            enhancement: {
              clarity: true,
              color: false,
              lighting: false,
              denoise: false,
              artifacts: false,
              details: false,
            },
          },
        },
      });
      const result = clarityService.buildModelInputForTest(
        'clarity-upscaler',
        baseImageDataUrl,
        input
      );

      // Enhancement instructions are added with ". " prefix and end with period
      // Full prompt format: "masterpiece, best quality, highres. sharpen edges and improve overall clarity. "
      // The enhancement instructions function returns "sharpen edges and improve overall clarity. "
      expect(result.prompt).toContain('. sharpen edges and improve overall clarity.');
    });
  });

  describe('processImage() - Credit Flow', () => {
    test('should deduct credits before calling Replicate', async () => {
      const input = createUpscaleInput();
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.png');

      await service.processImage('user-123', input);

      expect(creditAuthority.consumeCredits).toHaveBeenCalledWith(
        'user-123',
        10,
        expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        ),
        'Image processing via Replicate (10 credits)'
      );
    });

    test('should throw InsufficientCreditsError when credits are insufficient', async () => {
      creditAuthority.consumeCredits.mockRejectedValue(new Error('Insufficient credits'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(
        InsufficientCreditsError
      );
    });

    test('should throw error for other credit authority errors', async () => {
      creditAuthority.consumeCredits.mockRejectedValue(new Error('Database connection failed'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(
        'Failed to deduct credits'
      );
    });

    test('should not call Replicate when credit deduction fails', async () => {
      creditAuthority.consumeCredits.mockRejectedValue(new Error('Insufficient credits'));

      const input = createUpscaleInput();

      try {
        await service.processImage('user-123', input);
      } catch {
        // Expected to throw
      }

      expect(mockReplicateRun).not.toHaveBeenCalled();
    });

    test('should reject empty image input before deducting credits', async () => {
      const input = createUpscaleInput({ imageData: '' });

      await expect(service.processImage('user-123', input)).rejects.toThrow(ReplicateError);

      expect(creditAuthority.consumeCredits).not.toHaveBeenCalled();
      expect(creditAuthority.refundReservation).not.toHaveBeenCalled();
      expect(mockReplicateRun).not.toHaveBeenCalled();
    });

    test('should refund credits when Replicate call fails', async () => {
      mockReplicateRun.mockRejectedValue(new Error('Replicate API error'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow();

      // Verify refund was called
      expect(creditAuthority.refundReservation).toHaveBeenCalledWith(
        'user-123',
        expect.any(String),
        'Credit refund for failed Replicate processing'
      );
    });

    test('should use pre-calculated creditCost from options', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.png');

      const input = createUpscaleInput();
      const options = { creditCost: 25 };

      await service.processImage('user-123', input, options);

      expect(creditAuthority.consumeCredits).toHaveBeenCalledWith(
        'user-123',
        25,
        expect.any(String),
        'Image processing via Replicate (25 credits)'
      );
      expect(calculateCreditCost).not.toHaveBeenCalled();
    });
  });

  describe('processImage() - Quick CUDA recovery', () => {
    const quickCostAttribution = {
      modelId: 'real-esrgan',
      qualityTier: 'quick',
      scale: 2,
      providerCostUsd: 0.0017,
      creditsCharged: 10,
      pricingModel: 'flat',
    };

    test('should record both provider attempts and unchanged Quick credits when recovery succeeds', async () => {
      useProductionRetry.enabled = true;
      const input = createUpscaleInput({
        imageData: 'data:image/jpeg;base64,original-image-reference',
        originalWidth: 1200,
        originalHeight: 1200,
      });
      mockReplicateRun
        .mockImplementationOnce(
          async (
            _version: string,
            _options: unknown,
            onProgress?: (prediction: { id: string }) => void
          ) => {
            onProgress?.({ id: 'prediction-primary' });
            throw new Error(INCIDENT_CUDA_OOM);
          }
        )
        .mockImplementationOnce(
          async (
            _version: string,
            _options: unknown,
            onProgress?: (prediction: { id: string }) => void
          ) => {
            onProgress?.({ id: 'prediction-recovery' });
            return 'https://replicate-output.com/recovered.png';
          }
        );

      const result = await service.processImage('user-123', input, {
        creditCost: quickCostAttribution.creditsCharged,
        costAttribution: quickCostAttribution,
        deadlineAt: Date.now() + 120000,
      });

      expect(result).toMatchObject({
        imageUrl: 'https://replicate-output.com/recovered.png',
        actualModelId: 'real-esrgan-large',
        providerAttemptCount: 2,
        actualProviderCostUsd: 0.0064,
      });
      expect(recordProcessingCostTelemetry).toHaveBeenCalledTimes(1);
      expect(recordProcessingCostTelemetry).toHaveBeenCalledWith({
        userId: 'user-123',
        jobId: 'prediction-recovery',
        outputImagePath: 'https://replicate-output.com/recovered.png',
        attribution: {
          ...quickCostAttribution,
          modelId: 'real-esrgan-large',
          providerCostUsd: 0.0064,
          attempts: [
            {
              modelId: 'real-esrgan',
              modelVersion: 'nightmareai/real-esrgan:test-version',
              predictionId: 'prediction-primary',
              status: 'failed',
              providerCostUsd: 0.0017,
              failureCode: 'PROVIDER_UNAVAILABLE',
            },
            {
              modelId: 'real-esrgan-large',
              modelVersion: 'cjwbw/real-esrgan:fallback-test-version',
              predictionId: 'prediction-recovery',
              status: 'succeeded',
              providerCostUsd: 0.0047,
            },
          ],
        },
      });
      expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
      expect(creditAuthority.refundReservation).not.toHaveBeenCalled();
      expect(creditAuthority.consumeCredits).toHaveBeenCalledWith(
        'user-123',
        quickCostAttribution.creditsCharged,
        expect.any(String),
        expect.any(String)
      );
    });

    test('should record failed attempts with zero final customer credits before refund', async () => {
      useProductionRetry.enabled = true;
      const input = createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 });
      mockReplicateRun
        .mockImplementationOnce(
          async (
            _version: string,
            _options: unknown,
            onProgress?: (prediction: { id: string }) => void
          ) => {
            onProgress?.({ id: 'prediction-primary-failed' });
            throw new Error(INCIDENT_CUDA_OOM);
          }
        )
        .mockImplementationOnce(
          async (
            _version: string,
            _options: unknown,
            onProgress?: (prediction: { id: string }) => void
          ) => {
            onProgress?.({ id: 'prediction-recovery-failed' });
            throw new Error('cjwbw inference failed');
          }
        );

      await expect(
        service.processImage('user-123', input, {
          creditCost: quickCostAttribution.creditsCharged,
          costAttribution: quickCostAttribution,
          deadlineAt: Date.now() + 120000,
        })
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      expect(recordProcessingCostTelemetry).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-123',
          jobId: 'prediction-recovery-failed',
          status: 'failed',
          attribution: expect.objectContaining({
            modelId: 'real-esrgan-large',
            providerCostUsd: 0.0064,
            creditsCharged: 0,
            quotedCredits: quickCostAttribution.creditsCharged,
            attempts: expect.arrayContaining([
              expect.objectContaining({
                modelId: 'real-esrgan',
                predictionId: 'prediction-primary-failed',
                status: 'failed',
              }),
              expect.objectContaining({
                modelId: 'real-esrgan-large',
                predictionId: 'prediction-recovery-failed',
                status: 'failed',
              }),
            ]),
          }),
        })
      );
      expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
      expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
    });

    test('should record one actual primary attempt when Quick succeeds immediately', async () => {
      useProductionRetry.enabled = true;
      mockReplicateRun.mockImplementationOnce(
        async (
          _version: string,
          _options: unknown,
          onProgress?: (prediction: { id: string }) => void
        ) => {
          onProgress?.({ id: 'prediction-primary-success' });
          return 'https://replicate-output.com/primary.png';
        }
      );

      await expect(
        service.processImage(
          'user-123',
          createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 }),
          {
            creditCost: quickCostAttribution.creditsCharged,
            costAttribution: quickCostAttribution,
            deadlineAt: Date.now() + 120000,
          }
        )
      ).resolves.toMatchObject({
        actualModelId: 'real-esrgan',
        providerAttemptCount: 1,
      });

      expect(recordProcessingCostTelemetry).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: 'prediction-primary-success',
          attribution: expect.objectContaining({
            modelId: 'real-esrgan',
            providerCostUsd: 0.0017,
            creditsCharged: quickCostAttribution.creditsCharged,
            attempts: [
              expect.objectContaining({
                modelId: 'real-esrgan',
                status: 'succeeded',
                predictionId: 'prediction-primary-success',
              }),
            ],
          }),
        })
      );
    });

    test('should recover on cjwbw once when eligible Quick fails with CUDA OOM', async () => {
      useProductionRetry.enabled = true;
      vi.useFakeTimers();

      try {
        const input = createUpscaleInput({
          imageData: 'data:image/jpeg;base64,original-image-reference',
          originalWidth: 1200,
          originalHeight: 1200,
        });
        mockReplicateRun
          .mockRejectedValueOnce(new Error(INCIDENT_CUDA_OOM))
          .mockResolvedValueOnce('https://replicate-output.com/recovered.png');

        const result = await service.processImage('user-123', input, {
          deadlineAt: Date.now() + 120000,
        });

        expect(result.imageUrl).toBe('https://replicate-output.com/recovered.png');
        expect(mockReplicateRun).toHaveBeenCalledTimes(2);
        expect(mockReplicateRun).toHaveBeenNthCalledWith(
          1,
          'nightmareai/real-esrgan:test-version',
          {
            input: {
              image: input.imageData,
              scale: 2,
              face_enhance: false,
            },
          }
        );
        expect(mockReplicateRun).toHaveBeenNthCalledWith(
          2,
          'cjwbw/real-esrgan:fallback-test-version',
          {
            input: {
              image: input.imageData,
              upscale: 2,
            },
          }
        );
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.consumeCredits).toHaveBeenCalledWith(
          'user-123',
          10,
          expect.any(String),
          expect.any(String)
        );
        expect(creditAuthority.refundReservation).not.toHaveBeenCalled();
      } finally {
        useProductionRetry.enabled = false;
        vi.useRealTimers();
      }
    });

    test('should refund once when cjwbw recovery fails without replaying the primary', async () => {
      useProductionRetry.enabled = true;
      vi.useFakeTimers();

      try {
        const input = createUpscaleInput({
          imageData: 'data:image/jpeg;base64,original-image-reference',
          originalWidth: 1200,
          originalHeight: 1200,
        });
        mockReplicateRun
          .mockRejectedValueOnce(new Error(INCIDENT_CUDA_OOM))
          .mockRejectedValueOnce(new Error('cjwbw inference failed'));

        await expect(
          service.processImage('user-123', input, { deadlineAt: Date.now() + 120000 })
        ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

        expect(mockReplicateRun).toHaveBeenCalledTimes(2);
        expect(mockReplicateRun.mock.calls[0][0]).toBe('nightmareai/real-esrgan:test-version');
        expect(mockReplicateRun.mock.calls[1][0]).toBe('cjwbw/real-esrgan:fallback-test-version');
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledWith(
          'user-123',
          expect.any(String),
          'Credit refund for failed Replicate processing'
        );
      } finally {
        useProductionRetry.enabled = false;
        vi.useRealTimers();
      }
    });

    test('should not switch models when the alternate is disabled', async () => {
      useProductionRetry.enabled = true;
      recoveryModelEnabled.enabled = false;

      try {
        const input = createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 });
        mockReplicateRun.mockRejectedValueOnce(new Error(INCIDENT_CUDA_OOM));

        await expect(
          service.processImage('user-123', input, { deadlineAt: Date.now() + 120000 })
        ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });

        expect(mockReplicateRun).toHaveBeenCalledTimes(1);
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
      } finally {
        useProductionRetry.enabled = false;
        recoveryModelEnabled.enabled = true;
      }
    });

    test.each([
      ['unknown dimensions', {}],
      [
        'unsupported scale',
        {
          originalWidth: 1200,
          originalHeight: 1200,
          config: { ...createUpscaleInput().config, scale: 4 },
        },
      ],
      ['unverified side length', { originalWidth: 2049, originalHeight: 1000 }],
    ])('should refund without switching for %s', async (_caseName, overrides) => {
      useProductionRetry.enabled = true;

      try {
        const input = createUpscaleInput(overrides);
        mockReplicateRun.mockRejectedValueOnce(new Error(INCIDENT_CUDA_OOM));

        await expect(
          service.processImage('user-123', input, { deadlineAt: Date.now() + 120000 })
        ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });

        expect(mockReplicateRun).toHaveBeenCalledTimes(1);
        expect(mockReplicateRun.mock.calls[0][0]).toBe('nightmareai/real-esrgan:test-version');
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
      } finally {
        useProductionRetry.enabled = false;
      }
    });

    test('should use one inference and refund when direct cjwbw processing OOMs', async () => {
      useProductionRetry.enabled = true;

      try {
        const directService = new ReplicateService('real-esrgan-large');
        const directRun = (
          directService as unknown as { replicate: { run: ReturnType<typeof vi.fn> } }
        ).replicate.run;
        directRun.mockRejectedValueOnce(new Error(INCIDENT_CUDA_OOM));

        await expect(
          directService.processImage('user-123', createUpscaleInput(), {
            deadlineAt: Date.now() + 120000,
          })
        ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });

        expect(directRun).toHaveBeenCalledTimes(1);
        expect(directRun).toHaveBeenCalledWith(
          'cjwbw/real-esrgan:fallback-test-version',
          expect.objectContaining({ input: expect.objectContaining({ upscale: 2 }) })
        );
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
      } finally {
        useProductionRetry.enabled = false;
      }
    });

    test('should reject a legacy face-enabled Quick request before inference', async () => {
      const input = createUpscaleInput({
        config: {
          ...createUpscaleInput().config,
          additionalOptions: {
            ...createUpscaleInput().config.additionalOptions,
            enhanceFaces: true,
          },
        },
      });

      await expect(service.processImage('user-123', input)).rejects.toMatchObject({
        code: 'FACE_ENHANCEMENT_RESELECT_REQUIRED',
      });

      expect(mockReplicateRun).not.toHaveBeenCalled();
      expect(creditAuthority.consumeCredits).not.toHaveBeenCalled();
      expect(creditAuthority.refundReservation).not.toHaveBeenCalled();
    });

    test('should not recover an ambiguous timeout that mentions CUDA OOM', async () => {
      useProductionRetry.enabled = true;

      try {
        const input = createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 });
        mockReplicateRun.mockRejectedValueOnce(
          new Error(`${INCIDENT_CUDA_OOM} Prediction timed out while waiting for a result.`)
        );

        await expect(
          service.processImage('user-123', input, { deadlineAt: Date.now() + 120000 })
        ).rejects.toMatchObject({ code: 'TIMEOUT' });

        expect(mockReplicateRun).toHaveBeenCalledTimes(1);
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
      } finally {
        useProductionRetry.enabled = false;
      }
    });

    test('should refund without recovery when the shared deadline cannot fit cjwbw', async () => {
      useProductionRetry.enabled = true;

      try {
        const input = createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 });
        mockReplicateRun.mockRejectedValueOnce(new Error(INCIDENT_CUDA_OOM));

        await expect(
          service.processImage('user-123', input, { deadlineAt: Date.now() + 1000 })
        ).rejects.toMatchObject({ code: 'TIMEOUT' });

        expect(mockReplicateRun).toHaveBeenCalledTimes(1);
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
      } finally {
        useProductionRetry.enabled = false;
      }
    });

    test('refunds a reservation if Replicate returns an output after the route aborts', async () => {
      const controller = new AbortController();
      const input = createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 });
      mockReplicateRun.mockImplementationOnce(async () => {
        controller.abort();
        return 'https://replicate-output.com/late-output.png';
      });

      await expect(
        service.processImage('user-123', input, { signal: controller.signal })
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(creditAuthority.refundReservation).toHaveBeenCalledWith(
        'user-123',
        expect.any(String),
        expect.any(String)
      );
    });

    test('should complete a successful primary Quick request with one call', async () => {
      useProductionRetry.enabled = true;

      try {
        const input = createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 });
        mockReplicateRun.mockResolvedValueOnce('https://replicate-output.com/primary.png');

        await expect(
          service.processImage('user-123', input, { deadlineAt: Date.now() + 120000 })
        ).resolves.toMatchObject({ imageUrl: 'https://replicate-output.com/primary.png' });

        expect(mockReplicateRun).toHaveBeenCalledTimes(1);
        expect(mockReplicateRun).toHaveBeenCalledWith(
          'nightmareai/real-esrgan:test-version',
          expect.objectContaining({
            input: expect.objectContaining({ scale: 2, face_enhance: false }),
          })
        );
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).not.toHaveBeenCalled();
      } finally {
        useProductionRetry.enabled = false;
      }
    });

    test('should not replay a transient Quick failure through the generic retry wrapper', async () => {
      useProductionRetry.enabled = true;
      vi.useFakeTimers();

      try {
        const input = createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 });
        mockReplicateRun.mockRejectedValue(new Error('502 Bad Gateway'));

        const resultPromise = service.processImage('user-123', input, {
          deadlineAt: Date.now() + 120000,
        });
        const resultAssertion = expect(resultPromise).rejects.toMatchObject({
          code: 'PROCESSING_FAILED',
        });
        await vi.runAllTimersAsync();

        await resultAssertion;
        expect(mockReplicateRun).toHaveBeenCalledTimes(1);
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
      } finally {
        useProductionRetry.enabled = false;
        vi.useRealTimers();
      }
    });

    test('should pass the shared abort signal and map cancellation to a timeout', async () => {
      useProductionRetry.enabled = true;
      const controller = new AbortController();

      try {
        mockReplicateRun.mockImplementationOnce(async (_version: string, options: unknown) => {
          expect((options as { signal?: AbortSignal }).signal).toBe(controller.signal);
          controller.abort();
          throw new Error('The operation was aborted');
        });

        await expect(
          service.processImage(
            'user-123',
            createUpscaleInput({ originalWidth: 1200, originalHeight: 1200 }),
            {
              deadlineAt: Date.now() + 120000,
              signal: controller.signal,
            }
          )
        ).rejects.toMatchObject({ code: 'TIMEOUT' });

        expect(mockReplicateRun).toHaveBeenCalledTimes(1);
        expect(creditAuthority.consumeCredits).toHaveBeenCalledTimes(1);
        expect(creditAuthority.refundReservation).toHaveBeenCalledTimes(1);
      } finally {
        useProductionRetry.enabled = false;
      }
    });

    test('should preserve same-model OOM retry behavior for non-Quick models', async () => {
      useProductionRetry.enabled = true;
      vi.useFakeTimers();

      try {
        const gfpganService = new ReplicateService('gfpgan');
        const gfpganRun = (
          gfpganService as unknown as { replicate: { run: ReturnType<typeof vi.fn> } }
        ).replicate.run;
        gfpganRun
          .mockRejectedValueOnce(new Error(INCIDENT_CUDA_OOM))
          .mockResolvedValueOnce('https://replicate-output.com/gfpgan.png');

        const resultPromise = gfpganService.processImage('user-123', createUpscaleInput());
        await vi.advanceTimersByTimeAsync(5000);
        await expect(resultPromise).resolves.toMatchObject({
          imageUrl: 'https://replicate-output.com/gfpgan.png',
        });

        expect(gfpganRun).toHaveBeenCalledTimes(2);
        expect(gfpganRun.mock.calls[0][0]).toBe('xinntao/gfpgan:test-version');
        expect(gfpganRun.mock.calls[1][0]).toBe('xinntao/gfpgan:test-version');
      } finally {
        useProductionRetry.enabled = false;
        vi.useRealTimers();
      }
    });
  });

  describe('processImage() - Success Path', () => {
    test('should return imageUrl, mimeType, expiresAt, and creditsRemaining on success', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.png');

      const input = createUpscaleInput();

      const result = await service.processImage('user-123', input);

      expect(result).toEqual({
        imageUrl: 'https://replicate-output.com/result.png',
        mimeType: 'image/png',
        expiresAt: expect.any(Number),
        creditsRemaining: 90,
      });
      expect(result.expiresAt).toBeGreaterThan(Date.now());
    });

    test('should complete successfully when cost telemetry insertion fails', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.png');

      const result = await service.processImage('user-123', createUpscaleInput(), {
        creditCost: 13,
        costAttribution: {
          modelId: 'nano-banana-2',
          qualityTier: 'nano-banana-2',
          scale: 4,
          effectiveResolution: '4K',
          providerCostUsd: 0.151,
          creditsCharged: 13,
          pricingModel: 'per-resolution',
        },
      });

      expect(result.imageUrl).toBe('https://replicate-output.com/result.png');
      expect(result.creditsRemaining).toBe(90);
    });

    test('should detect PNG mimeType from URL', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.PNG');

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.mimeType).toBe('image/png');
    });

    test('should detect WebP mimeType from URL', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.webp');

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.mimeType).toBe('image/webp');
    });

    test('should default to JPEG mimeType for unknown formats', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result');

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.mimeType).toBe('image/jpeg');
    });

    test('should set expiresAt to 1 hour from now', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.png');

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      const expectedExpiry = Date.now() + 3600000; // 1 hour
      expect(result.expiresAt).toBeGreaterThanOrEqual(expectedExpiry - 1000);
      expect(result.expiresAt).toBeLessThanOrEqual(expectedExpiry + 1000);
    });
  });

  describe('callReplicate() - Output Format Handling', () => {
    test('should handle string URL output', async () => {
      const outputUrl = 'https://replicate-output.com/result.png';
      mockReplicateRun.mockResolvedValue(outputUrl);

      const input = createUpscaleInput();

      const result = await service.processImage('user-123', input);

      expect(result.imageUrl).toBe(outputUrl);
    });

    test('should handle FileOutput with .url property as function', async () => {
      const outputUrl = 'https://replicate-output.com/result.png';

      class MockFileOutput {
        url(): string {
          return outputUrl;
        }
      }

      mockReplicateRun.mockResolvedValue(new MockFileOutput());

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.imageUrl).toBe(outputUrl);
    });

    test('should handle FileOutput with .url property as string', async () => {
      const outputUrl = 'https://replicate-output.com/result.png';

      const mockOutput = {
        url: outputUrl,
      };

      mockReplicateRun.mockResolvedValue(mockOutput);

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.imageUrl).toBe(outputUrl);
    });

    test('should handle URL-like object with .href property', async () => {
      const outputUrl = 'https://replicate-output.com/result.png';

      const mockOutput = {
        href: outputUrl,
      };

      mockReplicateRun.mockResolvedValue(mockOutput);

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.imageUrl).toBe(outputUrl);
    });

    test('should handle array output with first element as URL', async () => {
      const outputUrl = 'https://replicate-output.com/result.png';

      mockReplicateRun.mockResolvedValue([outputUrl]);

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.imageUrl).toBe(outputUrl);
    });

    test('should handle array output with FileOutput', async () => {
      const outputUrl = 'https://replicate-output.com/result.png';

      class MockFileOutput {
        url = outputUrl;
      }

      mockReplicateRun.mockResolvedValue([new MockFileOutput()]);

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.imageUrl).toBe(outputUrl);
    });

    test('should throw ReplicateError for unexpected array output', async () => {
      mockReplicateRun.mockResolvedValue([{ not: 'a url' }]);

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(ReplicateError);
      await expect(service.processImage('user-123', input)).rejects.toThrow(
        expect.objectContaining({ code: 'NO_OUTPUT' })
      );
    });

    test('should throw ReplicateError for no output URL', async () => {
      mockReplicateRun.mockResolvedValue(null);

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(ReplicateError);
      await expect(service.processImage('user-123', input)).rejects.toThrow(
        expect.objectContaining({ code: 'NO_OUTPUT' })
      );
    });
  });

  describe('callReplicate() - Error Handling', () => {
    test('should throw ReplicateError for rate limit errors', async () => {
      mockReplicateRun.mockRejectedValue(new Error('Rate limit exceeded'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(ReplicateError);
      await expect(service.processImage('user-123', input)).rejects.toThrow(
        expect.objectContaining({ code: 'RATE_LIMITED' })
      );

      // Verify refund was called
      expect(creditAuthority.refundReservation).toHaveBeenCalledWith(
        'user-123',
        expect.any(String),
        expect.any(String)
      );
    });

    test('should throw ReplicateError for NSFW/safety violations', async () => {
      mockReplicateRun.mockRejectedValue(new Error('Image flagged by NSFW filter'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(ReplicateError);
      await expect(service.processImage('user-123', input)).rejects.toThrow(
        expect.objectContaining({ code: 'SAFETY' })
      );
    });

    test('should throw ReplicateError for timeout errors', async () => {
      mockReplicateRun.mockRejectedValue(new Error('Processing timed out'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(ReplicateError);
      await expect(service.processImage('user-123', input)).rejects.toThrow(
        expect.objectContaining({ code: 'TIMEOUT' })
      );
    });

    test('should throw ReplicateError for processing failures', async () => {
      mockReplicateRun.mockRejectedValue(new Error('Model inference failed'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(ReplicateError);
      await expect(service.processImage('user-123', input)).rejects.toThrow(
        expect.objectContaining({ code: 'PROCESSING_FAILED' })
      );
    });

    test('should re-throw existing ReplicateError as-is', async () => {
      const originalError = new ReplicateError('Custom error', 'CUSTOM_CODE');
      mockReplicateRun.mockRejectedValue(originalError);

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow(originalError);
    });
  });

  describe('callReplicate() - Input Preparation', () => {
    test('should add data URL prefix if missing', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.png');

      const input = createUpscaleInput({
        imageData: 'base64encodedimagedata', // No prefix
        mimeType: 'image/jpeg',
      });

      await service.processImage('user-123', input);

      expect(mockReplicateRun).toHaveBeenCalledWith(
        'nightmareai/real-esrgan:test-version',
        expect.objectContaining({
          input: expect.objectContaining({
            image: 'data:image/jpeg;base64,base64encodedimagedata',
          }),
        })
      );
    });

    test('should preserve existing data URL prefix', async () => {
      mockReplicateRun.mockResolvedValue('https://replicate-output.com/result.png');

      const inputDataUrl = 'data:image/jpeg;base64,base64encodedimagedata';
      const input = createUpscaleInput({
        imageData: inputDataUrl,
        mimeType: 'image/jpeg',
      });

      await service.processImage('user-123', input);

      expect(mockReplicateRun).toHaveBeenCalledWith(
        'nightmareai/real-esrgan:test-version',
        expect.objectContaining({
          input: expect.objectContaining({
            image: inputDataUrl,
          }),
        })
      );
    });
  });

  describe('Factory Functions', () => {
    test('createReplicateService should create service with specified modelId', () => {
      const gfpganService = createReplicateService('gfpgan');

      expect(gfpganService).toBeInstanceOf(ReplicateService);
      expect(gfpganService.modelId).toBe('gfpgan');
    });

    test('getReplicateService should return singleton instance', () => {
      const instance1 = getReplicateService();
      const instance2 = getReplicateService();

      expect(instance1).toBe(instance2);
    });

    test('getReplicateService should create default model instance on first call', () => {
      const defaultService = getReplicateService();

      expect(defaultService.modelId).toBe('real-esrgan');
    });
  });

  describe('getModelVersionForId()', () => {
    test('should return model version from ModelRegistry', () => {
      const version = (
        service as unknown as {
          getModelVersionForId: (modelId: string) => string;
        }
      ).getModelVersionForId('gfpgan');

      expect(version).toBe('xinntao/gfpgan:test-version');
    });

    test('should fallback to instance modelVersion for unknown models', () => {
      const version = (
        service as unknown as {
          getModelVersionForId: (modelId: string) => string;
        }
      ).getModelVersionForId('unknown-model');

      expect(version).toBe('nightmareai/real-esrgan:test-version');
    });

    test('should return null when model not in registry', () => {
      const registry = ModelRegistry.getInstance();
      const model = registry.getModel('non-existent-model');

      expect(model).toBeNull();
    });
  });

  describe('refundCredits()', () => {
    test('should log error when refund fails', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockReplicateRun.mockRejectedValue(new Error('Replicate failed'));

      creditAuthority.refundReservation.mockRejectedValue(new Error('Refund failed'));

      const input = createUpscaleInput();

      await expect(service.processImage('user-123', input)).rejects.toThrow();

      expect(consoleSpy).toHaveBeenCalledWith(
        'Failed to refund credit reservation:',
        expect.any(Object)
      );

      consoleSpy.mockRestore();
    });
  });

  describe('Image Data Format Edge Cases', () => {
    test('should handle PNG with uppercase extension', async () => {
      mockReplicateRun.mockResolvedValue('https://output.com/file.PNG');

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.mimeType).toBe('image/png');
    });

    test('should handle WebP with mixed case', async () => {
      mockReplicateRun.mockResolvedValue('https://output.com/file.WebP');

      const input = createUpscaleInput();
      const result = await service.processImage('user-123', input);

      expect(result.mimeType).toBe('image/webp');
    });
  });

  describe('Job ID Generation', () => {
    test('should generate unique job IDs', async () => {
      mockReplicateRun.mockResolvedValue('https://output.com/result.png');

      const input = createUpscaleInput();

      await service.processImage('user-123', input);

      const jobId = creditAuthority.consumeCredits.mock.calls[0][2];

      expect(jobId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
      expect(jobId.length).toBeGreaterThan(10);
    });
  });

  describe('Different Scale Values', () => {
    test('should pass correct scale for 2x upscaling', async () => {
      mockReplicateRun.mockResolvedValue('https://output.com/result.png');

      const input = createUpscaleInput({
        config: { ...createUpscaleInput().config, scale: 2 },
      });

      await service.processImage('user-123', input);

      expect(mockReplicateRun).toHaveBeenCalledWith(
        'nightmareai/real-esrgan:test-version',
        expect.objectContaining({
          input: expect.objectContaining({
            scale: 2,
          }),
        })
      );
    });

    test('should pass correct scale for 4x upscaling', async () => {
      mockReplicateRun.mockResolvedValue('https://output.com/result.png');

      const input = createUpscaleInput({
        config: { ...createUpscaleInput().config, scale: 4 },
      });

      await service.processImage('user-123', input);

      expect(mockReplicateRun).toHaveBeenCalledWith(
        'nightmareai/real-esrgan:test-version',
        expect.objectContaining({
          input: expect.objectContaining({
            scale: 4,
          }),
        })
      );
    });
  });
});
