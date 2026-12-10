/**
 * AI Model costs configuration
 * Centralized constants for all model cost-related magic numbers (in USD)
 */

/**
 * Per-model maximum input pixels
 * Used to prevent GPU memory errors and cost overruns for large images
 */
export const MODEL_MAX_INPUT_PIXELS: Record<string, number> = {
  'real-esrgan': 2_096_704, // Replicate provider GPU limit (1448x1448); larger Quick 2x uses tiled fallback
  'real-esrgan-large': 4_194_304, // 2048x2048 verified; cjwbw build tiles internally with no pixel guard
  gfpgan: 1_500_000, // 1.5M pixels - GPU memory limit
  'realesrgan-anime': 1_500_000, // 1.5M pixels - GPU memory limit
  'clarity-upscaler': 4_194_304, // 2048x2048 verified with tiled processing
  'nano-banana': 4_000_000, // 4M pixels - Replicate model input limit
  'nano-banana-pro': 4_000_000, // 4M pixels - premium model
  'flux-2-pro': 4_000_000, // 4M pixels - premium model
  'qwen-image-edit': 2_560_000, // 2.56M pixels (1600x1600)
  seedream: 4_000_000, // 4M pixels - capable model
  'p-image-edit': 2_073_600, // 2.0736M pixels (1440x1440)
  'flux-kontext-fast': 1_048_576, // 1.048576M pixels (1024x1024)
  'clarity-pro-upscaler': 4_000_000, // 4M pixels - capable model
  'recraft-crisp-upscale': 4_000_000, // 4M pixels - capable model
  'nano-banana-2': 4_000_000, // 4M pixels - capable model
  'recraft-vectorize': 4_000_000, // provider limit is 16MP / 5MB; keep the shared 4MP cap
} as const;

/** Largest input side verified for the tiled Quick 2x fallback. */
export const SCALE_PRESERVING_FALLBACK_MAX_SIDE = 2048;

/**
 * Replicate per-output-image pricing from the replicate.com model pages, 2026-12-09.
 * Resolution keys intentionally mirror the provider API values.
 * 'nano-banana-pro' runs google/nano-banana-3; 'nano-banana-2' runs google/nano-banana-2.1.
 */
export const MODEL_RESOLUTION_PROVIDER_COSTS: Record<string, Record<string, number>> = {
  'nano-banana-pro': { '1K': 0.0336, '2K': 0.0504, '4K': 0.1134, '8K': 0.3402 },
  'nano-banana-2': { '1K': 0.0336, '2K': 0.0504, '4K': 0.1134 },
};

export const MODEL_SCALE_TO_RESOLUTION: Record<string, Record<number, string>> = {
  'nano-banana-pro': { 2: '2K', 4: '4K', 8: '8K' },
  'nano-banana-2': { 2: '2K', 4: '4K', 8: '4K' },
};

