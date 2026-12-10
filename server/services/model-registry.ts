import { serverEnv } from '@shared/config/env';
import { CREDIT_COSTS } from '@shared/config/credits.config';
import { TIMEOUTS } from '@shared/config/timeouts.config';
import {
  getCreditsForTierAtScale,
  isTierAtLeast,
  modelIdToTier,
} from '@shared/config/subscription.utils';
import {
  MODEL_COSTS as CONFIG_MODEL_COSTS,
  MODEL_MAX_INPUT_PIXELS,
} from '@shared/config/model-costs.config';
import { IMAGE_VALIDATION } from '@shared/validation/upscale.schema';
import type {
  IModelConfig,
  ModelCapability,
  ContentType,
  SubscriptionTier,
  IModelSelectionCriteria,
  IModelRecommendation,
  ModelProvider,
} from './model-registry.types';
import { getAutoEligibleModels } from './auto-model-selection';

/**
 * Default model versions - used when no override is provided
 *
 * Models:
 * - real-esrgan: Default upscale (fast, reliable)
 * - gfpgan: Face restore / old photos
 * - nano-banana: Text/logo preservation through Replicate
 * - clarity-upscaler: Upscale Plus (higher quality)
 * - nano-banana-pro: Upscale Ultra (premium, heavy damage repair)
 */
const DEFAULT_MODEL_VERSIONS: Record<string, string> = {
  'real-esrgan':
    'nightmareai/real-esrgan:f121d640bd286e1fdc67f9799164c1d5be36ff74576ee11c803ae5b665dd46aa',
  'real-esrgan-large':
    'cjwbw/real-esrgan:d0ee3d708c9b911f122a4ad90046c5d26a0293b99476d697f6bb7f2e251ce2d4',
  gfpgan: 'xinntao/gfpgan:6129309904ce4debfde78de5c209bce0022af40e197e132f08be8ccce3050393',
  'nano-banana': 'google/nano-banana',
  'clarity-upscaler':
    'philz1337x/clarity-upscaler:dfad41707589d68ecdccd1dfa600d55a208f9310748e44bfe35b4a6291453d5e',
  'flux-2-pro': 'black-forest-labs/flux-2-pro',
  'nano-banana-pro': 'google/nano-banana-3', // internal ID kept; Nano Banana 3 since 2026-12
  'qwen-image-edit': 'qwen/qwen-image-edit-2511',
  seedream: 'bytedance/seedream-5-lite', // since 2026-12 (bake-off win over 4.5)
  // xinntao/realesrgan processes the image and then fails every run with
  // "Cog: Got error trying to upload output files". lqhl/realesrgan exposes the
  // same input schema and the same anime6B weights, and returns its output.
  'realesrgan-anime':
    'lqhl/realesrgan:56f2be05920413e1189c32a5fb2f767b357187c887d67114cace11c18d86ab49',
  'p-image-edit': 'prunaai/p-image-edit',
  'flux-kontext-fast': 'prunaai/flux-kontext-fast',
  'clarity-pro-upscaler':
    'philz1337x/clarity-pro-upscaler:8e33eb474936d75d3ceaa787f3e66f5ba16f35db0853a7697a4ca4e5fc14b6cd',
  'recraft-crisp-upscale':
    'recraft-ai/recraft-crisp-upscale:2177c1e3a177f5a76c632e467c32b413e424c23d84e43f7b036a965e305f6557',
  'nano-banana-2': 'google/nano-banana-2.1', // internal ID kept; Nano Banana 2.1 since 2026-12
  'recraft-vectorize':
    'recraft-ai/recraft-vectorize:f645dfff892c74531b9152705f1b1a1d351f55d170202abeb189953969c66eb1',
};

export function resolveRealEsrganModelVersion(
  dedicatedOverride: string | undefined,
  legacyGlobalOverride: string | undefined
): string {
  return dedicatedOverride || legacyGlobalOverride || DEFAULT_MODEL_VERSIONS['real-esrgan'];
}

/**
 * Model costs per run (USD) - now using centralized config
 */
