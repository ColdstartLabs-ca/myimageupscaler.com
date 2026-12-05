import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  waitUntil: vi.fn(),
  batchCheck: vi.fn(),
  batchRelease: vi.fn(),
  ensureProfile: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  insert: vi.fn(),
  analyze: vi.fn(),
  createProcessor: vi.fn(),
  createProcessorForModel: vi.fn(),
  processImage: vi.fn(),
  providerAvailability: vi.fn(),
  acquireProviderPermit: vi.fn(),
  recordProviderFailure: vi.fn(),
  recordProviderSuccess: vi.fn(),
  rateLimit: vi.fn(),
  refundReservation: vi.fn(),
  recordDeliverableOutput: vi.fn(),
  resolveUpscaleInput: vi.fn(),
  removeUpscaleInput: vi.fn(),
  setupPending: vi.fn(),
  track: vi.fn(),
  parseUpscale: vi.fn(),
  getModel: vi.fn(),
  getModelForTier: vi.fn(),
  calculateCredits: vi.fn(),
  resolveResolution: vi.fn(),
  getModelsByTier: vi.fn(),
  modelIdToTier: vi.fn(),
  decodeImageDimensions: vi.fn(),
  ReplicateError: class ReplicateError extends Error {
    constructor(
      message: string,
      public readonly code: string,
      public readonly providerStatus?: number
    ) {
      super(message);
      this.name = 'ReplicateError';
    }
  },
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ ctx: { waitUntil: mocks.waitUntil } }),
}));