export const MODEL_COSTS = {
  // Cost per run for each model (USD)
  REAL_ESRGAN_COST: 0.0017,
  REAL_ESRGAN_LARGE_COST: 0.0047, // cjwbw/real-esrgan on T4 - measured 21s at 2048x2048 (2x)
  GFPGAN_COST: 0.0025,
  NANO_BANANA_COST: 0.039, // Replicate google/nano-banana, verified 2026-08-31: $0.039/output image
  CLARITY_UPSCALER_COST: 0.017,
  CLARITY_PRO_UPSCALER_COST: 0.03, // philz1337x/clarity-pro-upscaler - per output megapixel, $0.03 minimum
  RECRAFT_CRISP_UPSCALE_COST: 0.006, // recraft-ai/recraft-crisp-upscale - fixed per image
  RECRAFT_VECTORIZE_COST: 0.01, // recraft-ai/recraft-vectorize - fixed per image, SVG output
  FLUX_2_PRO_COST: 0.135, // Worst case at the configured 4MP input cap; billed dynamically per input/output MP
  NANO_BANANA_PRO_COST: MODEL_RESOLUTION_PROVIDER_COSTS['nano-banana-pro']['2K'],
  NANO_BANANA_2_COST: MODEL_RESOLUTION_PROVIDER_COSTS['nano-banana-2']['2K'],
  QWEN_IMAGE_EDIT_COST: 0.03, // qwen/qwen-image-edit-2511 - budget image editing
  SEEDREAM_COST: 0.035, // bytedance/seedream-5-lite - image editing
  REALESRGAN_ANIME_COST: 0.007, // lqhl/realesrgan on L40S - measured 7s at 2x (28s at 4x)
  P_IMAGE_EDIT_COST: 0.01, // prunaai/p-image-edit - fast budget image editing
  FLUX_KONTEXT_FAST_COST: 0.01, // prunaai/flux-kontext-fast - fast flux kontext image editing

  // Cost calculation thresholds
  COST_CENT_MULTIPLIER: 100, // Convert dollars to cents
  MIN_COST_THRESHOLD: 0.001, // Minimum cost for tracking

  // Quality scores (used for cost/quality tradeoffs)
  QUALITY_THRESHOLD_BASIC: 7.0,
  QUALITY_THRESHOLD_GOOD: 8.0,
  QUALITY_THRESHOLD_PREMIUM: 9.0,
  QUALITY_THRESHOLD_ULTRA: 9.5,

  // Resolution limits (pixels)
  MAX_INPUT_RESOLUTION: 2048 * 2048,
  MAX_OUTPUT_RESOLUTION: 4096 * 4096,
  MAX_OUTPUT_RESOLUTION_ULTRA: 8192 * 8192,

  // Supported scale factors
  DEFAULT_SCALE: 2,
  MAX_SCALE_STANDARD: 4,
  MAX_SCALE_PREMIUM: 8,

  // Model tier restrictions
  // Note: These are informational constants for UI/reference. Actual enforcement is handled via tierRestriction in MODEL_CONFIG.
  FREE_MODELS: ['real-esrgan', 'nano-banana', 'flux-kontext-fast'], // All models with tierRestriction: null
  HOBBY_MODELS: [
    'real-esrgan',
    'gfpgan',
    'nano-banana',
    'clarity-upscaler',
    'flux-2-pro',
    'nano-banana-pro',
    'qwen-image-edit',
    'seedream',
    'realesrgan-anime',
    'p-image-edit',
    'flux-kontext-fast',
    'clarity-pro-upscaler',
    'recraft-crisp-upscale',
    'nano-banana-2',
    'recraft-vectorize',
  ], // All models accessible with hobby tier
  PRO_MODELS: [
    'real-esrgan',
    'gfpgan',
    'nano-banana',
    'clarity-upscaler',
    'flux-2-pro',
    'nano-banana-pro',
    'qwen-image-edit',
    'seedream',
    'realesrgan-anime',
    'p-image-edit',
    'flux-kontext-fast',
    'clarity-pro-upscaler',
    'recraft-crisp-upscale',
    'nano-banana-2',
    'recraft-vectorize',
  ], // All models accessible with pro tier
  BUSINESS_MODELS: [
    'real-esrgan',
    'gfpgan',
    'nano-banana',
    'clarity-upscaler',
    'flux-2-pro',
    'nano-banana-pro',
    'qwen-image-edit',
    'seedream',
    'realesrgan-anime',
    'p-image-edit',
    'flux-kontext-fast',
    'clarity-pro-upscaler',
    'recraft-crisp-upscale',
    'nano-banana-2',
    'recraft-vectorize',
  ], // All models accessible with business tier

  // Quality tiers requiring paid subscription (free users blocked)
  PREMIUM_QUALITY_TIERS: [
    'auto',
    'fast-edit',
    'budget-edit',
    'budget-old-photo',
    'seedream-edit',
    'anime-upscale',
    'hd-upscale',
    'face-pro',
    'ultra',
    'lighting-fix',
    'resume-photo',
    'photo-repair',
    'clarity-pro',
    'crisp-upscale',
    'nano-banana-2',
    'face-restore',
    'colorize',
    'vectorize',
  ] as const,
  // Quality tiers available to free users
  FREE_QUALITY_TIERS: ['quick', 'bg-removal'] as const,
  // Smart AI Analysis requires paid subscription
  SMART_ANALYSIS_REQUIRES_PAID: true,

  // Processing time estimates (ms)
  PROCESSING_TIME_FAST: 2000,
  PROCESSING_TIME_MEDIUM: 5000,
  PROCESSING_TIME_SLOW: 15000,
  PROCESSING_TIME_ULTRA: 30000,

  // Feature detection thresholds
  DAMAGE_THRESHOLD_HIGH: 0.7,
  DAMAGE_THRESHOLD_MEDIUM: 0.4,
  TEXT_THRESHOLD_HIGH: 0.15,
  TEXT_THRESHOLD_LOW: 0.05,
  NOISE_THRESHOLD_HIGH: 0.5,
  NOISE_THRESHOLD_MEDIUM: 0.3,
  FACE_DETECTION_THRESHOLD: 0.8,

  // Credit efficiency calculations
  CREDIT_COST_PER_DOLLAR: 1000, // Approximate credits per dollar of model cost
  EFFICIENCY_FACTOR_REAL_ESRGAN: 1.0,
  EFFICIENCY_FACTOR_GFPGAN: 0.68,
  EFFICIENCY_FACTOR_NANO_BANANA: 0.0, // Free tier
  EFFICIENCY_FACTOR_CLARITY_UPSCALER: 0.24,
  EFFICIENCY_FACTOR_NANO_BANANA_PRO: 0.06,

  // Confidence scores for recommendations
  RECOMMENDATION_CONFIDENCE_HIGH: 0.8,
  RECOMMENDATION_CONFIDENCE_MEDIUM: 0.6,
  RECOMMENDATION_CONFIDENCE_LOW: 0.4,
  RECOMMENDATION_CONFIDENCE_DEFAULT: 0.7,

  // Batch processing limits
  MAX_BATCH_SIZE_FREE: 1,
  MAX_BATCH_SIZE_HOBBY: 4,
  MAX_BATCH_SIZE_PRO: 8,
  MAX_BATCH_SIZE_BUSINESS: 16,

  // Cost optimization
  AUTO_SELECT_THRESHOLD: 0.7, // Confidence threshold for auto-model selection
  BUDGET_FACTOR: 0.1, // Fraction of user credits to consider for model selection
  QUALITY_WEIGHT: 0.6, // Weight for quality in model selection
  SPEED_WEIGHT: 0.4, // Weight for speed in model selection
} as const;

