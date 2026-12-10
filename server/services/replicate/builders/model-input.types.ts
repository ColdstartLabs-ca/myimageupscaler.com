import type { IUpscaleInput } from '@shared/validation/upscale.schema';
import { decodeImageDimensions } from '@shared/validation/upscale.schema';
import type { INanoBananaProConfig, IEnhancementSettings } from '@shared/types/coreflow.types';
import { DEFAULT_ENHANCEMENT_SETTINGS, QUALITY_TIER_CONFIG } from '@shared/types/coreflow.types';

/**
 * Default enhancement settings for when none are provided
 */
const DEFAULT_ENHANCEMENT = DEFAULT_ENHANCEMENT_SETTINGS;

/**
 * Context for building model inputs
 */
export interface IModelInputContext {
  imageDataUrl: string;
  scale: number;
  enhance: boolean;
  enhanceFaces: boolean;
  preserveText: boolean;
  enhancementSettings: IEnhancementSettings;
  customPrompt?: string;
  tierPrompt?: string;
  tierPromptOverride?: boolean;
  nanoBananaProConfig?: INanoBananaProConfig;
  /** Original image width in pixels (decoded from image data) */
  originalWidth?: number;
  /** Original image height in pixels (decoded from image data) */
  originalHeight?: number;
}

/**
 * Base interface for model input builders
 */
export interface IModelInputBuilder<T = unknown> {
  /**
   * The model ID this builder handles
   */
  readonly modelId: string;

  /**
   * Build the input for this model
   *
   * @param context - The build context
   * @returns The model-specific input
   */
  build(context: IModelInputContext): T;
}

/**
 * Model input type union
 */
export type IModelInput =
  | IRealEsrganInput
  | IRealEsrganLargeInput
  | IGfpganInput
  | IClarityUpscalerInput
  | IFluxKontextInput
  | IFlux2ProInput
  | INanoBananaInput
  | INanoBananaProInput
  | IQwenImageEditInput
  | ISeedreamInput
  | IRealEsrganAnimeInput
  | IPImageEditInput
  | IFluxKontextFastInput
  | IClarityProUpscalerInput
  | IRecraftCrispUpscaleInput
  | IRecraftVectorizeInput
  | INanoBanana2Input;

/**
 * Real-ESRGAN input
 */
export interface IRealEsrganInput {
  image: string;
  scale: 2 | 4;
  face_enhance: boolean;
}

/**
 * Real-ESRGAN Large input (unguarded build used for oversized Quick requests)
 */
export interface IRealEsrganLargeInput {
  image: string;
  upscale: 2 | 4;
}

/**
 * GFPGAN input
 */
export interface IGfpganInput {
  img: string;
  scale: 2 | 4;
  version: 'v1.2' | 'v1.3' | 'v1.4' | 'RestoreFormer';
}

/**
 * Clarity Upscaler input
 */
export interface IClarityUpscalerInput {
  image: string;
  prompt: string;
  scale_factor: number;
  output_format: string;
}

/**
 * Flux Kontext Pro input
 */
export interface IFluxKontextInput {
  prompt: string;
  input_image: string;
  aspect_ratio: string;
  output_format: string;
}

/**
 * Flux-2-Pro input
 */
export interface IFlux2ProInput {
  prompt: string;
  input_images: string[];
  aspect_ratio: string;
  output_format: string;
  safety_tolerance: number;
  prompt_upsampling: boolean;
}

/**
 * Nano Banana input
 * Based on the Replicate google/nano-banana API schema.
 */
export interface INanoBananaInput {
  prompt: string;
  image_input: string[];
  aspect_ratio: string;
  output_format: string;
}

/**
 * Nano Banana Pro input
 */
export interface INanoBananaProInput {
  prompt: string;
  image_input: string[];
  aspect_ratio: string;
  resolution: '1K' | '2K' | '4K' | '8K';
  output_format: string;
}

/**
 * Nano Banana 2 input
 */
export interface INanoBanana2Input {
  prompt: string;
  image_input: string[];
  aspect_ratio: string;
  resolution: '1K' | '2K' | '4K';
  output_format: string;
}

