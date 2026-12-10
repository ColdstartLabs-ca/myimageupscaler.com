import { buildPrompt } from '../../utils/prompt.builder';
import type { IModelInputContext } from '../model-input.types';
import type { INanoBananaProInput } from '../model-input.types';
import { BaseModelInputBuilder } from './base-model.builder';
import { resolveEffectiveResolution } from '@shared/config/subscription.utils';

/**
 * Ultra (internal ID nano-banana-pro) Model Input Builder - runs google/nano-banana-3
 *
 * Premium upscale model with resolution presets (1K/2K/4K/8K)
 * Uses resolution-based output, not true pixel multiplication.
 * 8K is always jpg: an 8K PNG can pass 100 MB, too large for the Worker and downloads.
 */
export class NanoBananaProBuilder extends BaseModelInputBuilder<INanoBananaProInput> {
  readonly modelId = 'nano-banana-pro';

  build(context: IModelInputContext): INanoBananaProInput {
    const { imageDataUrl, scale, nanoBananaProConfig } = context;

    // Build prompt using centralized prompt builder
    const prompt = buildPrompt(this.modelId, context);

    // Use config resolution if provided, otherwise map from scale
    const resolution = resolveEffectiveResolution(
      this.modelId,
      scale,
      nanoBananaProConfig?.resolution
    );

    if (!resolution) {
      throw new Error(`Unable to resolve output resolution for ${this.modelId}`);
    }

    return {
      prompt,
      image_input: [imageDataUrl],
      aspect_ratio: nanoBananaProConfig?.aspectRatio || 'match_input_image',
      resolution: resolution as INanoBananaProInput['resolution'],
      output_format: resolution === '8K' ? 'jpg' : nanoBananaProConfig?.outputFormat || 'png',
    };
  }
}