const MODEL_COSTS: Record<string, number> = {
  'real-esrgan': CONFIG_MODEL_COSTS.REAL_ESRGAN_COST,
  'real-esrgan-large': CONFIG_MODEL_COSTS.REAL_ESRGAN_LARGE_COST,
  gfpgan: CONFIG_MODEL_COSTS.GFPGAN_COST,
  'nano-banana': CONFIG_MODEL_COSTS.NANO_BANANA_COST,
  'clarity-upscaler': CONFIG_MODEL_COSTS.CLARITY_UPSCALER_COST,
  'flux-2-pro': CONFIG_MODEL_COSTS.FLUX_2_PRO_COST,
  'nano-banana-pro': CONFIG_MODEL_COSTS.NANO_BANANA_PRO_COST,
  'qwen-image-edit': CONFIG_MODEL_COSTS.QWEN_IMAGE_EDIT_COST,
  seedream: CONFIG_MODEL_COSTS.SEEDREAM_COST,
  'realesrgan-anime': CONFIG_MODEL_COSTS.REALESRGAN_ANIME_COST,
  'p-image-edit': CONFIG_MODEL_COSTS.P_IMAGE_EDIT_COST,
  'flux-kontext-fast': CONFIG_MODEL_COSTS.FLUX_KONTEXT_FAST_COST,
  'clarity-pro-upscaler': CONFIG_MODEL_COSTS.CLARITY_PRO_UPSCALER_COST,
  'recraft-crisp-upscale': CONFIG_MODEL_COSTS.RECRAFT_CRISP_UPSCALE_COST,
  'nano-banana-2': CONFIG_MODEL_COSTS.NANO_BANANA_2_COST,
  'recraft-vectorize': CONFIG_MODEL_COSTS.RECRAFT_VECTORIZE_COST,
};

/**
 * Model credit multipliers - using centralized config
 */
const MODEL_CREDIT_MULTIPLIERS: Record<string, number> = {
  'real-esrgan': CREDIT_COSTS.REAL_ESRGAN_MULTIPLIER,
  'real-esrgan-large': CREDIT_COSTS.REAL_ESRGAN_LARGE_MULTIPLIER,
  gfpgan: CREDIT_COSTS.GFPGAN_MULTIPLIER,
  'nano-banana': CREDIT_COSTS.NANO_BANANA_MULTIPLIER,
  'clarity-upscaler': CREDIT_COSTS.CLARITY_UPSCALER_MULTIPLIER,
  'flux-2-pro': CREDIT_COSTS.FLUX_2_PRO_MULTIPLIER,
  'nano-banana-pro': CREDIT_COSTS.NANO_BANANA_PRO_MULTIPLIER,
  'qwen-image-edit': CREDIT_COSTS.QWEN_IMAGE_EDIT_MULTIPLIER,
  seedream: CREDIT_COSTS.SEEDREAM_MULTIPLIER,
  'realesrgan-anime': CREDIT_COSTS.REALESRGAN_ANIME_MULTIPLIER,
  'p-image-edit': CREDIT_COSTS.P_IMAGE_EDIT_MULTIPLIER,
  'flux-kontext-fast': CREDIT_COSTS.FLUX_KONTEXT_FAST_MULTIPLIER,
  'clarity-pro-upscaler': CREDIT_COSTS.CLARITY_PRO_UPSCALER_MULTIPLIER,
  'recraft-crisp-upscale': CREDIT_COSTS.RECRAFT_CRISP_UPSCALE_MULTIPLIER,
  'nano-banana-2': CREDIT_COSTS.NANO_BANANA_2_MULTIPLIER,
  'recraft-vectorize': CREDIT_COSTS.RECRAFT_VECTORIZE_MULTIPLIER,
};

/**
 * Model Registry Service
 *
 * Manages model configurations, selection logic, and credit cost calculations
 * for the multi-model architecture system.
 *
 * Features:
 * - Use-case based model assignment via env vars
 * - Feature flags for quick toggles
 * - Tier restriction validation
 * - Credit cost calculation
 * - Model recommendation engine
 */
