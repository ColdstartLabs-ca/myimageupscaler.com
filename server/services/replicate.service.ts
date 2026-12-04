import {
  isGpuContentionError,
  isGenericReplicateRetryableError,
  withRetry,
} from '@server/utils/retry';
import { serverEnv } from '@shared/config/env';
import { serializeError } from '@shared/utils/errors';
import type { IUpscaleInput } from '@shared/validation/upscale.schema';
import Replicate from 'replicate';
import { calculateCreditCost } from './image-generation.service';
import type {
  IImageProcessor,
  IImageProcessorResult,
  IProcessImageOptions,
} from './image-processor.interface';
import { ModelRegistry } from './model-registry';

// Refactored utilities
import {
  buildModelInput,
  modelInputBuilderOrchestrator,
  type IModelInput,
} from './replicate/builders';
import { creditManager } from './replicate/utils/credit-manager';
import { getEmailLifecycleService } from '@server/services/email-lifecycle.service';
import { replicateErrorMapper } from './replicate/utils/error-mapper';
import { ReplicateError } from './replicate/utils/error-mapper';
import { parseReplicateResponse } from './replicate/utils/output-parser';
import {
  recordProcessingCostTelemetry,
  type IProcessingAttemptAttribution,
} from './cost-telemetry.service';
import { bindReservationToWorkerRay } from './reservation-worker-binding';
import {
  getScalePreservingFallbackCandidates,
  isScalePreservingRecoveryEligible,
} from './scale-preserving-model';

const QUICK_PROCESSING_DEADLINE_MS = 120_000;
const QUICK_PRIMARY_MODEL_ID = 'real-esrgan';
const QUICK_RECOVERY_MODEL_ID = 'real-esrgan-large';
const QUICK_RECOVERY_ESTIMATED_TIME_MS = 21_000;

type IReplicateProcessImageOptions = IProcessImageOptions & {
  /** Used by async callers and tests to share the route's absolute deadline. */
  deadlineAt?: number;
};

type IReplicateAttempt = IProcessingAttemptAttribution;

type IReplicateCallResult = {
  imageUrl: string;
  mimeType: string;
  expiresAt: number;
  actualModelId: string;
};

/**
 * Re-export ReplicateError for backward compatibility
 */
export { ReplicateError } from './replicate/utils/error-mapper';

function isMeaningfulImageReference(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  const normalized = value.trim();
  if (!normalized || normalized === 'null' || normalized === 'undefined') {
    return false;
  }

  if (!normalized.startsWith('data:')) {
    return true;
  }

  const separatorIndex = normalized.indexOf(',');
  if (separatorIndex === -1) {
    return false;
  }

  const payload = normalized.slice(separatorIndex + 1).trim();
  return Boolean(payload && payload !== 'null' && payload !== 'undefined');
}

/**
 * Service for image upscaling via Replicate
 *
 * Refactored to follow SOLID principles:
 * - Single Responsibility: Delegates to specialized utilities
 * - Open/Closed: Extensible through model builders
 * - Dependency Inversion: Depends on abstractions
 *
 * Cost: ~$0.0017/image on T4 GPU
 * Speed: ~1-2 seconds per image
 */

/**
 * Build a per-request retry decision.
 *
 * Rate limits and transient blips fail fast, so they keep the full retry
 * budget. A GPU-contention attempt burns ~16s median of provider time before
 * it dies, so only one retry fits inside the route's 2-minute processing
 * budget - a second would surface as a timeout instead of a clear error.
 *
 * The counter is per request: each call gets its own contention budget.
 */
export function createReplicateRetryPolicy(maxContentionRetries = 1): (message: string) => boolean {
  let contentionRetries = 0;

  return (message: string): boolean => {
    if (isGpuContentionError(message)) {
      contentionRetries += 1;
      return contentionRetries <= maxContentionRetries;
    }

    return isGenericReplicateRetryableError(message);
  };
}

export class ReplicateService implements IImageProcessor {
  public readonly providerName = 'Replicate';
  private replicate: Replicate;
  private modelVersion: string;
  private modelId: string;