vi.mock('@server/analytics', () => ({ trackServerEvent: mocks.track }));
vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({ error: vi.fn(), flush: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock('@server/rateLimit', () => ({ upscaleRateLimit: { limit: mocks.rateLimit } }));
vi.mock('@server/services/anti-freeloader.service', () => ({
  ensureAntiFreeloaderProfile: mocks.ensureProfile,
}));
vi.mock('@server/services/image-generation.service', () => ({
  AIGenerationError: class AIGenerationError extends Error {},
  InsufficientCreditsError: class InsufficientCreditsError extends Error {},
}));
vi.mock('@server/services/image-processor.factory', () => ({
  ImageProcessorFactory: {
    createProcessorForModel: mocks.createProcessorForModel,
    createProcessor: mocks.createProcessor,
  },
}));
vi.mock('@server/services/llm-image-analyzer', () => ({
  LLMImageAnalyzer: class {
    analyze(...args: unknown[]) {
      return mocks.analyze(...args);
    }
  },
}));
vi.mock('@server/services/model-registry', () => ({
  ModelRegistry: {
    getInstance: () => ({
      getMaxInputPixels: () => Number.MAX_SAFE_INTEGER,
      getModel: mocks.getModel,
      getModelsByTier: mocks.getModelsByTier,
    }),
  },
}));
vi.mock('@server/services/provider-health.service', () => ({
  providerHealthService: {
    getAvailability: mocks.providerAvailability,
    acquireProcessingPermit: mocks.acquireProviderPermit,
    recordFailure: mocks.recordProviderFailure,
    recordSuccess: mocks.recordProviderSuccess,
  },
}));
vi.mock('@server/services/upscale-input-storage.service', () => ({
  resolveUpscaleInput: mocks.resolveUpscaleInput,
  removeUpscaleInput: mocks.removeUpscaleInput,
}));
vi.mock('@server/services/replicate.service', () => ({ ReplicateError: mocks.ReplicateError }));
vi.mock('@server/services/scale-preserving-model', () => ({
  getScalePreservingFallbackCandidates: () => ['real-esrgan-large', 'clarity-upscaler'],
  resolveScalePreservingModel: () => ({ usedFallback: false, modelId: 'real-esrgan' }),
}));
vi.mock('@server/services/replicate/utils/credit-manager', () => ({
  creditManager: {
    refundReservation: mocks.refundReservation,
    recordDeliverableOutput: mocks.recordDeliverableOutput,
  },
}));
vi.mock('@server/cloudflare/upscale-account', () => ({
  readConfiguredUpscaleAccount: async (userId: string) => ({
    grant: await mocks
      .from('free_credit_grants')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle(),
    profile: await mocks.from('profiles').select('*').eq('id', userId).single(),
  }),
  readModelEntitlementProfile: async (userId: string) =>
    mocks.from('profiles').select('*').eq('id', userId).single(),
}));
vi.mock('@shared/config/env', () => ({
  isProduction: () => false,
  serverEnv: { AMPLITUDE_API_KEY: 'test-key', ENV: 'test' },
}));
vi.mock('@shared/config/model-costs.config', () => ({
  MODEL_COSTS: { PREMIUM_QUALITY_TIERS: [], SMART_ANALYSIS_REQUIRES_PAID: false },
}));
vi.mock('@shared/config/subscription.utils', () => ({
  calculateFinalProviderAwareCredits: mocks.calculateCredits,
  calculateProviderAwareCredits: mocks.calculateCredits,
  getModelForTier: mocks.getModelForTier,
  modelIdToTier: mocks.modelIdToTier,
  resolveEffectiveResolution: mocks.resolveResolution,
}));
vi.mock('@/lib/anti-freeloader/check-freeloader', () => ({
  isAccountSetupPending: mocks.setupPending,
  isFreeleaderBlocked: () => false,
}));
vi.mock('@shared/validation/upscale.schema', () => ({
  upscaleSchema: { parse: mocks.parseUpscale },
  decodeImageDimensions: mocks.decodeImageDimensions,
  getBase64PayloadLength: (value: string) =>
    value.length - (value.startsWith('data:') ? value.indexOf(',') + 1 : 0),
  getBase64PayloadOffset: (value: string) =>
    value.startsWith('data:') ? value.indexOf(',') + 1 : 0,
  validateImageDimensions: () => ({ valid: true }),
  validateImageSizeForTier: () => ({ valid: true }),
  validateMagicBytes: () => ({ valid: true, detectedMimeType: 'image/jpeg' }),
  getMaxPixelsForModel: () => Number.MAX_SAFE_INTEGER,
  getScaleAwareMaxInputPixelsForModel: () => Number.MAX_SAFE_INTEGER,
  IMAGE_VALIDATION: {
    ALLOWED_TYPES: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
    MAX_REQUEST_BYTES: 64 * 1024,
  },
}));

import { POST } from '@/app/api/upscale/route';

function request(tailJobId?: string, cookie?: string): NextRequest {
  return new NextRequest('http://localhost/api/upscale', {
    method: 'POST',
    headers: {
      'X-User-Id': 'user-1',
      'content-type': 'application/json',
      ...(tailJobId ? { 'X-Upscale-Job-Id': tailJobId } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify({}),
  });
}

const profile = {
  subscription_status: null,
  subscription_tier: null,
  subscription_credits_balance: 1,
  purchased_credits_balance: 0,
  is_flagged_freeloader: false,
  region_tier: 'standard',
  signup_country: 'CA',
  created_at: '2026-08-01T00:00:00.000Z',
};

// Keep direct processor error coverage on the retained synchronous lane;
// dedicated async contract tests cover provider observations and SQL outcomes.
describe('POST /api/upscale synchronous failure recording', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({ data: { outcome: 'new' }, error: null });
    mocks.rateLimit.mockResolvedValue({ success: true, remaining: 4, reset: Date.now() + 60_000 });
    mocks.setupPending.mockReturnValue(false);
    mocks.refundReservation.mockResolvedValue(true);
    mocks.recordDeliverableOutput.mockResolvedValue(true);
    mocks.resolveUpscaleInput.mockResolvedValue({
      imageReference: 'https://storage.example/signed-input?token=abc',
      validationImageData: 'iVBORw0KGgoAAAANSUhEUg==',
      sizeBytes: 1024,
      mimeType: 'image/png',
    });
    mocks.removeUpscaleInput.mockResolvedValue(undefined);
    mocks.batchRelease.mockResolvedValue(true);
    mocks.providerAvailability.mockResolvedValue({
      available: true,
      status: 'closed',
      retryAt: null,
    });
    mocks.acquireProviderPermit.mockResolvedValue(true);
    mocks.analyze.mockResolvedValue({
      recommendedModel: 'real-esrgan',
      issues: [],
      enhancementPrompt: undefined,
    });
    mocks.createProcessor.mockReturnValue({
      providerName: 'Replicate',
      processImage: mocks.processImage,
    });
    mocks.createProcessorForModel.mockImplementation((modelId: string) => ({
      providerName: modelId === 'nano-banana' ? 'Replicate' : 'Gemini',
      processImage: mocks.processImage,
    }));
    mocks.getModelsByTier.mockReturnValue([]);
    mocks.decodeImageDimensions.mockReturnValue(null);
    mocks.modelIdToTier.mockReturnValue('quick');
    mocks.recordProviderFailure.mockResolvedValue(true);
    mocks.recordProviderSuccess.mockResolvedValue(true);
    mocks.track.mockResolvedValue(true);
    mocks.batchCheck.mockResolvedValue({ allowed: true, current: 1, limit: 5 });
    mocks.getModelForTier.mockReturnValue('real-esrgan');
    mocks.getModel.mockReturnValue({
      provider: 'gemini',
      isEnabled: true,
      supportedScales: [2, 4, 8],
      capabilities: ['upscale'],
      displayName: 'Real-ESRGAN',
      creditMultiplier: 1,
    });
    mocks.calculateCredits.mockReturnValue({
      finalCredits: 1,
      effectiveResolution: undefined,
      providerCostUsd: 0,
      pricingModel: 'test',
    });
    mocks.resolveResolution.mockReturnValue(undefined);
    mocks.parseUpscale.mockReturnValue({
      storagePath: 'user-1/11111111-1111-4111-8111-111111111111.png',
      jobId: '11111111-1111-4111-8111-111111111111',
      mimeType: 'image/png',
      config: {
        qualityTier: 'quick',
        scale: 2,
        additionalOptions: { smartAnalysis: false },
      },
      resolvedModel: 'real-esrgan',
    });
    mocks.processImage.mockResolvedValue({
      imageUrl: 'https://replicate.delivery/result.png',
      mimeType: 'image/png',
      expiresAt: 1795737600000,
      creditsRemaining: 4,
    });
    mocks.ensureProfile.mockReturnValue(profile);
    mocks.from.mockImplementation((table: string) => {
      if (table === 'processing_jobs') return { insert: mocks.insert };
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { user_id: 'user-1' }, error: null }),
            single: async () => ({ data: profile, error: null }),
          }),
        }),
      };
    });
    mocks.insert.mockResolvedValue({ error: null });
  });

  it('rejects a Tail correlation header that does not match the validated reservation id', async () => {
    mocks.parseUpscale.mockReturnValue({
      storagePath: 'user-1/11111111-1111-4111-8111-111111111111.png',
      mimeType: 'image/jpeg',
      jobId: '11111111-1111-4111-8111-111111111111',
      config: {
        qualityTier: 'quick',
        scale: 2,
        additionalOptions: { smartAnalysis: false },
      },
      resolvedModel: 'real-esrgan',
    });

    const response = await POST(request('22222222-2222-4222-8222-222222222222'));

    expect(response.status).toBe(400);
    expect(mocks.processImage).not.toHaveBeenCalled();
  });
});
