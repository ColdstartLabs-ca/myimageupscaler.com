import { getCloudflareContext } from '@opennextjs/cloudflare';
import { randomBytes, createHash } from 'node:crypto';
import type { IUpscaleResponse, ModelId, QualityTier } from '@/shared/types/coreflow.types';
import {
  BoundedJsonBodyTooLargeError,
  readBoundedJsonBody,
} from '@server/http/read-bounded-json-body';
import { trackServerEvent } from '@server/analytics';
import { writeProcessingJob } from '@server/cloudflare/processing-jobs';
import { readConfiguredUpscaleAccount } from '@server/cloudflare/upscale-account';
import { parseGa4CookieContext } from '@shared/analytics/ga4-cookie-context';
import { normalizeCoreEventProperties } from '@server/analytics/core-event-contract';
import { createLogger } from '@server/monitoring/logger';
import { upscaleRateLimit } from '@server/rateLimit';
import { batchLimitCheck } from '@server/services/batch-limit.service';
import { AsyncUpscaleError, asyncUpscaleService } from '@server/services/async-upscale.service';
import { ensureAntiFreeloaderProfile } from '@server/services/anti-freeloader.service';
import {
  AIGenerationError,
  InsufficientCreditsError,
} from '@server/services/image-generation.service';
import { ImageProcessorFactory } from '@server/services/image-processor.factory';
import type { ICreditDeduction } from '@server/services/image-processor.interface';
import { LLMImageAnalyzer } from '@server/services/llm-image-analyzer';
import {
  getAutoEligibleModels,
  isAutoModelCompatible,
  resolveAutoModel,
} from '@server/services/auto-model-selection';
import { ModelRegistry } from '@server/services/model-registry';
import type { SubscriptionTier } from '@server/services/model-registry.types';
import { providerHealthService } from '@server/services/provider-health.service';
import { resolveUpscaleInput } from '@server/services/upscale-input-storage.service';
import { ReplicateError } from '@server/services/replicate.service';
import {
  getScalePreservingFallbackCandidates,
  resolveScalePreservingModel,
} from '@server/services/scale-preserving-model';
import { creditManager } from '@server/services/replicate/utils/credit-manager';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { serverEnv, isProduction } from '@shared/config/env';
import { MODEL_COSTS } from '@shared/config/model-costs.config';
import {
  FACE_ENHANCEMENT_MODEL_ID,
  evaluateFaceEnhancementPolicy,
  getFaceEnhancementEntitlement,
  validateClarityProDimensions,
} from '@shared/config/face-enhancement-policy';
import {
  calculateFinalProviderAwareCredits,
  calculateProviderAwareCredits,
  getModelForTier,
  modelIdToTier,
  resolveEffectiveResolution,
} from '@shared/config/subscription.utils';
import { isAccountSetupPending, isFreeleaderBlocked } from '@/lib/anti-freeloader/check-freeloader';
import { ErrorCodes, createErrorResponse } from '@shared/utils/errors';
import {
  decodeImageDimensions,
  getMaxPixelsForModel,
  getScaleAwareMaxInputPixelsForModel,
  IMAGE_VALIDATION,
  upscaleSchema,
  validateImageDimensions,
  validateMagicBytes,
} from '@shared/validation/upscale.schema';
import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';

// Delay between AI analysis and image processing to avoid Replicate rate limits
// Replicate enforces 1 req/sec for low-credit accounts, with ~30s reset on 429
const RATE_LIMIT_DELAY_MS = 5000;
const TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE =
  'Image processing is temporarily unavailable due to a provider issue. Your credits have not been charged. Please try again shortly or contact our support team.';

function getSafeReplicateClientMessage(code: string): string {
  switch (code) {
    case 'SAFETY':
      return 'Image was rejected by the safety filter. Please try a different image.';
    case 'IMAGE_TOO_LARGE':
      return 'Image is too large for processing. Please try a smaller image or lower resolution.';
    case 'INVALID_INPUT':
      return 'The image input is invalid. Please upload the image again.';
    default:
      return TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE;
  }
}

/**
 * Delay helper to avoid Replicate rate limits when using smart analysis
 */
function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizePaidTier(tier: string | null | undefined): SubscriptionTier {
  // 'starter' is an alias for 'hobby' (the lowest paid tier)
  if (tier === 'starter' || tier === 'hobby' || tier === 'pro' || tier === 'business') {
    return tier === 'starter' ? 'hobby' : tier;
  }
  return 'hobby';
}