  constructor(modelId: string = 'real-esrgan') {
    const apiToken = serverEnv.REPLICATE_API_TOKEN;
    if (!apiToken) {
      throw new Error('REPLICATE_API_TOKEN is not configured');
    }

    this.replicate = new Replicate({
      auth: apiToken,
      // SDK 1.x turns output URLs into FileOutput streams by default. Creating
      // one eagerly fetches the generated image and queues every chunk even
      // though this service only reads the URL, exhausting the Worker heap for
      // large outputs. Keep outputs as provider URLs instead.
      useFileOutput: false,
    });
    this.modelVersion = serverEnv.REPLICATE_MODEL_VERSION;
    this.modelId = modelId;
  }

  /**
   * Check if Replicate supports the given processing mode
   */
  supportsMode(mode: string): boolean {
    return ['upscale', 'both'].includes(mode);
  }

  /**
   * Process an image upscale request via Replicate
   */
  async processImage(
    userId: string,
    input: IUpscaleInput,
    options?: IReplicateProcessImageOptions
  ): Promise<IImageProcessorResult> {
    const creditCost = options?.creditCost ?? calculateCreditCost(input.config);

    // Reject malformed image payloads before any credit-consuming operation.
    this.ensureInputImageDataPresent(input);
    this.ensureQuickFaceRequestIsReselected(input);

    const deadlineAt = this.getProcessingDeadlineAt(options);
    const attempts: IReplicateAttempt[] | undefined = options?.costAttribution ? [] : undefined;

    // Step 1: Deduct credits atomically using CreditManager
    const deduction = await creditManager.deductCredits(
      userId,
      creditCost,
      this.providerName,
      options?.reservationJobId
    );
    await bindReservationToWorkerRay(userId, deduction.jobId, options?.workerRayId);
    options?.onCreditsDeducted?.(deduction);

    try {
      // Step 2: Call Replicate API
      const result = await this.callReplicate(
        input,
        deadlineAt,
        attempts,
        options?.costAttribution?.providerCostUsd,
        options?.signal
      );
      await this.recordLifecycleActivation(userId);
      if (options?.costAttribution) {
        await recordProcessingCostTelemetry({
          userId,
          jobId: this.getProviderJobId(attempts, deduction.jobId),
          outputImagePath: result.imageUrl,
          attribution: {
            ...options.costAttribution,
            modelId: result.actualModelId,
            providerCostUsd: this.getTotalProviderCost(attempts, options.costAttribution),
            attempts,
          },
        });
      }

      const { actualModelId, ...providerResult } = result;
      return {
        ...providerResult,
        creditsRemaining: deduction.newBalance,
        ...(options?.costAttribution
          ? {
              actualModelId,
              providerAttemptCount: attempts?.length ?? 0,
              actualProviderCostUsd: this.getTotalProviderCost(attempts, options.costAttribution),
            }
          : {}),
      };
    } catch (error) {
      if (options?.costAttribution && attempts && attempts.length > 0) {
        const failure = replicateErrorMapper.mapError(error);
        await recordProcessingCostTelemetry({
          userId,
          jobId: this.getProviderJobId(attempts, deduction.jobId),
          status: 'failed',
          failureReason: failure.code,
          attribution: {
            ...options.costAttribution,
            modelId: attempts[attempts.length - 1]?.modelId ?? this.modelId,
            providerCostUsd: this.getTotalProviderCost(attempts, options.costAttribution),
            creditsCharged: 0,
            quotedCredits: options.costAttribution.creditsCharged,
            attempts,
          },
        });
      }

      // Step 3: Refund on failure
      await creditManager.refundReservation(
        userId,
        deduction,
        'Credit refund for failed Replicate processing'
      );
      throw error;
    }
  }