/**
 * Qwen Image Edit input
 */
export interface IQwenImageEditInput {
  prompt: string;
  image: string[];
  aspect_ratio: string;
  output_format: string;
  output_quality: number;
  go_fast: boolean;
}

/**
 * Seedream input
 *
 * API supports:
 * - size: '2K' (2048px), '4K' (4096px), or 'custom' for specific dimensions
 * - width/height: Only used when size='custom' (range: 1024-4096px)
 * - aspect_ratio: 'match_input_image' preserves original proportions
 */
export interface ISeedreamInput {
  prompt: string;
  image_input: string[];
  size: '2K' | '3K';
  aspect_ratio?: string;
  output_format: 'png' | 'jpeg';
}

/**
 * Real-ESRGAN Anime input
 */
export interface IRealEsrganAnimeInput {
  img: string;
  scale: 2 | 4;
  version: string;
  face_enhance: boolean;
}

/**
 * P-Image-Edit input
 */
export interface IPImageEditInput {
  prompt: string;
  images: string[];
  aspect_ratio: string;
  turbo: boolean;
}

/**
 * Flux-Kontext-Fast input
 * Ultra fast flux kontext endpoint for image editing
 * Based on Replicate API schema for prunaai/flux-kontext-fast
 */
export interface IFluxKontextFastInput {
  prompt: string;
  img_cond_path: string;
  guidance?: number;
  speed_mode?: string;
  image_size?: number;
  aspect_ratio?: string;
  output_format?: string;
  output_quality?: number;
  num_inference_steps?: number;
}

/**
 * Clarity Pro Upscaler input
 * Based on Replicate API schema for philz1337x/clarity-pro-upscaler
 */
export interface IClarityProUpscalerInput {
  image: string;
  scale_factor: number;
  creativity: number;
  output_format: string;
}

/**
 * Recraft Crisp Upscale input
 * Based on Replicate API schema for recraft-ai/recraft-crisp-upscale
 */
export interface IRecraftCrispUpscaleInput {
  image: string;
}

/** Recraft Vectorize input (recraft-ai/recraft-vectorize) */
export interface IRecraftVectorizeInput {
  image: string;
}

/**
 * Create model input context from upscale input
 */
export function createModelInputContext(input: IUpscaleInput): IModelInputContext {
  const { imageData, mimeType, config } = input;
  const { scale, additionalOptions, nanoBananaProConfig } = config;
  const { enhance, enhanceFaces, preserveText, enhancement, customInstructions } =
    additionalOptions;

  // Preserve provider-fetchable HTTPS references from direct storage uploads;
  // only raw base64 payloads need a data URL wrapper.
  let imageDataUrl = imageData;
  if (!imageData.startsWith('data:') && !/^https:\/\//i.test(imageData)) {
    imageDataUrl = `data:${mimeType || 'image/jpeg'};base64,${imageData}`;
  }

  // Storage-backed inputs are URLs, so use the dimensions already decoded from
  // their bounded validation prefix instead of trying to decode the URL as base64.
  const dimensions =
    typeof input.originalWidth === 'number' && typeof input.originalHeight === 'number'
      ? { width: input.originalWidth, height: input.originalHeight }
      : decodeImageDimensions(imageDataUrl);

  // Look up tier-specific custom prompt (intermediate priority between user instructions and model default)
  const tierConfig = QUALITY_TIER_CONFIG[config.qualityTier];
  const tierPrompt = tierConfig?.customPrompt;
  const tierPromptOverride = tierConfig?.genericPromptOverride;

  return {
    imageDataUrl,
    scale,
    enhance: enhance ?? false,
    enhanceFaces: enhanceFaces ?? false,
    preserveText: preserveText ?? false,
    enhancementSettings: enhancement ?? DEFAULT_ENHANCEMENT,
    customPrompt: customInstructions,
    tierPrompt,
    tierPromptOverride,
    nanoBananaProConfig,
    originalWidth: dimensions?.width,
    originalHeight: dimensions?.height,
  };
}