function isHttpsProviderOutput(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;

  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function trackCreditWallShown(
  userId: string,
  requiredCredits: number,
  currentBalance: number
): Promise<void> {
  await trackServerEvent(
    'credit_wall_shown',
    {
      source: 'server_402',
      requiredCredits,
      currentBalance,
      deficit: Math.max(0, requiredCredits - currentBalance),
    },
    { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
  );
}

/**
 * Directly call LLM analyzer for image analysis
 * Returns AI analysis result with tier and enhancement suggestions
 */
async function analyzeImageForProcessing(
  imageReference: string,
  options: {
    suggestTier: boolean;
    userTier: SubscriptionTier;
    scale: 2 | 4 | 8;
    mimeType?: string;
  }
): Promise<{
  recommendedModel?: ModelId;
  recommendedTier?: QualityTier;
  suggestedEnhancements: {
    enhanceFaces: boolean;
    preserveText: boolean;
    enhance: boolean;
  };
  enhancementPrompt?: string;
}> {
  try {
    // Get eligible models based on user's subscription tier
    const modelRegistry = ModelRegistry.getInstance();
    let eligibleModels = modelRegistry.getModelsByTier(options.userTier);

    // Keep the analyzer's candidate list compatible with the route's scale
    // validation. This prevents Auto 8x from recommending a 2x/4x model.
    eligibleModels = getAutoEligibleModels(eligibleModels, options.scale);
    const eligibleModelIds = eligibleModels.map(m => m.id as ModelId);
    const fallbackModelId = eligibleModelIds[0];

    if (eligibleModelIds.length === 0) {
      // Fallback if no eligible models
      return {
        recommendedModel: undefined,
        recommendedTier: undefined,
        suggestedEnhancements: {
          enhanceFaces: false,
          preserveText: false,
          enhance: false,
        },
      };
    }

    const mimeType = options.mimeType || 'image/jpeg';

    // Call LLM analyzer directly
    // When suggestTier is false, the AI only provides enhancement suggestions (no model recommendation)
    const llmAnalyzer = new LLMImageAnalyzer();
    const analysisResult = await llmAnalyzer.analyze(
      imageReference,
      mimeType,
      eligibleModelIds,
      options.suggestTier
    );

    // Preserve the exact eligible recommendation. Some model IDs intentionally
    // share a tier, so the tier alone is not sufficient to select the provider.
    const recommendedModel =
      options.suggestTier && eligibleModelIds.includes(analysisResult.recommendedModel)
        ? analysisResult.recommendedModel
        : options.suggestTier
          ? fallbackModelId
          : undefined;

    // Keep the tier as the safe fallback/access classification. The exact model
    // is selected separately below when the analyzer provided one.
    const recommendedTier = options.suggestTier
      ? modelIdToTier(recommendedModel ?? eligibleModelIds[0] ?? 'real-esrgan')
      : undefined;

    // Determine suggested enhancements from analysis issues
    const hasFaces = analysisResult.issues.some(i => i.type === 'faces');
    const hasText = analysisResult.issues.some(i => i.type === 'text' && i.severity !== 'low');
    const hasDamageOrNoise = analysisResult.issues.some(
      i => (i.type === 'damage' || i.type === 'noise' || i.type === 'blur') && i.severity !== 'low'
    );

    return {
      recommendedModel,
      recommendedTier,
      suggestedEnhancements: {
        enhanceFaces: hasFaces,
        preserveText: hasText,
        enhance: hasDamageOrNoise,
      },
      enhancementPrompt: analysisResult.enhancementPrompt,
    };
  } catch (error) {
    console.error('[analyzeImageForProcessing] LLM analysis failed:', error);
    // If analysis fails, return defaults
    return {
      suggestedEnhancements: {
        enhanceFaces: false,
        preserveText: false,
        enhance: false,
      },
    };
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const logger = createLogger(req, 'upscale-api');
  const startTime = Date.now();
  let creditCost = 1; // Default, will be updated after validation
  let effectiveTotalCredits: number | undefined;
  let isPaidUser = false;
  let userId: string | undefined;
  let requestedQualityTier: QualityTier | undefined;
  let requestedScale: 2 | 4 | 8 | undefined;
  let resolvedTier: QualityTier | undefined;
  let resolvedModelId: ModelId | undefined;
  let inputDimensions: { width: number; height: number } | null = null;
  let creditDeduction: ICreditDeduction | undefined;
  let routeRefundAttempted = false;
  let providerAttemptStarted = false;
  let batchSlotAcquired = false;
  let processingProvider: string | undefined;
  let coreTerminalEventEmitted = false;
  const requestId = req.headers.get('x-request-id') || req.headers.get('cf-ray') || undefined;
  const ga4Context = parseGa4CookieContext(req.headers.get('cookie'), serverEnv.GA_MEASUREMENT_ID);
  const ga4EventContext = {
    ...(ga4Context.gaClientId ? { gaClientId: ga4Context.gaClientId } : {}),
    ...(ga4Context.gaSessionId ? { gaSessionId: ga4Context.gaSessionId } : {}),
  };
  let creditsRefunded = false;
  let asyncHandoff = false;
  let replayError: AsyncUpscaleError | undefined;
  let latestFailure: { failureReason: string } | null = null;
  let failureRowWriteScheduled = false;
  const pendingFailureRowWrites: Array<() => Promise<void>> = [];

  const logFailure = (
    failureReason: string,
    details: Record<string, unknown> = {},
    level: 'warn' | 'error' = 'warn'
  ): void => {
    const payload = {
      failureReason,
      userId,
      requestedQualityTier,
      requestedScale,
      resolvedTier,
      resolvedModelId,
      inputWidth: inputDimensions?.width,
      inputHeight: inputDimensions?.height,
      creditCost,
      ...details,
    };

    latestFailure ??= { failureReason };
    if (userId && !failureRowWriteScheduled) {
      failureRowWriteScheduled = true;
      pendingFailureRowWrites.push(async () => {
        const failureUserId = userId;
        const failure = latestFailure;
        if (!failureUserId || !failure) return;

        try {
          await writeProcessingJob({
            user_id: failureUserId,
            status: 'failed',
            input_image_path: 'inline://redacted',
            output_image_path: null,
            credits_used: creditDeduction?.amount ?? 0,
            processing_mode: 'standard',
            error_message: failure.failureReason,
            settings: {
              request_id: requestId ?? null,
              requested_quality_tier: requestedQualityTier ?? null,
              requested_scale: requestedScale ?? null,
              resolved_tier: resolvedTier ?? null,
              resolved_model_id: resolvedModelId ?? null,
            },
            model_id: resolvedModelId ?? null,
            quality_tier: resolvedTier ?? requestedQualityTier ?? null,
            scale: requestedScale ?? null,
            credits_charged: creditsRefunded ? 0 : (creditDeduction?.amount ?? 0),
          });
        } catch (error) {
          logger.warn('Failed to record upscale failure row', {
            failureReason: failure.failureReason,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    }

    if (level === 'error') {
      logger.error('Upscale failed', payload);
      return;
    }

    logger.warn('Upscale rejected', payload);
  };

  const trackProcessingFailure = async (properties: Record<string, unknown>): Promise<void> => {
    if (!userId || coreTerminalEventEmitted) return;

    coreTerminalEventEmitted = true;
    try {
      await trackServerEvent(
        'processing_failed',
        {
          telemetrySource: 'server',
          ...normalizeCoreEventProperties('processing_failed', {
            provider: processingProvider,
            model: resolvedModelId,
            qualityTier: resolvedTier ?? requestedQualityTier,
            durationMs: Date.now() - startTime,
            requestId,
            ...properties,
          }),
        },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
      );
    } catch {
      logger.warn('Failed to track processing_failed event', {
        failureReason: 'analytics_delivery_failed',
      });
    }
  };

  const trackImageUpscaled = async (properties: Record<string, unknown>): Promise<void> => {
    if (!userId || coreTerminalEventEmitted) return;

    coreTerminalEventEmitted = true;
    try {
      await trackServerEvent(
        'image_upscaled',
        { ...normalizeCoreEventProperties('image_upscaled', properties) },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
      );
    } catch {
      logger.warn('Failed to track image_upscaled event', {
        failureReason: 'analytics_delivery_failed',
      });
    }
  };

  const refundAfterRouteFailure = async (
    failureReason: string,
    errorDetails: Record<string, unknown> = {},
    releaseBatchSlot = true
  ): Promise<void> => {
    if (!userId || routeRefundAttempted) {
      return;
    }

    routeRefundAttempted = true;
    // Every processor owns the reservation after it invokes onCreditsDeducted.
    // Route-level cleanup still releases the batch slot, but must not issue a
    // second refund while a timed-out provider call is unwinding.
    const processorOwnsRefund = providerAttemptStarted && Boolean(creditDeduction);
    const refunded = processorOwnsRefund
      ? true
      : creditDeduction
        ? await creditManager.refundReservation(
            userId,
            creditDeduction,
            `Route-level refund after upscale failure: ${failureReason}`
          )
        : true;
    creditsRefunded = refunded;
    const batchSlotReleased =
      refunded && releaseBatchSlot && batchSlotAcquired
        ? await batchLimitCheck.release(userId)
        : false;
    if (batchSlotReleased) {
      batchSlotAcquired = false;
    }

    logFailure(
      creditDeduction
        ? processorOwnsRefund
          ? 'credit_refund_owned_by_processor'
          : refunded
            ? 'credits_refunded_after_route_failure'
            : 'credit_refund_failed_after_route_failure'
        : batchSlotReleased
          ? 'batch_slot_released_before_credit_deduction'
          : 'batch_slot_release_failed_before_credit_deduction',
      {
        originalFailureReason: failureReason,
        ...(creditDeduction
          ? {
              jobId: creditDeduction.jobId,
              amount: creditDeduction.amount,
              subscriptionAmount: creditDeduction.subscriptionAmount,
              purchasedAmount: creditDeduction.purchasedAmount,
            }
          : {}),
        batchSlotReleaseRequired: releaseBatchSlot,
        batchSlotReleased,
        ...errorDetails,
      },
      refunded && (!releaseBatchSlot || !batchSlotAcquired || batchSlotReleased) ? 'warn' : 'error'
    );
  };

  try {
    // 1. Extract authenticated user ID from middleware header
    userId = req.headers.get('X-User-Id') || undefined;
    if (!userId) {
      logFailure('unauthorized_missing_user_id');
      const { body, status } = createErrorResponse(
        ErrorCodes.UNAUTHORIZED,
        'Authentication required',
        401
      );
      return NextResponse.json(body, { status });
    }

    logger.info('Processing upscale request', { userId });

    // 5. Read only bounded metadata. The reader rejects a declared oversized
    // body before acquiring a stream and counts actual bytes for streamed bodies.
    const body = await readBoundedJsonBody(req, IMAGE_VALIDATION.MAX_REQUEST_BYTES);
    const validatedInput = upscaleSchema.parse(body);
    requestedQualityTier = validatedInput.config.qualityTier;
    requestedScale = validatedInput.config.scale;

    // The Tail Worker observes this request header after a hard platform failure.
    // Bind it to the same validated reservation UUID used by credit deduction so
    // a caller cannot crash one request while refunding a different reservation.
    const tailReservationJobId = req.headers.get('x-upscale-job-id');
    if (tailReservationJobId && tailReservationJobId !== validatedInput.jobId) {
      logFailure('tail_reservation_job_id_mismatch');
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        'Invalid processing reservation correlation',
        400
      );
      return NextResponse.json(errorBody, { status });
    }

    try {
      const replay = await asyncUpscaleService.replay({ userId, request: validatedInput });
      if (replay) {
        return NextResponse.json(replay.body, { status: replay.status, headers: replay.headers });
      }
    } catch (error) {
      // An authoritative replay verdict (404 unknown job, 409 changed settings)
      // is about a job this request does not own. Return it before touching the
      // input so preflight can never delete another job's source.
      // A temporarily unavailable lookup is deferred instead: a malformed or
      // oversized image should still receive its actionable 4xx response.
      if (error instanceof AsyncUpscaleError && error.status >= 500) replayError = error;
      else throw error;
    }

    // Read the durable grant decision first. If setup commits concurrently, the
    // following profile read will see either the granted balance or remain pending.
    const cloudflareAccount = await readConfiguredUpscaleAccount(userId);
    const { data: grantDecision, error: grantDecisionError } =
      cloudflareAccount?.grant ??
      (await supabaseAdmin
        .from('free_credit_grants')
        .select('user_id')
        .eq('user_id', userId)
        .maybeSingle());

    if (grantDecisionError && !(serverEnv.ENV === 'test' && userId.startsWith('mock_user_'))) {
      logFailure('account_setup_decision_lookup_failed', {}, 'error');
      const { body, status } = createErrorResponse(
        ErrorCodes.INTERNAL_ERROR,
        'Unable to verify account setup. Please try again shortly.',
        503
      );
      return NextResponse.json(body, { status });
    }

    // 3. Get user's subscription status and tier to determine limits.
    // Also check purchased_credits_balance to grant paid model access to credit purchasers.
    const { data: rawProfile, error: profileError } =
      cloudflareAccount?.profile ??
      (await supabaseAdmin
        .from('profiles')
        .select(
          'subscription_status, subscription_tier, subscription_credits_balance, purchased_credits_balance, is_flagged_freeloader, region_tier, signup_country, created_at'
        )
        .eq('id', userId)
        .single());

    if (profileError && !(serverEnv.ENV === 'test' && userId.startsWith('mock_user_'))) {
      logFailure('account_profile_lookup_failed', {}, 'error');
      const { body, status } = createErrorResponse(
        ErrorCodes.INTERNAL_ERROR,
        'Unable to verify account setup. Please try again shortly.',
        503
      );
      return NextResponse.json(body, { status });
    }

    // In test mode, mock users don't exist in the database.
    // Build a synthetic profile so that tests don't get 402 due to missing credits.
    // Subscription info is encoded in the userId as: mock_user_{uuid}_sub_{status}_{tier}
    const effectiveRawProfile = (() => {
      if (serverEnv.ENV !== 'test') return rawProfile;
      if (rawProfile !== null) return rawProfile;
      if (!userId.startsWith('mock_user_')) return rawProfile;

      let subscriptionStatus: string | null = null;
      let subscriptionTier: string | null = null;

      const subMatch = userId.match(/_sub_([^_]+)_([^_]+)$/);
      if (subMatch) {
        subscriptionStatus = subMatch[1];
        subscriptionTier = subMatch[2];
      }

      return {
        subscription_status: subscriptionStatus,
        subscription_tier: subscriptionTier,
        // Free mock credits are promotional subscription-pool credits. They
        // remain spendable without masquerading as a paid credit purchase.
        subscription_credits_balance: 1000,
        purchased_credits_balance: 0,
        is_flagged_freeloader: false,
        region_tier: null,
        signup_country: null,
        created_at: new Date().toISOString(),
      };
    })();

    const profile = await ensureAntiFreeloaderProfile(req, userId, effectiveRawProfile, {
      persist: false,
    });

    if (isAccountSetupPending(profile, Boolean(grantDecision))) {
      logFailure('account_setup_pending');
      const { body, status } = createErrorResponse(
        ErrorCodes.ACCOUNT_SETUP_PENDING,
        'Your account setup is still completing. Please try again shortly.',
        409
      );
      return NextResponse.json(body, { status });
    }

    // Apply rate limits only after setup has reached a terminal decision.
    const { success: rateLimitOk, remaining, reset } = await upscaleRateLimit.limit(userId);
    if (!rateLimitOk) {
      logFailure('rate_limited', {
        remaining,
        resetAt: new Date(reset).toISOString(),
      });

      await trackServerEvent(
        'rate_limit_exceeded',
        {
          errorType: 'rate_limited',
          limit: 5,
          windowMs: 60000,
          retryAfter: Math.ceil((reset - Date.now()) / 1000),
        },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
      );

      const retryAfter = Math.ceil((reset - Date.now()) / 1000);
      const { body, status } = createErrorResponse(
        ErrorCodes.RATE_LIMITED,
        'Too many image processing requests. Please wait before trying again.',
        429,
        { retryAfter }
      );
      return NextResponse.json(body, {
        status,
        headers: {
          'X-RateLimit-Limit': '5',
          'X-RateLimit-Remaining': remaining.toString(),
          'X-RateLimit-Reset': new Date(reset).toISOString(),
          'Retry-After': retryAfter.toString(),
        },
      });
    }

    // 3a. Block flagged free-tier users before any credit-consuming work
    // Dev bypass: fingerprint detection fires on localhost/dev where IPs are shared,
    // so skip the block outside production to allow free-user testing.
    if (isProduction() && isFreeleaderBlocked(profile)) {
      logFailure('account_restricted_freeloader');
      return NextResponse.json(
        {
          error: {
            code: 'ACCOUNT_RESTRICTED',
            message:
              'Multiple accounts detected on your device. Upgrade to a paid plan to continue.',
          },
        },
        { status: 403 }
      );
    }

    const faceEntitlement = getFaceEnhancementEntitlement({
      subscriptionStatus: profile?.subscription_status,
      subscriptionTier: profile?.subscription_tier,
      subscriptionCreditsBalance: profile?.subscription_credits_balance,
      purchasedCreditsBalance: profile?.purchased_credits_balance,
    });
    isPaidUser = faceEntitlement.isPaidUser;
    const userTier = faceEntitlement.effectiveTier;

    const facePolicy = evaluateFaceEnhancementPolicy({
      request: {
        qualityTier: validatedInput.config.qualityTier,
        selectedModel: validatedInput.resolvedModel,
        enhanceFaces: validatedInput.config.additionalOptions.enhanceFaces,
      },
      entitlement: faceEntitlement,
    });
    if (facePolicy.faceEnhancementRequested && !facePolicy.isPaidUser) {
      logFailure('face_enhancement_requires_paid', {
        accessClass: facePolicy.accessClass,
        spendableCredits: facePolicy.spendableCredits,
      });
      await refundAfterRouteFailure('face_enhancement_requires_paid');
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.FORBIDDEN,
        'Face enhancement requires paid access. Please upgrade or choose Quick without face enhancement.',
        403,
        { requiresPaidAccess: true, faceEnhancement: true }
      );
      return NextResponse.json(errorBody, { status });
    }

    if (facePolicy.invalidModelSelection || facePolicy.requiresReselection) {
      const failureReason = facePolicy.invalidModelSelection
        ? 'invalid_face_model_selection'
        : 'face_enhancement_reselection_required';
      logFailure(failureReason, {
        accessClass: facePolicy.accessClass,
        requestedQualityTier,
      });
      await refundAfterRouteFailure(failureReason);
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        'Please select Clarity Pro or another paid face tier before processing this image.',
        400,
        {
          requiresReselection: facePolicy.requiresReselection,
          recommendedQualityTier: 'clarity-pro',
          faceEnhancement: true,
        }
      );
      return NextResponse.json(errorBody, { status });
    }

    const storedInput = await resolveUpscaleInput({
      userId,
      storagePath: validatedInput.storagePath,
      claimedMimeType: validatedInput.mimeType,
      isPaidUser,
    });
    const processingImageReference = storedInput.imageReference;
    const validationImageData = storedInput.validationImageData;
    const inputFileSizeBytes = storedInput.sizeBytes;

    // Note: User tier validation now happens in the 3-branch logic section

    // 8a. Resolve the real image format from magic bytes. The client-supplied MIME is
    // only a hint — the detected type is what we validate against and use downstream.
    const magicValidation = validateMagicBytes(validationImageData, validatedInput.mimeType);
    if (!magicValidation.valid) {
      logFailure('magic_bytes_validation_failed', {
        claimedMime: validatedInput.mimeType,
        detectedMime: magicValidation.detectedMimeType,
      });
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        magicValidation.error || 'Invalid image format',
        400
      );
      return NextResponse.json(errorBody, { status });
    }

    // 8a-ii. Enforce the allowlist against the detected format, not the claimed one.
    const detectedMimeType = magicValidation.detectedMimeType ?? validatedInput.mimeType;
    if (!(IMAGE_VALIDATION.ALLOWED_TYPES as readonly string[]).includes(detectedMimeType)) {
      logFailure('unsupported_image_format', {
        claimedMime: validatedInput.mimeType,
        detectedMime: detectedMimeType,
      });
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        `Unsupported image format: ${detectedMimeType}`,
        400
      );
      return NextResponse.json(errorBody, { status });
    }

    // Downstream consumers must see the true format, not what the browser guessed.
    const effectiveMimeType = detectedMimeType as typeof validatedInput.mimeType;

    // 8b. Decode and validate input dimensions
    inputDimensions = decodeImageDimensions(validationImageData);
    if (inputDimensions) {
      const dimValidation = validateImageDimensions(inputDimensions.width, inputDimensions.height);
      if (!dimValidation.valid) {
        logFailure('dimension_validation_failed', {
          width: inputDimensions.width,
          height: inputDimensions.height,
          validationError: dimValidation.error,
        });
        const { body: errorBody, status } = createErrorResponse(
          ErrorCodes.VALIDATION_ERROR,
          dimValidation.error || 'Image dimensions out of range',
          400
        );
        return NextResponse.json(errorBody, { status });
      }
    } else {
      // Could not decode dimensions - proceed with caution
      logger.warn('Could not decode image dimensions', {
        failureReason: 'dimensions_unreadable',
        userId,
        requestedQualityTier,
        requestedScale,
      });
    }

    // 9. Validate premium tier restrictions for free users
    const config = validatedInput.config;
    const premiumTiers = MODEL_COSTS.PREMIUM_QUALITY_TIERS as readonly QualityTier[];

    // Block free users from premium tiers
    if (!isPaidUser && config.qualityTier !== 'auto' && premiumTiers.includes(config.qualityTier)) {
      logFailure('premium_tier_requires_paid', {
        tier: config.qualityTier,
      });
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.FORBIDDEN,
        `Quality tier "${config.qualityTier}" requires a paid subscription. Please upgrade or select Quick or Face Restore tier.`,
        403
      );
      return NextResponse.json(errorBody, { status });
    }

    // Block free users from Smart AI Analysis
    if (
      !isPaidUser &&
      MODEL_COSTS.SMART_ANALYSIS_REQUIRES_PAID &&
      config.qualityTier !== 'auto' &&
      config.additionalOptions.smartAnalysis
    ) {
      logFailure('smart_analysis_requires_paid');
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.FORBIDDEN,
        'Smart AI Analysis requires a paid subscription. Please upgrade or disable this feature.',
        403
      );
      return NextResponse.json(errorBody, { status });
    }

    // Resolve the deferred replay verdict and provider health once. Deterministic
    // request, image and directly resolvable tier validation runs first so callers
    // receive actionable 4xx responses during an outage, but this gate must run
    // before any billable LLM analysis and before credit deduction.
    let processingAvailabilityResolved = false;
    const ensureProcessingAvailable = async (): Promise<NextResponse | null> => {
      if (processingAvailabilityResolved) return null;
      processingAvailabilityResolved = true;
      if (replayError) throw replayError;
      const providerAvailability = await providerHealthService.getAvailability();
      if (providerAvailability.available) return null;
      logFailure('provider_circuit_open', {
        circuitStatus: providerAvailability.status,
        retryAt: providerAvailability.retryAt?.toISOString(),
      });
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.AI_UNAVAILABLE,
        TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE,
        503,
        {
          providerUnavailable: true,
          suppressPurchaseCtas: true,
          retryAt: providerAvailability.retryAt?.toISOString(),
        }
      );
      return NextResponse.json(errorBody, { status });
    };

    // 10. New 3-branch logic for quality tier processing
    let resolvedEnhancements = config.additionalOptions;
    let didRunAIAnalysis = false;
    const modelRegistry = ModelRegistry.getInstance();

    // Analysis calls an external LLM. Never pay for it when the request is
    // already destined for a replay error or an open provider circuit.
    if (config.qualityTier === 'auto' || config.additionalOptions.smartAnalysis) {
      const unavailableBeforeAnalysis = await ensureProcessingAvailable();
      if (unavailableBeforeAnalysis) return unavailableBeforeAnalysis;
    }

    if (config.qualityTier === 'auto') {
      // Branch A: Auto tier - Always run AI analysis for tier + enhancements
      logger.info('Auto tier selected, running AI analysis', { userId });
      const analysis = await analyzeImageForProcessing(processingImageReference, {
        suggestTier: true,
        userTier: userTier || 'free',
        scale: config.scale,
        mimeType: effectiveMimeType,
      });
      const resolvedAutoModel = resolveAutoModel(
        modelRegistry.getModelsByTier(userTier || 'free'),
        config.scale,
        analysis.recommendedModel
      );
      resolvedModelId = resolvedAutoModel?.id as ModelId | undefined;
      if (!resolvedModelId) {
        logFailure('auto_model_unavailable', { requestedScale: config.scale });
        const { body: errorBody, status } = createErrorResponse(
          ErrorCodes.MODEL_NOT_SUPPORTED,
          `No model is available for Auto at ${config.scale}x scaling. Please choose a supported scale.`,
          400
        );
        return NextResponse.json(errorBody, { status });
      }
      resolvedTier = modelIdToTier(resolvedModelId);
      resolvedEnhancements = {
        ...config.additionalOptions,
        // For Auto tier, smartAnalysis is always true (inherent to auto mode)
        smartAnalysis: true,
        // Apply AI suggestions
        enhance: analysis.suggestedEnhancements.enhance || config.additionalOptions.enhance,
        // Face enhancement is an explicit paid-tier selection. Auto analysis
        // must never turn a normal Quick request into a differently priced job.
        enhanceFaces: facePolicy.explicitFaceSelection
          ? analysis.suggestedEnhancements.enhanceFaces || config.additionalOptions.enhanceFaces
          : false,
        preserveText:
          analysis.suggestedEnhancements.preserveText || config.additionalOptions.preserveText,
        customInstructions:
          analysis.enhancementPrompt || config.additionalOptions.customInstructions,
      };
      didRunAIAnalysis = true;
      logger.info('AI analysis completed for Auto tier', {
        userId,
        recommendedTier: resolvedTier,
        resolvedModelId,
        enhancements: resolvedEnhancements,
      });
    } else if (config.additionalOptions.smartAnalysis) {
      // Branch B: Explicit tier + Smart Analysis - AI suggests enhancements only (NOT model)
      // User selected their model explicitly, AI only helps with enhancement suggestions
      logger.info('Explicit tier with Smart Analysis - using user-selected model', {
        userId,
        userSelectedTier: config.qualityTier,
      });
      const analysis = await analyzeImageForProcessing(processingImageReference, {
        suggestTier: false, // Important: Don't ask AI for model recommendation
        userTier: userTier || 'free',
        scale: config.scale,
        mimeType: effectiveMimeType,
      });
      resolvedTier = config.qualityTier;
      resolvedModelId = (getModelForTier(resolvedTier) || 'real-esrgan') as ModelId;
      resolvedEnhancements = {
        ...config.additionalOptions,
        // Apply AI suggestions for enhancements only
        enhance: analysis.suggestedEnhancements.enhance || config.additionalOptions.enhance,
        enhanceFaces: facePolicy.explicitFaceSelection
          ? analysis.suggestedEnhancements.enhanceFaces || config.additionalOptions.enhanceFaces
          : false,
        preserveText:
          analysis.suggestedEnhancements.preserveText || config.additionalOptions.preserveText,
        customInstructions:
          analysis.enhancementPrompt || config.additionalOptions.customInstructions,
      };
      didRunAIAnalysis = true;
      // Log clearly that we're using the user's selected model, not AI's recommendation
      logger.info('AI enhancement analysis completed - using user-selected model', {
        userId,
        userSelectedTier: resolvedTier,
        modelBeingUsed: resolvedModelId,
        aiEnhancements: resolvedEnhancements,
        note: 'Model was selected by user, AI only suggested enhancements',
      });
    } else {
      // Branch C: Explicit tier, no Smart Analysis - Use user's exact settings
      logger.info('Explicit tier without Smart Analysis', {
        userId,
        tier: config.qualityTier,
      });
      resolvedTier = config.qualityTier;
      resolvedModelId = (getModelForTier(resolvedTier) || 'real-esrgan') as ModelId;
      // Use user's exact settings from additionalOptions
      logger.info("Using user's exact settings", {
        userId,
        tier: resolvedTier,
        resolvedModelId,
        enhancements: resolvedEnhancements,
      });
    }

    // Preserve the billing promise from the user's selected tier. If the default
    // Quick model cannot fit a 2x source at its provider GPU limit, route the
    // processing internally to the tiled model without charging a premium-tier cost.
    const billingModelId = resolvedModelId;
    if (inputDimensions) {
      const scaleSafeModel = resolveScalePreservingModel({
        modelId: resolvedModelId,
        width: inputDimensions.width,
        height: inputDimensions.height,
        scale: config.scale,
      });
      // Keep oversized Quick on the economical internal model for every
      // account type. Paid face enhancement is an explicit selection and is
      // never an implicit fallback for ordinary Quick.
      const fallbackCandidates = getScalePreservingFallbackCandidates(isPaidUser);
      const availableFallbackId = scaleSafeModel.usedFallback
        ? fallbackCandidates.find(candidateId => modelRegistry.getModel(candidateId)?.isEnabled)
        : undefined;

      if (availableFallbackId) {
        logger.info('Using scale-preserving model fallback', {
          userId,
          requestedModelId: resolvedModelId,
          processingModelId: availableFallbackId,
          inputWidth: inputDimensions.width,
          inputHeight: inputDimensions.height,
          requestedScale: config.scale,
        });
        resolvedModelId = availableFallbackId;
      } else if (scaleSafeModel.usedFallback) {
        logger.warn('Scale-preserving model fallback unavailable', {
          userId,
          requestedModelId: resolvedModelId,
          fallbackModelId: scaleSafeModel.modelId,
        });
      }
    }

    // Validate model is available for user's subscription tier
    const selectedModel = modelRegistry.getModel(resolvedModelId);
    const isInternalScaleFallback = resolvedModelId !== billingModelId;
    if (!selectedModel || !selectedModel.isEnabled || resolvedTier === 'bg-removal') {
      logFailure(
        'resolved_model_unavailable',
        { modelId: resolvedModelId, requestedQualityTier },
        'error'
      );
      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.INTERNAL_ERROR,
        'Unable to process image with selected quality tier. Please try again.',
        500
      );
      return NextResponse.json(errorBody, { status });
    }

    // Check if model requires higher subscription tier
    if (selectedModel.tierRestriction && !isInternalScaleFallback) {
      const minRequiredTier = normalizePaidTier(selectedModel.tierRestriction);
      const userTierForModels = isPaidUser ? userTier : 'free';

      // Tier hierarchy: free < hobby < pro < business
      const tierLevels: Record<string, number> = { free: 0, hobby: 1, pro: 2, business: 3 };
      const userLevel = tierLevels[userTierForModels || 'free'] ?? 0;
      const requiredLevel = tierLevels[minRequiredTier] ?? 0;

      if (userLevel < requiredLevel) {
        logFailure('model_tier_restricted', {
          modelId: resolvedModelId,
          userTier: userTierForModels,
          requiredTier: minRequiredTier,
        });
        const { body: errorBody, status } = createErrorResponse(
          ErrorCodes.FORBIDDEN,
          `Quality tier "${resolvedTier}" requires ${minRequiredTier} subscription or higher. Please upgrade your subscription or select a different tier.`,
          403
        );
        return NextResponse.json(errorBody, { status });
      }
    }

    // Enhancement-only models accept the neutral 2x request value only. Although
    // they do not perform scaling, rejecting 4x/8x prevents those values from
    // leaking into provider output-size parameters.
    if (!isAutoModelCompatible(selectedModel, config.scale)) {
      logFailure('scale_not_supported', {
        tier: resolvedTier,
        modelId: resolvedModelId,
        requestedScale: config.scale,
        supportedScales: selectedModel.supportedScales,
      });

      const is8xRequest = config.scale === 8;
      const supports8x = selectedModel.supportedScales.includes(8);

      let errorMessage = `Scale ${config.scale}x is not available for ${resolvedTier} tier.`;
      if (is8xRequest && !supports8x) {
        errorMessage += ' Use HD Upscale tier for 8x upscaling.';
      } else if (selectedModel.supportedScales.length > 0) {
        errorMessage += ` Supported scales: ${selectedModel.supportedScales.join('x, ')}x.`;
      } else {
        errorMessage += ' This enhancement-only tier requires the default 2x request setting.';
      }

      const { body: errorBody, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        errorMessage,
        400
      );
      return NextResponse.json(errorBody, { status });
    }

    // 10a. Validate per-model pixel limits (defense in depth)
    // Even if client-side validation is bypassed, server should reject oversized images
    if (inputDimensions) {
      const pixels = inputDimensions.width * inputDimensions.height;
      const isQuickRealEsrganPath = resolvedTier === 'quick' && billingModelId === 'real-esrgan';
      const maxPixels = isQuickRealEsrganPath
        ? getScaleAwareMaxInputPixelsForModel(
            resolvedModelId,
            config.scale,
            selectedModel.maxOutputResolution
          )
        : getMaxPixelsForModel(resolvedModelId);

      if (pixels > maxPixels) {
        logFailure('image_exceeds_model_pixel_limit', {
          width: inputDimensions.width,
          height: inputDimensions.height,
          pixels,
          modelId: resolvedModelId,
          maxPixels,
        });

        const twoXAlternative = resolveScalePreservingModel({
          modelId: billingModelId,
          width: inputDimensions.width,
          height: inputDimensions.height,
          scale: 2,
        });
        const canChooseTwoX =
          config.scale !== 2 &&
          twoXAlternative.usedFallback &&
          modelRegistry.getModel(twoXAlternative.modelId)?.isEnabled;
        const nextStep = canChooseTwoX
          ? 'Choose 2x for this original image.'
          : 'Upload a smaller original for this processing mode.';

        const { body: errorBody, status } = createErrorResponse(
          ErrorCodes.IMAGE_TOO_LARGE,
          `The selected ${config.scale}x scale cannot process the original image dimensions (${inputDimensions.width}×${inputDimensions.height}) without shrinking the source. ${nextStep}`,
          422,
          {
            width: inputDimensions.width,
            height: inputDimensions.height,
            pixels,
            maxPixels,
          }
        );
        return NextResponse.json(errorBody, { status });
      }
    }

    if (resolvedModelId === FACE_ENHANCEMENT_MODEL_ID && facePolicy.faceEnhancementRequested) {
      const clarityDimensions = validateClarityProDimensions({
        inputWidth: inputDimensions?.width,
        inputHeight: inputDimensions?.height,
        scale: config.scale,
      });
      if (!clarityDimensions.valid) {
        const failureReason = clarityDimensions.reason ?? 'clarity_pro_dimensions_invalid';
        logFailure(failureReason, {
          modelId: resolvedModelId,
          inputWidth: inputDimensions?.width,
          inputHeight: inputDimensions?.height,
          outputMegapixels: clarityDimensions.outputMegapixels,
        });
        await refundAfterRouteFailure(failureReason);
        const message =
          clarityDimensions.reason === 'output-cap'
            ? 'The selected Clarity Pro scale would exceed its 64 MP output limit. Choose a smaller scale or image.'
            : 'Clarity Pro pricing requires valid input dimensions. Please reselect the face tier or upload the image again.';
        const { body: errorBody, status } = createErrorResponse(
          ErrorCodes.VALIDATION_ERROR,
          message,
          400,
          {
            modelId: resolvedModelId,
            reason: clarityDimensions.reason,
            ...(clarityDimensions.outputMegapixels !== undefined
              ? { outputMegapixels: clarityDimensions.outputMegapixels }
              : {}),
          }
        );
        return NextResponse.json(errorBody, { status });
      }
    }

    const processingUnavailable = await ensureProcessingAvailable();
    if (processingUnavailable) return processingUnavailable;

    // Calculate credit cost using provider-aware pricing for new models,
    // falling back to tier-based scale multiplier for legacy models.
    const effectiveResolution = resolveEffectiveResolution(
      billingModelId,
      config.scale,
      config.nanoBananaProConfig?.resolution
    );
    const smartAnalysisEnabledForBilling =
      config.qualityTier !== 'auto' && config.additionalOptions.smartAnalysis;
    const providerAware = calculateFinalProviderAwareCredits({
      modelId: billingModelId,
      qualityTier: resolvedTier,
      scale: config.scale,
      inputWidth: inputDimensions?.width,
      inputHeight: inputDimensions?.height,
      smartAnalysis: smartAnalysisEnabledForBilling,
      targetResolution: config.targetResolution,
      effectiveResolution,
    });
    const providerCostPricing =
      resolvedModelId === billingModelId
        ? providerAware
        : calculateProviderAwareCredits({
            modelId: resolvedModelId,
            qualityTier: resolvedTier,
            scale: config.scale,
            inputWidth: inputDimensions?.width,
            inputHeight: inputDimensions?.height,
            smartAnalysis: smartAnalysisEnabledForBilling,
            effectiveResolution: resolveEffectiveResolution(
              resolvedModelId,
              config.scale,
              config.nanoBananaProConfig?.resolution
            ),
          });
    const providerCostAttribution =
      resolvedModelId !== billingModelId
        ? {
            ...providerCostPricing,
            providerCostUsd:
              modelRegistry.getModel(resolvedModelId)?.costPerRun ??
              providerCostPricing.providerCostUsd,
          }
        : providerCostPricing;

    // The shared provider-aware calculator includes model-specific multipliers
    // for models that do not own a dedicated quality tier.
    creditCost = providerAware.finalCredits;

    effectiveTotalCredits = faceEntitlement.spendableCredits;
    if (effectiveTotalCredits < creditCost) {
      logFailure('insufficient_effective_credits', {
        requiredCredits: creditCost,
        effectiveTotalCredits,
      });
      await trackCreditWallShown(userId, creditCost, effectiveTotalCredits);
      const { body, status } = createErrorResponse(
        ErrorCodes.INSUFFICIENT_CREDITS,
        `You have insufficient credits. This operation requires ${creditCost} credit${creditCost > 1 ? 's' : ''}.`,
        402,
        { required: creditCost, available: effectiveTotalCredits }
      );
      return NextResponse.json(body, { status });
    }

    // Create legacy-compatible input for the processor
    // Map new quality tier system to legacy format that processors understand
    const legacyInputForProcessor = {
      imageData: processingImageReference,
      mimeType: effectiveMimeType,
      originalWidth: inputDimensions?.width,
      originalHeight: inputDimensions?.height,
      enhancementPrompt: validatedInput.enhancementPrompt,
      config: {
        // New quality tier system - required by calculateCreditCost
        qualityTier: resolvedTier,
        scale: config.scale,
        additionalOptions: resolvedEnhancements,
        nanoBananaProConfig: config.nanoBananaProConfig,
      },
    };

    if (selectedModel.provider === 'replicate') {
      // Admission owns the debit, batch slot and provider permit as one transaction.
      // The provider may still need the input after this short request has ended.
      asyncHandoff = true;
      const actualScale = selectedModel.capabilities.includes('upscale') ? config.scale : 1;
      const result = await asyncUpscaleService.start({
        userId,
        request: validatedInput,
        processInput: legacyInputForProcessor,
        modelId: resolvedModelId,
        resolvedTier,
        userTier: userTier || 'free',
        creditCost,
        ga4: ga4EventContext,
        resultContext: {
          modelDisplayName: selectedModel.displayName || resolvedModelId,
          ...(isInternalScaleFallback ? { dimensionPreservingFallback: true } : {}),
          usedTier: config.qualityTier === 'auto' ? resolvedTier : undefined,
          analysis: {
            contentType: undefined,
            modelRecommendation: config.qualityTier === 'auto' ? undefined : resolvedModelId,
          },
          dimensions: inputDimensions
            ? {
                input: inputDimensions,
                output: {
                  width: inputDimensions.width * actualScale,
                  height: inputDimensions.height * actualScale,
                },
                actualScale,
              }
            : undefined,
          fileSizeBytes: inputFileSizeBytes,
          mimeType: effectiveMimeType,
          isPaidUser,
        },
        costAttribution: {
          modelId: resolvedModelId,
          qualityTier: resolvedTier,
          scale: config.scale,
          effectiveResolution: providerCostPricing.effectiveResolution,
          providerCostUsd: providerCostPricing.providerCostUsd,
          creditsCharged: creditCost,
          pricingModel: providerCostPricing.pricingModel,
        },
        workerRayId: req.headers.get('cf-ray') ?? undefined,
        requestId,
        startedAt: startTime,
      });
      return NextResponse.json(result.body, { status: result.status, headers: result.headers });
    }

    // 4. Check batch limit (after rate limit, before processing)
    // HIGH-8/9 FIX: Use atomic checkAndIncrement to prevent race conditions
    const batchCheck = await batchLimitCheck.checkAndIncrement(userId, userTier);
    if (!batchCheck.allowed) {
      logFailure('batch_limit_exceeded', {
        tier: userTier,
        current: batchCheck.current,
        limit: batchCheck.limit,
      });
      const { body, status } = createErrorResponse(
        ErrorCodes.BATCH_LIMIT_EXCEEDED,
        `Batch limit exceeded. Your plan allows ${batchCheck.limit} images per hour. ` +
          `You've processed ${batchCheck.current}. Upgrade for higher limits.`,
        429,
        {
          current: batchCheck.current,
          limit: batchCheck.limit,
          resetAt: batchCheck.resetAt.toISOString(),
          upgradeUrl: '/pricing',
        }
      );
      return NextResponse.json(body, {
        status,
        headers: {
          'X-Batch-Limit': batchCheck.limit.toString(),
          'X-Batch-Current': batchCheck.current.toString(),
          'X-Batch-Reset': batchCheck.resetAt.toISOString(),
        },
      });
    }
    batchSlotAcquired = true;

    // 11. Process image with resolved model and settings
    let processor;
    try {
      processor = ImageProcessorFactory.createProcessorForModel(resolvedModelId);
    } catch {
      await refundAfterRouteFailure('selected_processor_unavailable');
      throw new AsyncUpscaleError(
        TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE,
        ErrorCodes.AI_UNAVAILABLE,
        503
      );
    }

    logger.info('Using image processor', {
      provider: processor.providerName,
      resolvedTier,
      resolvedModelId,
      resolvedEnhancements,
      creditCost,
    });
    processingProvider = processor.providerName;

    // Track upscale started event (before processing begins)
    await trackServerEvent(
      'image_upscale_started',
      {
        telemetrySource: 'server',
        inputWidth: inputDimensions?.width,
        inputHeight: inputDimensions?.height,
        scaleFactor: config.scale,
        qualityTier: resolvedTier,
        modelUsed: resolvedModelId,
      },
      { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
    );

    // Add delay between AI analysis and image processing to avoid Replicate rate limits
    // Both the analysis (Qwen VL) and processing (upscale models) use Replicate API
    if (didRunAIAnalysis) {
      logger.info('Adding rate limit delay after AI analysis', { delayMs: RATE_LIMIT_DELAY_MS });
      await delay(RATE_LIMIT_DELAY_MS);
    }

    // Pass pre-calculated creditCost to ensure consistent billing
    // Add 2-minute timeout to prevent hung requests
    const PROCESSING_TIMEOUT_MS = 120000;

    const providerPermitAcquired = await providerHealthService.acquireProcessingPermit();
    if (!providerPermitAcquired) {
      const batchSlotReleased = await batchLimitCheck.release(userId);
      if (batchSlotReleased) {
        batchSlotAcquired = false;
      }
      logFailure('provider_circuit_probe_in_progress', { batchSlotReleased });
      const { body, status } = createErrorResponse(
        ErrorCodes.AI_UNAVAILABLE,
        TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE,
        503,
        {
          providerUnavailable: true,
          suppressPurchaseCtas: true,
        }
      );
      return NextResponse.json(body, { status });
    }

    providerAttemptStarted = true;
    const processingAbortController = new AbortController();
    const processingDeadlineAt = Date.now() + PROCESSING_TIMEOUT_MS;
    let processingTimeout: ReturnType<typeof setTimeout> | undefined;
    const processingPromise = processor.processImage(userId, legacyInputForProcessor as never, {
      creditCost,
      reservationJobId: validatedInput.jobId,
      workerRayId: req.headers.get('cf-ray') ?? undefined,
      deadlineAt: processingDeadlineAt,
      signal: processingAbortController.signal,
      costAttribution: {
        modelId: resolvedModelId,
        qualityTier: resolvedTier,
        scale: config.scale,
        effectiveResolution: providerCostAttribution.effectiveResolution,
        providerCostUsd: providerCostAttribution.providerCostUsd,
        creditsCharged: creditCost,
        pricingModel: providerCostAttribution.pricingModel,
      },
      onCreditsDeducted: deduction => {
        creditDeduction = deduction;
      },
    });
    const result = await Promise.race([
      processingPromise,
      new Promise<never>((_, reject) => {
        processingTimeout = setTimeout(() => {
          processingAbortController.abort();
          // Keep the processor's reservation refund alive after the timeout response.
          try {
            getCloudflareContext().ctx.waitUntil(
              processingPromise.then(
                () => {},
                () => {}
              )
            );
          } catch {
            // Local Next.js has no Workers execution context.
          }
          reject(
            new ReplicateError(
              'Image processing timeout - request took longer than 2 minutes',
              'TIMEOUT'
            )
          );
        }, PROCESSING_TIMEOUT_MS);
      }),
    ]).finally(() => {
      if (processingTimeout) clearTimeout(processingTimeout);
    });
    providerAttemptStarted = false;

    const hasInlineProviderOutput = typeof result.imageData === 'string';
    if (hasInlineProviderOutput || !isHttpsProviderOutput(result.imageUrl)) {
      logFailure('inline_provider_output_rejected', {
        hasImageUrl: Boolean(result.imageUrl),
        hasImageData: hasInlineProviderOutput,
      });
      await refundAfterRouteFailure('inline_provider_output_rejected', {
        hasImageUrl: Boolean(result.imageUrl),
        hasImageData: hasInlineProviderOutput,
      });
      await trackProcessingFailure({
        errorType: 'inline_provider_output_rejected',
        reason: 'inline_provider_output_rejected',
        retryable: true,
      });
      const { body, status } = createErrorResponse(
        ErrorCodes.AI_UNAVAILABLE,
        TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE,
        503,
        { suppressPurchaseCtas: true }
      );
      return NextResponse.json(body, { status });
    }

    await providerHealthService.recordSuccess();

    const deliveryToken = randomBytes(32).toString('base64url');
    const deliveryTokenHash = createHash('sha256').update(deliveryToken).digest('hex');
    const deliverableOutput = {
      imageUrl: result.imageUrl,
      mimeType: result.mimeType,
      expiresAt: result.expiresAt,
    };
    let recordedDeliverableOutput = false;
    if (creditDeduction) {
      try {
        recordedDeliverableOutput = await creditManager.recordDeliverableOutput(
          userId,
          creditDeduction.jobId,
          {
            imageUrl: deliverableOutput.imageUrl,
            mimeType: deliverableOutput.mimeType,
            expiresAt: deliverableOutput.expiresAt,
            deliveryTokenHash,
          }
        );
      } catch {
        recordedDeliverableOutput = false;
      }
    }
    if (!recordedDeliverableOutput) {
      await refundAfterRouteFailure('durable_result_not_deliverable', {
        hasImageUrl: Boolean(deliverableOutput.imageUrl),
        hasImageData: Boolean(result.imageData),
      });
      await trackProcessingFailure({
        errorType: 'durable_result_not_deliverable',
        reason: 'durable_result_not_deliverable',
        retryable: true,
      });
      const { body, status } = createErrorResponse(
        ErrorCodes.AI_UNAVAILABLE,
        TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE,
        503,
        { suppressPurchaseCtas: true }
      );
      return NextResponse.json(body, { status });
    }

    const durationMs = Date.now() - startTime;
    const processingMetadata = result as typeof result & {
      actualModelId?: unknown;
      actualProviderCostUsd?: unknown;
      providerAttemptCount?: unknown;
    };
    const actualProcessingModelId =
      typeof processingMetadata.actualModelId === 'string'
        ? processingMetadata.actualModelId
        : resolvedModelId;
    const actualProviderCostUsd =
      typeof processingMetadata.actualProviderCostUsd === 'number'
        ? processingMetadata.actualProviderCostUsd
        : undefined;
    const providerAttemptCount =
      typeof processingMetadata.providerAttemptCount === 'number'
        ? processingMetadata.providerAttemptCount
        : undefined;

    // Track upscale completion event (separate from image_upscaled for funnel analysis)
    await trackServerEvent(
      'upscale_completed',
      {
        telemetrySource: 'server',
        durationMs,
        modelUsed: actualProcessingModelId,
        inputResolution: inputDimensions
          ? `${inputDimensions.width}x${inputDimensions.height}`
          : undefined,
        outputResolution: inputDimensions
          ? `${inputDimensions.width * config.scale}x${inputDimensions.height * config.scale}`
          : undefined,
        success: true,
      },
      { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
    );

    // Get the actual model config for display name
    const modelConfig = modelRegistry.getModel(actualProcessingModelId);
    const modelDisplayName = modelConfig?.displayName || actualProcessingModelId;

    // Calculate output dimensions for dimension reporting
    // For enhancement-only models (flux-2-pro, qwen-image-edit), dimensions don't change
    // For true upscaling models, output = input * requested scale
    const supportsUpscale = modelConfig?.capabilities?.includes('upscale') ?? false;
    const actualScale = supportsUpscale ? config.scale : 1;

    const dimensions = inputDimensions
      ? {
          input: { width: inputDimensions.width, height: inputDimensions.height },
          output: {
            width: inputDimensions.width * actualScale,
            height: inputDimensions.height * actualScale,
          },
          actualScale,
        }
      : undefined;

    // The canonical success event contains only bounded processing context.
    await trackImageUpscaled({
      qualityTier: resolvedTier,
      scaleFactor: config.scale,
      inputWidth: dimensions?.input.width,
      inputHeight: dimensions?.input.height,
      outputWidth: dimensions?.output.width,
      outputHeight: dimensions?.output.height,
      fileType: effectiveMimeType,
      fileSizeBytes: inputFileSizeBytes,
      durationMs,
    });

    logger.info('Upscale completed', {
      userId,
      durationMs,
      creditsUsed: creditCost,
      originalTier: config.qualityTier,
      usedTier: resolvedTier,
      modelUsed: actualProcessingModelId,
      ...(actualProviderCostUsd !== undefined ? { actualProviderCostUsd } : {}),
      ...(providerAttemptCount !== undefined ? { providerAttemptCount } : {}),
      smartAnalysis: config.additionalOptions.smartAnalysis,
    });

    // Return successful response with enhanced information

    const response: IUpscaleResponse = {
      success: true,
      expiresAt:
        typeof deliverableOutput.expiresAt === 'number' ? deliverableOutput.expiresAt : undefined, // Expiry timestamp for staged output
      mimeType: deliverableOutput.mimeType || 'image/png',
      processing: {
        modelUsed: actualProcessingModelId,
        modelDisplayName,
        processingTimeMs: durationMs,
        creditsUsed: creditCost,
        creditsRemaining: result.creditsRemaining,
        reservationJobId: creditDeduction?.jobId,
        deliveryToken,
        ...(isInternalScaleFallback ? { dimensionPreservingFallback: true } : {}),
      },
      // Include usedTier for Auto tier responses so UI can show what was actually used
      usedTier: config.qualityTier === 'auto' ? resolvedTier : undefined,
      analysis: {
        contentType: undefined, // Would be populated if analyze-image was called first
        modelRecommendation: config.qualityTier === 'auto' ? undefined : actualProcessingModelId,
      },
      // Include dimension information for verification
      dimensions,
    };

    // HIGH-8/9 FIX: increment is no longer needed - checkAndIncrement handles it atomically
    // Get updated batch usage to include in response headers
    const batchUsage = await batchLimitCheck.getUsage(userId, userTier);

    // 12. Return successful response with enhanced information and batch headers
    return NextResponse.json(response, {
      headers: {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Batch-Limit': batchUsage.limit.toString(),
        'X-Batch-Current': batchUsage.current.toString(),
        'X-Batch-Reset': batchUsage.resetAt.toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof AsyncUpscaleError) {
      const { body, status } = createErrorResponse(
        error.code,
        error.message,
        error.status,
        error.details
      );
      return NextResponse.json(body, {
        status,
        headers: {
          ...error.headers,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          ...(error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {}),
        },
      });
    }
    if (asyncHandoff) {
      // A transport error cannot decide a durable job's financial outcome.
      logger.warn('Async upscale observation unavailable', { userId, resolvedModelId });
      const { body, status } = createErrorResponse(
        ErrorCodes.AI_UNAVAILABLE,
        'Unable to check processing right now. Please check this job again.',
        503,
        { retryable: true }
      );
      return NextResponse.json(body, {
        status,
        headers: { 'Cache-Control': 'no-store', 'Retry-After': '5' },
      });
    }
    if (error instanceof BoundedJsonBodyTooLargeError) {
      logFailure('request_body_too_large', {
        maxBytes: error.maxBytes,
        actualBytes: error.actualBytes,
      });
      await refundAfterRouteFailure('request_body_too_large', {
        maxBytes: error.maxBytes,
        actualBytes: error.actualBytes,
      });
      const { body, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        'This request is too large to process. Please retry with metadata only.',
        error.statusCode
      );
      return NextResponse.json(body, { status });
    }

    if (error instanceof SyntaxError) {
      logFailure('invalid_json_request_body');
      await refundAfterRouteFailure('invalid_json_request_body');
      const { body, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        'Invalid request data',
        400
      );
      return NextResponse.json(body, { status });
    }

    // Handle validation errors
    if (error instanceof ZodError) {
      logFailure('zod_validation_error', { errors: error.errors });
      await refundAfterRouteFailure('zod_validation_error');
      const { body, status } = createErrorResponse(
        ErrorCodes.VALIDATION_ERROR,
        'Invalid request data',
        400,
        { validationErrors: error.errors }
      );
      return NextResponse.json(body, { status });
    }

    // Handle insufficient credits
    if (error instanceof InsufficientCreditsError) {
      logFailure('insufficient_credits', { requiredCredits: creditCost });
      const availableCredits = error.availableCredits ?? effectiveTotalCredits ?? 1;
      if (userId) {
        await trackCreditWallShown(userId, creditCost, availableCredits);
      }
      if (providerAttemptStarted) {
        await trackProcessingFailure({
          errorType: 'insufficient_credits',
          reason: 'insufficient_credits',
          retryable: false,
        });
      }
      const { body, status } = createErrorResponse(
        ErrorCodes.INSUFFICIENT_CREDITS,
        `You have insufficient credits. This operation requires ${creditCost} credit${creditCost > 1 ? 's' : ''}.`,
        402,
        { required: creditCost, available: availableCredits }
      );
      return NextResponse.json(body, { status });
    }

    // Handle Replicate errors
    if (error instanceof ReplicateError) {
      if (
        providerAttemptStarted &&
        !['SAFETY', 'INVALID_INPUT', 'IMAGE_TOO_LARGE'].includes(error.code)
      ) {
        await providerHealthService.recordFailure(
          error.providerStatus === 402
            ? 'billing'
            : error.code === 'RATE_LIMITED'
              ? 'rate_limited'
              : error.code === 'AUTHENTICATION_FAILED'
                ? 'authentication'
                : error.code === 'TIMEOUT'
                  ? 'timeout'
                  : 'provider_unavailable'
        );
      }
      const isUserAttributableProviderError = [
        'SAFETY',
        'IMAGE_TOO_LARGE',
        'INVALID_INPUT',
      ].includes(error.code);
      const statusCode = isUserAttributableProviderError
        ? error.code === 'INVALID_INPUT'
          ? 400
          : 422
        : 503;
      const errorCode =
        error.code === 'IMAGE_TOO_LARGE'
          ? ErrorCodes.IMAGE_TOO_LARGE
          : error.code === 'SAFETY'
            ? ErrorCodes.INVALID_REQUEST
            : error.code === 'INVALID_INPUT'
              ? ErrorCodes.VALIDATION_ERROR
              : ErrorCodes.AI_UNAVAILABLE;
      logFailure(
        `replicate_${String(error.code).toLowerCase()}`,
        {
          errorType: `replicate_${error.code}`,
          replicateCode: error.code,
          ...(error.code === 'AUTHENTICATION_FAILED'
            ? {
                action:
                  'Verify REPLICATE_API_TOKEN and any Cloudflare/Workers egress allowlist in Replicate.',
              }
            : {}),
        },
        'error'
      );
      await refundAfterRouteFailure(
        `replicate_${String(error.code).toLowerCase()}`,
        {
          errorType: `replicate_${error.code}`,
          replicateCode: error.code,
        },
        !['SAFETY', 'INVALID_INPUT', 'IMAGE_TOO_LARGE'].includes(error.code)
      );

      // Track processing failed event for Replicate errors
      if (userId) {
        const durationMs = Date.now() - startTime;
        await trackServerEvent(
          'upscale_completed',
          {
            telemetrySource: 'server',
            durationMs,
            success: false,
            errorType: `replicate_${error.code}`,
          },
          { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
        );
        await trackProcessingFailure({
          errorType: `replicate_${error.code}`,
          reason: `replicate_${error.code}`,
          retryable: !['SAFETY', 'INVALID_INPUT', 'IMAGE_TOO_LARGE'].includes(error.code),
        });
      }

      const { body, status } = createErrorResponse(
        errorCode,
        getSafeReplicateClientMessage(error.code),
        statusCode
      );
      return NextResponse.json(body, { status });
    }

    // Handle AI generation errors
    if (error instanceof AIGenerationError) {
      if (providerAttemptStarted && error.finishReason !== 'SAFETY') {
        await providerHealthService.recordFailure(
          error.message.toLowerCase().includes('timeout') ? 'timeout' : 'provider_unavailable'
        );
      }
      const statusCode = error.finishReason === 'SAFETY' ? 422 : 503;
      const errorCode =
        error.finishReason === 'SAFETY' ? ErrorCodes.INVALID_REQUEST : ErrorCodes.AI_UNAVAILABLE;
      logFailure(
        `ai_generation_${String(error.finishReason).toLowerCase()}`,
        {
          errorType: `ai_generation_${error.finishReason}`,
          finishReason: error.finishReason,
        },
        'error'
      );
      await refundAfterRouteFailure(
        `ai_generation_${String(error.finishReason).toLowerCase()}`,
        {
          errorType: `ai_generation_${error.finishReason}`,
          finishReason: error.finishReason,
        },
        error.finishReason !== 'SAFETY'
      );

      // Track processing failed event for AI generation errors
      if (userId) {
        const durationMs = Date.now() - startTime;
        await trackServerEvent(
          'upscale_completed',
          {
            telemetrySource: 'server',
            durationMs,
            success: false,
            errorType: `ai_generation_${error.finishReason}`,
          },
          { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
        );
        await trackProcessingFailure({
          errorType: `ai_generation_${error.finishReason}`,
          reason: `ai_generation_${error.finishReason}`,
          retryable: error.finishReason !== 'SAFETY',
        });
      }

      const { body, status } = createErrorResponse(
        errorCode,
        error.finishReason === 'SAFETY'
          ? 'Image was rejected by the safety filter. Please try a different image.'
          : TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE,
        statusCode,
        { finishReason: error.finishReason }
      );
      return NextResponse.json(body, { status });
    }

    // Handle unexpected errors
    const failedDuringProviderAttempt = providerAttemptStarted;
    if (failedDuringProviderAttempt) {
      await providerHealthService.recordFailure('internal');
    }
    logFailure(
      'unexpected_internal_error',
      {
        errorType: 'unexpected_internal_error',
      },
      'error'
    );
    await refundAfterRouteFailure('unexpected_internal_error', {
      errorType: 'unexpected_internal_error',
    });

    if (userId) {
      const durationMs = Date.now() - startTime;
      await trackServerEvent(
        'upscale_completed',
        {
          telemetrySource: 'server',
          durationMs,
          success: false,
          errorType: 'unexpected_internal_error',
        },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId, ...ga4EventContext }
      );
      await trackProcessingFailure({
        errorType: 'unexpected_internal_error',
        reason: 'unexpected_internal_error',
        retryable: true,
      });
    }

    const { body, status } = createErrorResponse(
      failedDuringProviderAttempt ? ErrorCodes.AI_UNAVAILABLE : ErrorCodes.INTERNAL_ERROR,
      TEMPORARY_PROCESSING_UNAVAILABLE_MESSAGE,
      failedDuringProviderAttempt ? 503 : 500
    );
    return NextResponse.json(body, { status });
  } finally {
    try {
      await Promise.all(pendingFailureRowWrites.map(write => write()));
    } catch {
      // Failure telemetry must never mask the original route response.
    }
    // A shared input may still serve a pending job, so no route exit deletes it;
    // the `inputs/` R2 lifecycle rule expires it after two days.
    await logger.flush();
  }
}

const jobStatusQuery = z
  .object({
    jobId: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  })
  .strict();

const activeJobsQuery = z
  .object({
    active: z.literal('1'),
  })
  .strict();

export async function GET(req: NextRequest): Promise<NextResponse> {
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  const userId = req.headers.get('X-User-Id');
  if (!userId) {
    const { body, status } = createErrorResponse(
      ErrorCodes.UNAUTHORIZED,
      'Authentication required',
      401
    );
    return NextResponse.json(body, { status, headers });
  }
  const entries = [...req.nextUrl.searchParams.entries()];
  const params = Object.fromEntries(entries);
  const activeQuery = activeJobsQuery.safeParse(params);
  const jobQuery = jobStatusQuery.safeParse(params);
  if (entries.length !== 1 || (!activeQuery.success && !jobQuery.success)) {
    const { body, status } = createErrorResponse(
      ErrorCodes.VALIDATION_ERROR,
      'Invalid job status query',
      400
    );
    return NextResponse.json(body, { status, headers });
  }
  try {
    const result = activeQuery.success
      ? await asyncUpscaleService.listActive(userId, 20)
      : await asyncUpscaleService.read({ userId, jobId: jobQuery.data!.jobId });
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { ...headers, ...result.headers },
    });
  } catch (error) {
    const known = error instanceof AsyncUpscaleError;
    const { body, status } = createErrorResponse(
      known ? error.code : ErrorCodes.AI_UNAVAILABLE,
      known ? error.message : 'Unable to check processing right now. Please check this job again.',
      known ? error.status : 503,
      known ? error.details : { retryable: true }
    );
    return NextResponse.json(body, {
      status,
      headers: {
        ...headers,
        ...(known && !error.retryAfter
          ? {}
          : { 'Retry-After': String(known ? error.retryAfter : 5) }),
      },
    });
  }
}