  private async recordLifecycleActivation(userId: string): Promise<void> {
    try {
      const lifecycleService = getEmailLifecycleService();
      await lifecycleService.cancelPendingForUser(userId, 'user_processed_image', [
        'signup-no-upload-2h',
        'signup-no-upload-24h',
        'signup-no-upload-3d-blog',
        'winback-never-uploaded-14d',
      ]);
      await lifecycleService.queueFirstResultFollowup(userId);
    } catch (error) {
      console.error('Failed to record lifecycle activation:', error);
    }
  }

  /**
   * Get the model version for a given model ID from the registry
   */
  private getModelVersionForId(modelId: string): string {
    const registry = ModelRegistry.getInstance();
    const model = registry.getModel(modelId);

    if (model && model.modelVersion) {
      return model.modelVersion;
    }

    return this.modelVersion;
  }

  /**
   * Build model input for testing purposes
   *
   * Exposes the builder system for testing while keeping the main implementation private
   *
   * @param modelId - The model ID
   * @param imageDataUrl - The image data URL
   * @param input - The upscale input
   * @returns The model-specific input
   */
  public buildModelInputForTest(
    modelId: string,
    imageDataUrl: string,
    input: IUpscaleInput
  ): IModelInput {
    const inputWithUrl = {
      ...input,
      imageData: imageDataUrl,
    };
    return buildModelInput(modelId, inputWithUrl);
  }

  /**
   * Build model input using the orchestrator (private method)
   *
   * This is now a simple delegation to the builder system
   */
  private buildModelInput(
    modelId: string,
    imageDataUrl: string,
    input: IUpscaleInput
  ): IModelInput {
    // For image URL consistency, ensure we use the passed imageDataUrl
    const inputWithUrl = {
      ...input,
      imageData: imageDataUrl,
    };
    return buildModelInput(modelId, inputWithUrl);
  }

  private extractImageReferences(replicateInput: IModelInput): unknown[] {
    const fields = [
      'image',
      'img',
      'input_image',
      'img_cond_path',
      'input_images',
      'image_input',
      'images',
    ] as const;
    const inputRecord = replicateInput as Partial<Record<(typeof fields)[number], unknown>>;

    return fields.flatMap(field => {
      const value = inputRecord[field];
      if (typeof value === 'undefined') {
        return [];
      }

      return Array.isArray(value) ? value : [value];
    });
  }

  private ensureImageInputPresent(replicateInput: IModelInput): void {
    const hasValidImageReference = this.extractImageReferences(replicateInput).some(
      isMeaningfulImageReference
    );

    if (!hasValidImageReference) {
      throw new ReplicateError(
        'Image input is missing or empty before the Replicate call.',
        'INVALID_INPUT'
      );
    }
  }

  private ensureInputImageDataPresent(input: IUpscaleInput): void {
    if (!isMeaningfulImageReference(input.imageData)) {
      throw new ReplicateError(
        'Image input is missing or empty before the Replicate call.',
        'INVALID_INPUT'
      );
    }
  }

  private ensureQuickFaceRequestIsReselected(input: IUpscaleInput): void {
    if (this.modelId !== QUICK_PRIMARY_MODEL_ID) {
      return;
    }

    if (input.config.additionalOptions?.enhanceFaces !== true) {
      return;
    }

    throw new ReplicateError(
      'Quick face enhancement has changed. Select a paid face enhancement tier and resubmit.',
      'FACE_ENHANCEMENT_RESELECT_REQUIRED'
    );
  }

  private getProcessingDeadlineAt(options?: IReplicateProcessImageOptions): number | undefined {
    if (options?.deadlineAt !== undefined) {
      return options.deadlineAt;
    }

    if (this.modelId === QUICK_PRIMARY_MODEL_ID || this.modelId === QUICK_RECOVERY_MODEL_ID) {
      return Date.now() + QUICK_PROCESSING_DEADLINE_MS;
    }

    return undefined;
  }

