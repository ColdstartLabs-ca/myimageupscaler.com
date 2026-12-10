import { BaseModelInputBuilder } from './base-model.builder';
import type { IModelInputContext } from '../model-input.types';
import type { IRecraftVectorizeInput } from '../model-input.types';

/**
 * Builder for Recraft Vectorize (image to SVG)
 *
 * Replicate model: recraft-ai/recraft-vectorize
 * Inputs: image (PNG/JPG/WEBP, up to 5 MB / 16 MP). Output: an SVG file URL.
 */
export class RecraftVectorizeBuilder extends BaseModelInputBuilder<IRecraftVectorizeInput> {
  readonly modelId = 'recraft-vectorize';

  build(context: IModelInputContext): IRecraftVectorizeInput {
    return { image: context.imageDataUrl };
  }
}