export const MODEL_CONFIG = {
  'real-esrgan': {
    cost: MODEL_COSTS.REAL_ESRGAN_COST,
    multiplier: 1,
    qualityScore: 8.5,
    processingTime: MODEL_COSTS.PROCESSING_TIME_FAST,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [MODEL_COSTS.DEFAULT_SCALE, MODEL_COSTS.MAX_SCALE_STANDARD],
    tierRestriction: null,
  },
  gfpgan: {
    cost: MODEL_COSTS.GFPGAN_COST,
    multiplier: 2,
    qualityScore: 9.0,
    processingTime: MODEL_COSTS.PROCESSING_TIME_MEDIUM,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [MODEL_COSTS.DEFAULT_SCALE, MODEL_COSTS.MAX_SCALE_STANDARD],
    tierRestriction: 'hobby',
  },
  'nano-banana': {
    cost: MODEL_COSTS.NANO_BANANA_COST,
    multiplier: 2,
    qualityScore: 8.0,
    processingTime: 3000,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    // google/nano-banana has no provider scale control; treat it as an
    // enhancement-only model instead of claiming 2x/4x/8x output.
    supportedScales: [],
    tierRestriction: null,
  },
  'clarity-upscaler': {
    cost: MODEL_COSTS.CLARITY_UPSCALER_COST,
    multiplier: 4,
    qualityScore: 9.5,
    processingTime: MODEL_COSTS.PROCESSING_TIME_SLOW,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [MODEL_COSTS.DEFAULT_SCALE, MODEL_COSTS.MAX_SCALE_STANDARD], // No 8x — costs $0.23+ per run (3 chained diffusion passes on A100)
    tierRestriction: 'hobby',
  },
  'flux-2-pro': {
    cost: MODEL_COSTS.FLUX_2_PRO_COST,
    multiplier: 6,
    qualityScore: 9.6,
    processingTime: MODEL_COSTS.PROCESSING_TIME_SLOW,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [], // Enhancement-only, no scale support
    tierRestriction: 'hobby',
  },
  'nano-banana-pro': {
    cost: MODEL_COSTS.NANO_BANANA_PRO_COST,
    multiplier: 8,
    qualityScore: 9.8,
    processingTime: MODEL_COSTS.PROCESSING_TIME_ULTRA,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION_ULTRA,
    supportedScales: [2, 4], // Resolution-based (1K/2K/4K), not true 8x scale
    tierRestriction: 'hobby',
  },
  'qwen-image-edit': {
    cost: MODEL_COSTS.QWEN_IMAGE_EDIT_COST,
    multiplier: 3,
    qualityScore: 9.2,
    processingTime: MODEL_COSTS.PROCESSING_TIME_MEDIUM,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [], // Enhancement-only, no scale support
    tierRestriction: 'hobby',
  },
  seedream: {
    cost: MODEL_COSTS.SEEDREAM_COST,
    multiplier: 4,
    qualityScore: 9.3,
    processingTime: MODEL_COSTS.PROCESSING_TIME_MEDIUM,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [], // Enhancement-only, no scale support
    tierRestriction: 'hobby',
  },
  'realesrgan-anime': {
    cost: MODEL_COSTS.REALESRGAN_ANIME_COST,
    multiplier: 1,
    qualityScore: 8.5,
    processingTime: MODEL_COSTS.PROCESSING_TIME_FAST,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [MODEL_COSTS.DEFAULT_SCALE, MODEL_COSTS.MAX_SCALE_STANDARD], // Supports 2x and 4x
    tierRestriction: 'hobby',
  },
  'p-image-edit': {
    cost: MODEL_COSTS.P_IMAGE_EDIT_COST,
    multiplier: 2,
    qualityScore: 8.8,
    processingTime: MODEL_COSTS.PROCESSING_TIME_FAST, // Sub-second processing
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [], // Enhancement-only, no scale support
    tierRestriction: 'hobby',
  },
  'flux-kontext-fast': {
    cost: MODEL_COSTS.FLUX_KONTEXT_FAST_COST,
    multiplier: 2,
    qualityScore: 9.1,
    processingTime: MODEL_COSTS.PROCESSING_TIME_MEDIUM,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [], // Enhancement-only, no scale support
    tierRestriction: null, // Free tier
  },
  'clarity-pro-upscaler': {
    cost: MODEL_COSTS.CLARITY_PRO_UPSCALER_COST,
    multiplier: 6, // Variable — actual credits computed from output megapixels
    qualityScore: 9.6,
    processingTime: MODEL_COSTS.PROCESSING_TIME_SLOW,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [
      MODEL_COSTS.DEFAULT_SCALE,
      MODEL_COSTS.MAX_SCALE_STANDARD,
      MODEL_COSTS.MAX_SCALE_PREMIUM,
    ], // 2x, 4x, 8x
    tierRestriction: 'hobby',
  },
  'recraft-vectorize': {
    cost: MODEL_COSTS.RECRAFT_VECTORIZE_COST,
    multiplier: 1, // 1 credit fixed (2.98x margin at $0.0298/credit)
    qualityScore: 9.0,
    processingTime: MODEL_COSTS.PROCESSING_TIME_FAST,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [], // SVG output, no scale
    tierRestriction: 'hobby',
  },
  'recraft-crisp-upscale': {
    cost: MODEL_COSTS.RECRAFT_CRISP_UPSCALE_COST,
    multiplier: 1, // 2 credits fixed
    qualityScore: 9.0,
    processingTime: MODEL_COSTS.PROCESSING_TIME_FAST,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [], // Enhancement-only, no scale support
    tierRestriction: 'hobby',
  },
  'nano-banana-2': {
    cost: MODEL_COSTS.NANO_BANANA_2_COST,
    multiplier: 6,
    qualityScore: 9.2,
    processingTime: MODEL_COSTS.PROCESSING_TIME_MEDIUM,
    maxInputResolution: MODEL_COSTS.MAX_INPUT_RESOLUTION,
    maxOutputResolution: MODEL_COSTS.MAX_OUTPUT_RESOLUTION,
    supportedScales: [MODEL_COSTS.DEFAULT_SCALE, MODEL_COSTS.MAX_SCALE_STANDARD], // Resolution-based (1K/2K/4K)
    tierRestriction: 'hobby',
  },
} as const;

/**
 * Per-model, per-scale credit multipliers
 *
 * Most models are billed per-image (flat cost regardless of scale).
 * GPU-time-billed models like clarity-upscaler cost significantly more at higher scales.
 *
 * Multiplier is applied to the tier's base credit cost:
 *   finalCredits = baseTierCredits × scaleMultiplier
 *
 * Only models with meaningful cost differences across scales are listed.
 * Unlisted models default to 1.0 at all scales.
 */
export const MODEL_SCALE_CREDIT_MULTIPLIERS: Record<string, Partial<Record<number, number>>> = {
  // A100 per-second billing: 4x takes ~10x longer than 2x ($0.012 → $0.12)
  'clarity-upscaler': { 2: 1.0, 4: 2.0 },
};

export type ModelCostConfig = typeof MODEL_COSTS;
export type ModelConfig = typeof MODEL_CONFIG;