  /**
   * Call the Replicate model (supports multiple models from registry)
   */
  private async callReplicate(
    input: IUpscaleInput,
    deadlineAt?: number,
    attempts?: IReplicateAttempt[],
    quotedProviderCostUsd?: number,
    signal?: AbortSignal
  ): Promise<IReplicateCallResult> {
    // Prepare image data - ensure it's a data URL
    this.ensureInputImageDataPresent(input);

    let imageDataUrl = input.imageData!.trim();
    if (!imageDataUrl.startsWith('data:') && !/^https:\/\//i.test(imageDataUrl)) {
      const mimeType = input.mimeType || 'image/jpeg';
      imageDataUrl = `data:${mimeType};base64,${imageDataUrl}`;
    }

    // Use the instance's modelId
    const selectedModel = this.modelId;
    const isQuickPrimary = selectedModel === QUICK_PRIMARY_MODEL_ID;
    const isDirectQuickFallback = selectedModel === QUICK_RECOVERY_MODEL_ID;
    const recoveryModelId = this.getAvailableRecoveryModel(
      isScalePreservingRecoveryEligible({
        modelId: selectedModel,
        width: input.originalWidth,
        height: input.originalHeight,
        scale: input.config.scale,
        qualityTier: input.config.qualityTier,
        enhanceFaces: input.config.additionalOptions?.enhanceFaces,
      })
    );

    // Quick OOMs are handled by the alternate model. Direct cjwbw calls also
    // get one inference only. Other models retain the previous same-model OOM
    // retry policy.
    const shouldRetryReplicateError = createReplicateRetryPolicy(
      isQuickPrimary || isDirectQuickFallback ? 0 : 1
    );

    try {
      return await this.runReplicateModel(
        selectedModel,
        imageDataUrl,
        input,
        shouldRetryReplicateError,
        deadlineAt,
        isQuickPrimary || isDirectQuickFallback ? 0 : undefined,
        attempts,
        quotedProviderCostUsd,
        signal
      );
    } catch (error) {
      const isEligibleOom =
        recoveryModelId !== undefined && isGpuContentionError(serializeError(error));

      if (!isEligibleOom) {
        throw replicateErrorMapper.mapError(error);
      }

      if (!this.hasRecoveryTime(recoveryModelId, deadlineAt)) {
        throw new ReplicateError(
          'Processing timed out before the Quick recovery could start. Please try again.',
          'TIMEOUT'
        );
      }

      try {
        // The alternate is deliberately invoked with zero retries. It is the
        // only second inference and receives the original source reference.
        return await this.runReplicateModel(
          recoveryModelId,
          imageDataUrl,
          input,
          createReplicateRetryPolicy(0),
          deadlineAt,
          0,
          attempts,
          undefined,
          signal
        );
      } catch (fallbackError) {
        throw replicateErrorMapper.mapError(fallbackError);
      }
    }
  }