export class ModelRegistry {
  private static instance: ModelRegistry | null = null;
  private models: Map<string, IModelConfig> = new Map();
  private useCaseAssignments: Record<string, string> = {};

  private constructor() {
    this.loadModelsFromEnvironment();
    this.loadUseCaseAssignments();
  }

  /**
   * Get singleton instance
   */
  static getInstance(): ModelRegistry {
    if (!this.instance) {
      this.instance = new ModelRegistry();
    }
    return this.instance;
  }

  /**
   * Get model version - use override if provided, otherwise default
   */
  private getModelVersion(modelId: string): string {
    const overrides: Record<string, string | undefined> = {
      'real-esrgan': resolveRealEsrganModelVersion(
        serverEnv.MODEL_VERSION_REAL_ESRGAN,
        serverEnv.REPLICATE_MODEL_VERSION
      ),
      gfpgan: serverEnv.MODEL_VERSION_GFPGAN,
      'clarity-upscaler': serverEnv.MODEL_VERSION_CLARITY_UPSCALER,
      'flux-2-pro': serverEnv.MODEL_VERSION_FLUX_2_PRO,
      'nano-banana-pro': serverEnv.MODEL_VERSION_NANO_BANANA_PRO,
      'qwen-image-edit': serverEnv.MODEL_VERSION_QWEN_IMAGE_EDIT,
      seedream: serverEnv.MODEL_VERSION_SEEDREAM,
      'realesrgan-anime': serverEnv.MODEL_VERSION_REALESRGAN_ANIME,
      'p-image-edit': serverEnv.MODEL_VERSION_P_IMAGE_EDIT,
      'flux-kontext-fast': serverEnv.MODEL_VERSION_FLUX_KONTEXT_FAST,
      'clarity-pro-upscaler': serverEnv.MODEL_VERSION_CLARITY_PRO_UPSCALER,
      'recraft-crisp-upscale': serverEnv.MODEL_VERSION_RECRAFT_CRISP_UPSCALE,
      'nano-banana-2': serverEnv.MODEL_VERSION_NANO_BANANA_2,
      'recraft-vectorize': serverEnv.MODEL_VERSION_RECRAFT_VECTORIZE,
    };
    return overrides[modelId] || DEFAULT_MODEL_VERSIONS[modelId];
  }