  private async runReplicateModel(
    modelId: string,
    imageDataUrl: string,
    input: IUpscaleInput,
    shouldRetryReplicateError: (message: string) => boolean,
    deadlineAt?: number,
    maxRetries?: number,
    attempts?: IReplicateAttempt[],
    quotedProviderCostUsd?: number,
    signal?: AbortSignal
  ): Promise<IReplicateCallResult> {
    const modelVersion =
      modelId !== 'auto' ? this.getModelVersionForId(modelId) : this.modelVersion;
    const replicateInput = this.buildModelInput(modelId, imageDataUrl, input);
    this.ensureImageInputPresent(replicateInput);

    const assertWithinProviderDeadline = (): void => {
      if (signal?.aborted || (deadlineAt !== undefined && Date.now() >= deadlineAt)) {
        throw new ReplicateError(
          'Image processing timed out before the provider call could finish.',
          'TIMEOUT'
        );
      }
    };

    try {
      return await withRetry(
        async () => {
          assertWithinProviderDeadline();

          const attempt: IReplicateAttempt | undefined = attempts
            ? {
                modelId,
                modelVersion,
                status: 'failed',
                providerCostUsd: this.getAttemptProviderCost(modelId, quotedProviderCostUsd),
              }
            : undefined;
          if (attempts && attempt) {
            attempts.push(attempt);
          }

          try {
            const runOptions = {
              input: replicateInput,
              ...(signal ? { signal } : {}),
            };
            const output = attempts
              ? await this.replicate.run(
                  modelVersion as `${string}/${string}:${string}`,
                  runOptions,
                  prediction => {
                    if (attempt && typeof prediction?.id === 'string') {
                      attempt.predictionId = prediction.id;
                    }
                  }
                )
              : await this.replicate.run(
                  modelVersion as `${string}/${string}:${string}`,
                  runOptions
                );

            assertWithinProviderDeadline();
            const parsed = parseReplicateResponse(output);
            if (attempt) {
              attempt.status = 'succeeded';
            }
            return { ...parsed, actualModelId: modelId };
          } catch (error) {
            if (attempt) {
              attempt.failureCode = replicateErrorMapper.mapError(error).code;
            }
            throw error;
          }
        },
        {
          ...(maxRetries === undefined ? {} : { maxRetries }),
          ...(deadlineAt === undefined ? {} : { deadlineAt }),
          shouldRetry: err => shouldRetryReplicateError(serializeError(err)),
          onRetry: (attempt, delayMs, err) => {
            console.log(
              `[Replicate] Retrying in ${delayMs}ms (attempt ${attempt}/3): ${serializeError(err)}`
            );
          },
        }
      );
    } catch (error) {
      if (signal?.aborted || (deadlineAt !== undefined && Date.now() >= deadlineAt)) {
        throw new ReplicateError(
          'Image processing timed out before the provider call could finish.',
          'TIMEOUT'
        );
      }
      throw error;
    }
  }

  private getAttemptProviderCost(modelId: string, quotedProviderCostUsd?: number): number {
    if (quotedProviderCostUsd !== undefined) {
      return quotedProviderCostUsd;
    }

    return ModelRegistry.getInstance().getModel(modelId)?.costPerRun ?? 0;
  }

  private getTotalProviderCost(
    attempts: readonly IReplicateAttempt[] | undefined,
    fallbackAttribution: { providerCostUsd: number }
  ): number {
    if (!attempts || attempts.length === 0) {
      return fallbackAttribution.providerCostUsd;
    }

    return Number(
      attempts.reduce((total, attempt) => total + attempt.providerCostUsd, 0).toFixed(6)
    );
  }

  private getProviderJobId(
    attempts: readonly IReplicateAttempt[] | undefined,
    fallbackJobId: string
  ): string {
    return (
      attempts
        ?.slice()
        .reverse()
        .find(attempt => attempt.predictionId)?.predictionId ?? fallbackJobId
    );
  }

  private getAvailableRecoveryModel(isEligible: boolean): string | undefined {
    if (!isEligible) {
      return undefined;
    }

    // Keep the alternate set bounded to the single registered cjwbw model.
    const recoveryModelId = getScalePreservingFallbackCandidates(false)[0];
    if (recoveryModelId !== QUICK_RECOVERY_MODEL_ID) {
      return undefined;
    }

    const model = ModelRegistry.getInstance().getModel(recoveryModelId);
    if (!model?.isEnabled || !model.modelVersion) {
      return undefined;
    }

    return modelInputBuilderOrchestrator.hasBuilder(recoveryModelId) ? recoveryModelId : undefined;
  }

  private hasRecoveryTime(modelId: string, deadlineAt?: number): boolean {
    if (deadlineAt === undefined) {
      return true;
    }

    const estimatedTime =
      ModelRegistry.getInstance().getModel(modelId)?.processingTimeMs ??
      QUICK_RECOVERY_ESTIMATED_TIME_MS;
    return Date.now() + estimatedTime < deadlineAt;
  }
}

// Export factory function for model-specific instances
export function createReplicateService(modelId: string): ReplicateService {
  return new ReplicateService(modelId);
}

// Export singleton for backward compatibility (default model)
let replicateServiceInstance: ReplicateService | null = null;

export function getReplicateService(): ReplicateService {
  if (!replicateServiceInstance) {
    replicateServiceInstance = new ReplicateService();
  }
  return replicateServiceInstance;
}