  /**
   * Load model configurations
   * Costs and credits are defined in code constants (rarely change)
   * Versions can be overridden via env vars
   */
  private loadModelsFromEnvironment(): void {
    const modelConfigs: IModelConfig[] = [
      // Real-ESRGAN (Default Upscale)
      {
        id: 'real-esrgan',
        displayName: 'Upscale',
        provider: 'replicate',
        modelVersion: this.getModelVersion('real-esrgan'),
        capabilities: ['upscale', 'denoise'],
        costPerRun: MODEL_COSTS['real-esrgan'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['real-esrgan'],
        qualityScore: 8.5,
        processingTimeMs: TIMEOUTS.REAL_ESRGAN_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['real-esrgan'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [CONFIG_MODEL_COSTS.DEFAULT_SCALE, CONFIG_MODEL_COSTS.MAX_SCALE_STANDARD], // Real-ESRGAN only supports 2x and 4x
        isEnabled: true, // Always enabled as fallback
      },
      // Real-ESRGAN Large (internal scale-preserving fallback)
      // Same Real-ESRGAN weights as the Quick model, built without the
      // 2,096,704 pixel guard, so oversized Quick 2x requests keep their
      // dimensions without paying the diffusion-upscaler price.
      {
        id: 'real-esrgan-large',
        displayName: 'Upscale',
        provider: 'replicate',
        modelVersion: this.getModelVersion('real-esrgan-large'),
        capabilities: ['upscale', 'denoise'],
        costPerRun: MODEL_COSTS['real-esrgan-large'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['real-esrgan-large'],
        qualityScore: 8.5,
        processingTimeMs: TIMEOUTS.REAL_ESRGAN_LARGE_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['real-esrgan-large'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [CONFIG_MODEL_COSTS.DEFAULT_SCALE, CONFIG_MODEL_COSTS.MAX_SCALE_STANDARD],
        isEnabled: true,
        isInternal: true,
      },
      // GFPGAN (Face Restore / Old Photos)
      {
        id: 'gfpgan',
        displayName: 'Face Restore',
        provider: 'replicate',
        modelVersion: this.getModelVersion('gfpgan'),
        capabilities: ['upscale', 'face-restoration', 'denoise', 'damage-repair'],
        costPerRun: MODEL_COSTS['gfpgan'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['gfpgan'],
        qualityScore: 9.0,
        processingTimeMs: TIMEOUTS.GFPGAN_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['gfpgan'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [CONFIG_MODEL_COSTS.DEFAULT_SCALE, CONFIG_MODEL_COSTS.MAX_SCALE_STANDARD], // GFPGAN max scale is 4
        isEnabled: true,
        tierRestriction: 'hobby',
      },
      // Nano Banana (Text/Logo Preservation)
      {
        id: 'nano-banana',
        displayName: 'Text Preserve',
        provider: 'replicate',
        modelVersion: this.getModelVersion('nano-banana'),
        capabilities: ['text-preservation', 'enhance'],
        costPerRun: MODEL_COSTS['nano-banana'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['nano-banana'],
        qualityScore: 8.0,
        processingTimeMs: TIMEOUTS.NANO_BANANA_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['nano-banana'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        // google/nano-banana exposes no scale parameter; do not advertise
        // dimensions the provider cannot guarantee.
        supportedScales: [],
        isEnabled: true,
      },
      // Clarity Upscaler (Standard Face Restoration)
      {
        id: 'clarity-upscaler',
        displayName: 'Face Restore',
        provider: 'replicate',
        modelVersion: this.getModelVersion('clarity-upscaler'),
        capabilities: ['upscale', 'denoise', 'enhance', 'face-restoration'],
        costPerRun: MODEL_COSTS['clarity-upscaler'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['clarity-upscaler'],
        qualityScore: 9.5,
        processingTimeMs: TIMEOUTS.CLARITY_UPSCALER_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['clarity-upscaler'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [CONFIG_MODEL_COSTS.DEFAULT_SCALE, CONFIG_MODEL_COSTS.MAX_SCALE_STANDARD], // No 8x — costs $0.23+ per run (3 chained diffusion passes on A100)
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Flux-2-Pro (Premium Face Restoration)
      // Enhancement-only model - no true upscaling (no scale parameter, just enhancement)
      {
        id: 'flux-2-pro',
        displayName: 'Premium Face Restore',
        provider: 'replicate',
        modelVersion: this.getModelVersion('flux-2-pro'),
        capabilities: ['enhance', 'face-restoration', 'denoise'],
        costPerRun: MODEL_COSTS['flux-2-pro'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['flux-2-pro'],
        qualityScore: 9.6,
        processingTimeMs: TIMEOUTS.CLARITY_UPSCALER_PROCESSING_TIME, // Similar processing time
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['flux-2-pro'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [], // Enhancement-only, no scale support
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Nano Banana Pro (Upscale Ultra - Premium)
      // Uses resolution presets (1K/2K/4K), not true pixel multiplication
      // Only supports 2x and 4x scale mapping to resolution presets
      {
        id: 'nano-banana-pro',
        displayName: 'Upscale Ultra',
        provider: 'replicate',
        modelVersion: this.getModelVersion('nano-banana-pro'),
        capabilities: [
          'upscale',
          'enhance',
          'face-restoration',
          'denoise',
          'damage-repair',
          '4k-output',
          '8k-output',
        ],
        costPerRun: MODEL_COSTS['nano-banana-pro'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['nano-banana-pro'],
        qualityScore: 9.8,
        processingTimeMs: TIMEOUTS.NANO_BANANA_PRO_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['nano-banana-pro'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION_ULTRA,
        supportedScales: [2, 4, 8], // Resolution-based: 2K/4K/8K output
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Qwen Image Edit (Budget Image Editing - Premium)
      // Enhancement-only model - no scale parameter (only prompt mentions scale)
      {
        id: 'qwen-image-edit',
        displayName: 'Image Edit',
        provider: 'replicate',
        modelVersion: this.getModelVersion('qwen-image-edit'),
        capabilities: ['enhance', 'denoise', 'damage-repair'],
        costPerRun: MODEL_COSTS['qwen-image-edit'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['qwen-image-edit'],
        qualityScore: 9.2,
        processingTimeMs: TIMEOUTS.CLARITY_UPSCALER_PROCESSING_TIME, // ~4-5 seconds
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['qwen-image-edit'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [], // Enhancement-only, no scale support
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Seedream 4.5 (Advanced Image Editing - Premium)
      // Enhancement-only model with strong spatial understanding
      {
        id: 'seedream',
        displayName: 'Creative Edit',
        provider: 'replicate',
        modelVersion: this.getModelVersion('seedream'),
        capabilities: ['enhance', 'denoise', 'damage-repair'],
        costPerRun: MODEL_COSTS['seedream'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['seedream'],
        qualityScore: 9.3,
        processingTimeMs: TIMEOUTS.CLARITY_UPSCALER_PROCESSING_TIME, // ~4-5 seconds
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['seedream'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [], // Enhancement-only, no scale support
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // P-Image-Edit (Fast Budget Image Editing - Free)
      // Sub-second enhancement-only model, cheaper alternative to qwen-image-edit
      {
        id: 'p-image-edit',
        displayName: 'Quick Enhance',
        provider: 'replicate',
        modelVersion: this.getModelVersion('p-image-edit'),
        capabilities: ['enhance', 'denoise', 'damage-repair'],
        costPerRun: MODEL_COSTS['p-image-edit'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['p-image-edit'],
        qualityScore: 8.8,
        processingTimeMs: TIMEOUTS.REAL_ESRGAN_PROCESSING_TIME, // Sub-second
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['p-image-edit'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [], // Enhancement-only, no scale support
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Real-ESRGAN Anime (Anime Upscaling - Premium)
      // Specialized upscaler for anime and illustrations
      {
        id: 'realesrgan-anime',
        displayName: 'Anime Upscale',
        provider: 'replicate',
        modelVersion: this.getModelVersion('realesrgan-anime'),
        capabilities: ['upscale', 'denoise'],
        costPerRun: MODEL_COSTS['realesrgan-anime'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['realesrgan-anime'],
        qualityScore: 8.5,
        processingTimeMs: TIMEOUTS.REAL_ESRGAN_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['realesrgan-anime'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [CONFIG_MODEL_COSTS.DEFAULT_SCALE, CONFIG_MODEL_COSTS.MAX_SCALE_STANDARD], // Supports 2x and 4x
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Flux-Kontext-Fast (Fast Flux Kontext Image Editing - Free)
      // Enhancement-only model for fast creative edits using Flux
      {
        id: 'flux-kontext-fast',
        displayName: 'Flux Kontext',
        provider: 'replicate',
        modelVersion: this.getModelVersion('flux-kontext-fast'),
        capabilities: ['enhance', 'denoise', 'damage-repair'],
        costPerRun: MODEL_COSTS['flux-kontext-fast'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['flux-kontext-fast'],
        qualityScore: 9.1,
        processingTimeMs: TIMEOUTS.REAL_ESRGAN_PROCESSING_TIME, // Fast processing
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['flux-kontext-fast'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [], // Enhancement-only, no scale support
        isEnabled: true,
        tierRestriction: undefined, // Free tier
      },
      // Clarity Pro Upscaler (Premium Pixel-Aware Upscale)
      // Creative high-detail upscale with output-megapixel-based pricing
      {
        id: 'clarity-pro-upscaler',
        displayName: 'Clarity Pro',
        provider: 'replicate',
        modelVersion: this.getModelVersion('clarity-pro-upscaler'),
        capabilities: ['upscale', 'enhance', 'face-restoration', 'denoise'],
        costPerRun: MODEL_COSTS['clarity-pro-upscaler'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['clarity-pro-upscaler'],
        qualityScore: 9.6,
        processingTimeMs: TIMEOUTS.CLARITY_PRO_UPSCALER_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['clarity-pro-upscaler'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [2, 4, 8], // 2x, 4x, 8x for launch (16x deferred)
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Recraft Crisp Upscale (Fixed-Cost Sharp Upscale)
      // Enhancement-only model with crisp, clean output
      {
        id: 'recraft-crisp-upscale',
        displayName: 'Crisp Upscale',
        provider: 'replicate',
        modelVersion: this.getModelVersion('recraft-crisp-upscale'),
        capabilities: ['enhance', 'denoise', '4k-output'],
        costPerRun: MODEL_COSTS['recraft-crisp-upscale'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['recraft-crisp-upscale'],
        qualityScore: 9.0,
        processingTimeMs: TIMEOUTS.RECRAFT_CRISP_UPSCALE_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['recraft-crisp-upscale'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [], // Enhancement-only, no scale support
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Nano Banana 2 (Fast Image Generation and Editing)
      // Google's fast model with conversational editing and multi-image fusion
      {
        id: 'nano-banana-2',
        displayName: 'Nano Banana 2.1',
        provider: 'replicate',
        modelVersion: this.getModelVersion('nano-banana-2'),
        capabilities: ['upscale', 'enhance', 'text-preservation', 'face-restoration', 'denoise'],
        costPerRun: MODEL_COSTS['nano-banana-2'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['nano-banana-2'],
        qualityScore: 9.2,
        processingTimeMs: TIMEOUTS.NANO_BANANA_2_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['nano-banana-2'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [2, 4], // Resolution-based (1K/2K/4K)
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
      // Recraft Vectorize (Image to SVG) - output is an SVG document, not a raster
      {
        id: 'recraft-vectorize',
        displayName: 'Image to SVG',
        provider: 'replicate',
        modelVersion: this.getModelVersion('recraft-vectorize'),
        capabilities: ['enhance'],
        costPerRun: MODEL_COSTS['recraft-vectorize'],
        creditMultiplier: MODEL_CREDIT_MULTIPLIERS['recraft-vectorize'],
        qualityScore: 9.0,
        processingTimeMs: TIMEOUTS.RECRAFT_VECTORIZE_PROCESSING_TIME,
        maxInputResolution: CONFIG_MODEL_COSTS.MAX_INPUT_RESOLUTION,
        maxInputPixels: MODEL_MAX_INPUT_PIXELS['recraft-vectorize'],
        maxOutputResolution: CONFIG_MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
        supportedScales: [], // SVG output, no scale
        isEnabled: serverEnv.ENABLE_PREMIUM_MODELS,
        tierRestriction: 'hobby',
      },
    ];

    this.models.clear();
    modelConfigs.forEach(config => {
      this.models.set(config.id, config);
    });
  }

  /**
   * Load use-case to model assignments from env
   */
  private loadUseCaseAssignments(): void {
    this.useCaseAssignments = {
      generalUpscale: serverEnv.MODEL_FOR_GENERAL_UPSCALE,
      portraits: serverEnv.MODEL_FOR_PORTRAITS,
      damagedPhotos: serverEnv.MODEL_FOR_DAMAGED_PHOTOS,
      budgetOldPhotos: serverEnv.MODEL_FOR_BUDGET_OLD_PHOTOS,
      textLogos: serverEnv.MODEL_FOR_TEXT_LOGOS,
      maxQuality: serverEnv.MODEL_FOR_MAX_QUALITY,
    };
  }

  /**
   * Get model for a specific use case
   */
  getModelForUseCase(
    useCase:
      | 'generalUpscale'
      | 'portraits'
      | 'damagedPhotos'
      | 'budgetOldPhotos'
      | 'textLogos'
      | 'maxQuality'
  ): IModelConfig | null {
    const modelId = this.useCaseAssignments[useCase];
    return this.getModel(modelId);
  }

  /**
   * Check if auto model selection is enabled
   */
  isAutoSelectionEnabled(): boolean {
    return serverEnv.ENABLE_AUTO_MODEL_SELECTION;
  }

  /**
   * Get all enabled models
   */
  getEnabledModels(): IModelConfig[] {
    return Array.from(this.models.values()).filter(model => model.isEnabled && !model.isInternal);
  }

  /**
   * Get models by capability
   */
  getModelsByCapability(capability: ModelCapability): IModelConfig[] {
    return this.getEnabledModels().filter(model => model.capabilities.includes(capability));
  }

  /**
   * Get models available for a subscription tier
   */
  getModelsByTier(tier: SubscriptionTier): IModelConfig[] {
    return this.getEnabledModels().filter(model => isTierAtLeast(tier, model.tierRestriction));
  }

  /**
   * Get a specific model by ID
   */
  getModel(modelId: string): IModelConfig | null {
    return this.models.get(modelId) || null;
  }

  /**
   * Calculate credit cost for a model using tier-based pricing.
   * Replaces the old mode × creditMultiplier formula.
   */
  calculateCreditCost(
    modelId: string,
    scale: 2 | 4 | 8,
    _mode: 'upscale' | 'enhance' | 'both'
  ): number {
    const model = this.getModel(modelId);
    if (!model) return 0;

    return getCreditsForTierAtScale(modelIdToTier(modelId), scale);
  }

  /**
   * Calculate credit cost for a model with scale multiplier (including custom mode)
   */
  calculateCreditCostWithMode(
    modelId: string,
    scale: 2 | 4 | 8,
    mode: 'upscale' | 'enhance' | 'both' | 'custom'
  ): number {
    // Treat 'custom' as 'enhance' for pricing
    const modeForCalc = mode === 'custom' ? 'enhance' : mode;
    return this.calculateCreditCost(modelId, scale, modeForCalc);
  }

  /**
   * Get best model based on criteria
   */
  selectBestModel(criteria: IModelSelectionCriteria): IModelConfig | null {
    // Filter by tier and enabled status
    let candidates = this.getModelsByTier(criteria.userTier);

    // Filter by required capabilities
    candidates = candidates.filter(model =>
      criteria.requiredCapabilities.every(cap => model.capabilities.includes(cap))
    );

    // Filter by scale support
    candidates = candidates.filter(model => model.supportedScales.includes(criteria.scale));

    // Apply user preferences
    if (criteria.preferences.enhanceFaces) {
      // Prefer models with face restoration
      const faceModels = candidates.filter(m => m.capabilities.includes('face-restoration'));
      if (faceModels.length > 0) {
        candidates = faceModels;
      }
    }

    if (criteria.preferences.prioritizeQuality) {
      // Sort by quality score (descending)
      candidates.sort((a, b) => b.qualityScore - a.qualityScore);
    } else {
      // Sort by cost (ascending) for speed
      candidates.sort((a, b) => a.costPerRun - b.costPerRun);
    }

    // Check if user has enough credits for the best model
    for (const model of candidates) {
      const cost = this.calculateCreditCostWithMode(model.id, criteria.scale, criteria.mode);
      if (criteria.availableCredits >= cost) {
        return model;
      }
    }

    // Return cheapest model if none affordable
    return candidates[0] || null;
  }

  /**
   * Get model recommendation based on image analysis (auto mode)
   * Uses use-case assignments from env vars for model selection
   */
  recommendModel(
    analysis: {
      damageLevel?: number;
      faceCount?: number;
      textCoverage?: number;
      noiseLevel?: number;
      contentType?: ContentType;
    },
    userTier: SubscriptionTier,
    mode: 'upscale' | 'enhance' | 'both',
    scale: 2 | 4 | 8
  ): IModelRecommendation {
    // Get eligible models for the user's tier
    const eligibleModels = getAutoEligibleModels(this.getModelsByTier(userTier), scale);

    // Default to general upscale model
    let recommended = this.useCaseAssignments.generalUpscale;
    let reasoning = 'Standard upscaling selected.';

    // Apply rule-based recommendation using use-case assignments
    if (analysis.damageLevel && analysis.damageLevel > CONFIG_MODEL_COSTS.DAMAGE_THRESHOLD_HIGH) {
      const damageModel = this.useCaseAssignments.damagedPhotos;
      if (eligibleModels.some(m => m.id === damageModel)) {
        recommended = damageModel;
        reasoning = 'Heavy damage detected. Premium restoration recommended.';
      }
    } else if (
      (analysis.textCoverage && analysis.textCoverage > CONFIG_MODEL_COSTS.TEXT_THRESHOLD_HIGH) ||
      analysis.contentType === 'document'
    ) {
      const textModel = this.useCaseAssignments.textLogos;
      if (eligibleModels.some(m => m.id === textModel)) {
        recommended = textModel;
        reasoning = 'Text or logos detected. Text preservation model selected.';
      }
    } else if (
      (analysis.faceCount && analysis.faceCount > 0) ||
      analysis.contentType === 'portrait' ||
      analysis.contentType === 'vintage'
    ) {
      const portraitModel = this.useCaseAssignments.portraits;
      if (eligibleModels.some(m => m.id === portraitModel)) {
        recommended = portraitModel;
        reasoning = 'Portrait or old photo detected. Face restoration model selected.';
      }
    } else if (
      analysis.noiseLevel &&
      analysis.noiseLevel > CONFIG_MODEL_COSTS.NOISE_THRESHOLD_HIGH
    ) {
      const qualityModel = this.useCaseAssignments.maxQuality;
      if (eligibleModels.some(m => m.id === qualityModel)) {
        recommended = qualityModel;
        reasoning = 'Noise detected. Higher quality upscaler selected.';
      }
    }

    // Fallback if recommended model not eligible
    if (!eligibleModels.some(m => m.id === recommended)) {
      recommended = eligibleModels[0]?.id || this.useCaseAssignments.generalUpscale;
      reasoning = 'Standard upscaling selected (best available for your tier).';
    }

    // Get alternatives (exclude recommended)
    const alternatives = eligibleModels
      .filter(m => m.id !== recommended)
      .slice(0, 2)
      .map(m => m.id);

    const creditCost = this.calculateCreditCostWithMode(
      recommended,
      scale,
      mode as 'upscale' | 'enhance' | 'both'
    );

    return {
      recommendedModel: recommended,
      reasoning,
      creditCost,
      alternatives,
      confidence: CONFIG_MODEL_COSTS.RECOMMENDATION_CONFIDENCE_DEFAULT,
    };
  }

  /**
   * Get provider for a model
   */
  getProviderForModel(modelId: string): { provider: ModelProvider; useFallback: boolean } {
    const model = this.getModel(modelId);
    if (!model) {
      throw new Error(`Model ${modelId} not found`);
    }

    return { provider: model.provider, useFallback: false };
  }

  /**
   * Reset registry (useful for testing)
   */
  reset(): void {
    this.models.clear();
    this.loadModelsFromEnvironment();
    this.loadUseCaseAssignments();
  }

  /**
   * Get use-case assignments (for debugging/testing)
   */
  getUseCaseAssignments(): Record<string, string> {
    return { ...this.useCaseAssignments };
  }

  /**
   * Get maximum input pixels for a specific model
   * Returns the model-specific limit if defined, otherwise falls back to the global default
   *
   * @param modelId - The model identifier (e.g., 'real-esrgan', 'gfpgan')
   * @returns Maximum number of pixels allowed for the model
   */
  getMaxInputPixels(modelId: string): number {
    const model = this.getModel(modelId);
    if (model?.maxInputPixels) {
      return model.maxInputPixels;
    }
    // Fallback to global default (most conservative)
    return IMAGE_VALIDATION.MAX_PIXELS;
  }
}
