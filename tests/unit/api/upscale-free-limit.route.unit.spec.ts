import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  batchCheck: vi.fn(),
  batchRelease: vi.fn(),
  ensureProfile: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  InsufficientCreditsError: class InsufficientCreditsError extends Error {
    availableCredits?: number;

    constructor(message: string, availableCredits?: number) {
      super(message);
      this.availableCredits = availableCredits;
    }
  },
  ReplicateError: class ReplicateError extends Error {
    code: string;
    providerStatus?: number;

    constructor(message: string, code: string, providerStatus?: number) {
      super(message);
      this.name = 'ReplicateError';
      this.code = code;
      this.providerStatus = providerStatus;
    }
  },
  refundReservation: vi.fn(),
  recordDeliverableOutput: vi.fn(),
  processImage: vi.fn(),
  providerAvailability: vi.fn(),
  acquireProviderPermit: vi.fn(),
  recordProviderFailure: vi.fn(),
  recordProviderSuccess: vi.fn(),
  createProcessorForModel: vi.fn(),
  rateLimit: vi.fn(),
  setupPending: vi.fn(),
  track: vi.fn(),
  parseUpscale: vi.fn(),
  getModel: vi.fn(),
  getModelForTier: vi.fn(),
  modelIdToTier: vi.fn(),
  getModelsByTier: vi.fn(),
  recommendModel: vi.fn(),
  analyze: vi.fn(),
  calculateCredits: vi.fn(),
  resolveResolution: vi.fn(),
  asyncStart: vi.fn(),
  asyncReplay: vi.fn(),
  asyncRead: vi.fn(),
  asyncListActive: vi.fn(),
  decodeImageDimensions: vi.fn(),
  getScalePreservingFallbackCandidates: vi.fn(),
  resolveScalePreservingModel: vi.fn(),
  resolveUpscaleInput: vi.fn(),
  removeUpscaleInput: vi.fn(),
  getMaxInputPixels: vi.fn(),
}));

vi.mock('@server/analytics', () => ({ trackServerEvent: mocks.track }));
vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({ error: vi.fn(), flush: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock('@server/rateLimit', () => ({ upscaleRateLimit: { limit: mocks.rateLimit } }));
vi.mock('@server/services/async-upscale.service', () => ({
  AsyncUpscaleError: class AsyncUpscaleError extends Error {
    code: string;
    status: number;
    details?: Record<string, unknown>;
    headers?: Record<string, string>;
    retryAfter?: number;

    constructor(
      message: string,
      code = 'AI_UNAVAILABLE',
      status = 503,
      details?: Record<string, unknown>
    ) {
      super(message);
      this.code = code;
      this.status = status;
      this.details = details;
      this.headers = {};
    }
  },
  asyncUpscaleService: {
    start: mocks.asyncStart,
    replay: mocks.asyncReplay,
    read: mocks.asyncRead,
    listActive: mocks.asyncListActive,
  },
}));
vi.mock('@server/services/anti-freeloader.service', () => ({
  ensureAntiFreeloaderProfile: mocks.ensureProfile,
}));
vi.mock('@server/services/image-generation.service', () => ({
  AIGenerationError: class AIGenerationError extends Error {},
  InsufficientCreditsError: mocks.InsufficientCreditsError,
}));
vi.mock('@server/services/image-processor.factory', () => ({
  ImageProcessorFactory: {
    createProcessorForModel: mocks.createProcessorForModel,
    createProcessor: () => ({ providerName: 'test', processImage: mocks.processImage }),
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
      getMaxInputPixels: mocks.getMaxInputPixels,
      getModel: mocks.getModel,
      getModelsByTier: mocks.getModelsByTier,
      recommendModel: mocks.recommendModel,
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
vi.mock('@server/services/replicate.service', () => ({
  ReplicateError: mocks.ReplicateError,
}));
vi.mock('@server/services/scale-preserving-model', () => ({
  getScalePreservingFallbackCandidates: mocks.getScalePreservingFallbackCandidates,
  resolveScalePreservingModel: mocks.resolveScalePreservingModel,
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
  upscaleSchema: {
    parse: mocks.parseUpscale,
  },
  decodeImageDimensions: mocks.decodeImageDimensions,
  getMaxPixelsForModel: mocks.getMaxInputPixels,
  getScaleAwareMaxInputPixelsForModel: (
    modelId: string,
    scale: number,
    maxOutputPixels = 4096 * 4096
  ) => Math.min(mocks.getMaxInputPixels(modelId), Math.floor(maxOutputPixels / (scale * scale))),
  getBase64PayloadLength: (value: string) =>
    value.length - (value.startsWith('data:') ? value.indexOf(',') + 1 : 0),
  getBase64PayloadOffset: (value: string) =>
    value.startsWith('data:') ? value.indexOf(',') + 1 : 0,
  validateImageDimensions: () => ({ valid: true }),
  validateImageSizeForTier: () => ({ valid: true }),
  // The route enforces the allowlist against the *detected* type, so the double must
  // report one and expose the allowlist it is checked against.
  validateMagicBytes: () => ({ valid: true, detectedMimeType: 'image/jpeg' }),
  IMAGE_VALIDATION: {
    ALLOWED_TYPES: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
    MAX_REQUEST_BYTES: 64 * 1024,
  },
}));

import { POST } from '@/app/api/upscale/route';

function request(): NextRequest {
  return new NextRequest('http://localhost/api/upscale', {
    method: 'POST',
    headers: { 'X-User-Id': 'user-1', 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
}

function profile(overrides: Record<string, unknown> = {}) {
  return {
    subscription_status: null,
    subscription_tier: null,
    subscription_credits_balance: 0,
    purchased_credits_balance: 0,
    is_flagged_freeloader: false,
    region_tier: 'standard',
    signup_country: 'CA',
    created_at: '2026-07-17T00:00:00.000Z',
    ...overrides,
  };
}

// These fixtures exercise admission policy and the retained synchronous error
// lane. The real async handler/service protocol is covered by async-upscale.
describe('POST /api/upscale free limit errors and synchronous provider regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({ data: { outcome: 'new' }, error: null });
    mocks.rateLimit.mockResolvedValue({ success: true, remaining: 4, reset: Date.now() + 60_000 });
    mocks.setupPending.mockReturnValue(false);
    mocks.refundReservation.mockResolvedValue(true);
    mocks.recordDeliverableOutput.mockResolvedValue(true);
    mocks.providerAvailability.mockResolvedValue({
      available: true,
      status: 'closed',
      retryAt: null,
    });
    mocks.acquireProviderPermit.mockResolvedValue(true);
    mocks.recordProviderFailure.mockResolvedValue(true);
    mocks.recordProviderSuccess.mockResolvedValue(true);
    mocks.asyncReplay.mockResolvedValue(null);
    mocks.asyncStart.mockResolvedValue({
      body: { success: true, jobId: '11111111-1111-4111-8111-111111111111' },
      status: 202,
      headers: {},
    });
    mocks.asyncRead.mockResolvedValue({ body: { success: true }, status: 200, headers: {} });
    mocks.asyncListActive.mockResolvedValue({ body: { jobs: [] }, status: 200, headers: {} });
    mocks.createProcessorForModel.mockReturnValue({
      providerName: 'test',
      processImage: mocks.processImage,
    });
    mocks.decodeImageDimensions.mockReturnValue(null);
    mocks.getScalePreservingFallbackCandidates.mockReturnValue(['real-esrgan-large']);
    mocks.resolveScalePreservingModel.mockReturnValue({
      usedFallback: false,
      modelId: 'real-esrgan',
    });
    mocks.batchCheck.mockResolvedValue({
      allowed: true,
      current: 0,
      limit: 5,
      resetAt: new Date(Date.now() + 60_000),
    });
    mocks.batchRelease.mockResolvedValue(true);
    mocks.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: profile(), error: null }),
          maybeSingle: async () => ({ data: { user_id: 'user-1' }, error: null }),
        }),
      }),
    }));
    mocks.ensureProfile.mockImplementation((_req, _userId, rawProfile) => rawProfile);
    mocks.getModelForTier.mockReturnValue('real-esrgan');
    mocks.modelIdToTier.mockReturnValue('quick');
    mocks.getModelsByTier.mockReturnValue([]);
    mocks.recommendModel.mockReturnValue({ recommendedModel: 'real-esrgan' });
    mocks.analyze.mockResolvedValue({
      recommendedModel: 'real-esrgan',
      issues: [],
      enhancementPrompt: undefined,
    });
    mocks.calculateCredits.mockReturnValue({
      finalCredits: 1,
      credits: 1,
      effectiveResolution: undefined,
      pricingModel: 'flat',
      providerCostUsd: 0.002,
    });
    mocks.resolveResolution.mockReturnValue(undefined);
    mocks.getMaxInputPixels.mockReturnValue(Number.MAX_SAFE_INTEGER);
    mocks.resolveUpscaleInput.mockResolvedValue({
      imageReference: 'https://storage.example/signed-input?token=abc',
      validationImageData: 'iVBORw0KGgoAAAANSUhEUg==',
      sizeBytes: 1024,
      mimeType: 'image/jpeg',
    });
    mocks.removeUpscaleInput.mockResolvedValue(undefined);
    mocks.getModel.mockImplementation((modelId: string) => ({
      provider: 'gemini',
      isEnabled: true,
      minTier: 'free',
      supportedScales: [2],
      tierRestriction: null,
      costPerRun: modelId === 'real-esrgan-large' ? 0.0047 : 0.0017,
      maxOutputResolution: 4096 * 4096,
    }));
    mocks.parseUpscale.mockReturnValue({
      storagePath: 'user-1/11111111-1111-4111-8111-111111111111.jpg',
      jobId: '11111111-1111-4111-8111-111111111111',
      mimeType: 'image/jpeg',
      config: {
        qualityTier: 'quick',
        scale: 2,
        additionalOptions: { smartAnalysis: false, enhance: true },
      },
    });
  });

  it.each([
    ['1712x1223', 1712, 1223],
    ['2235x938', 2235, 938],
  ])(
    'rejects Quick 4x %s before async admission because it exceeds the 4096x4096 output contract',
    async (_label, width, height) => {
      const oneCreditProfile = profile({ subscription_credits_balance: 10 });
      mocks.from.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            single: async () => ({ data: oneCreditProfile, error: null }),
            maybeSingle: async () => ({ data: { user_id: 'user-1' }, error: null }),
          }),
        }),
      }));
      mocks.parseUpscale.mockReturnValue({
        storagePath: 'user-1/44444444-4444-4444-8444-444444444444.jpg',
        jobId: '44444444-4444-4444-8444-444444444444',
        mimeType: 'image/jpeg',
        config: {
          qualityTier: 'quick',
          scale: 4,
          additionalOptions: { smartAnalysis: false, enhance: true },
        },
      });
      mocks.decodeImageDimensions.mockReturnValue({ width, height });
      mocks.getMaxInputPixels.mockReturnValue(2_096_704);
      mocks.getModel.mockReturnValue({
        provider: 'replicate',
        isEnabled: true,
        supportedScales: [2, 4],
        tierRestriction: null,
        capabilities: ['upscale'],
        displayName: 'Upscale',
        maxOutputResolution: 4096 * 4096,
      });

      const response = await POST(request());
      const body = await response.json();

      expect(response.status).toBe(422);
      expect(body).toMatchObject({
        error: {
          code: 'IMAGE_TOO_LARGE',
          details: {
            width,
            height,
            pixels: width * height,
            maxPixels: 1_048_576,
          },
        },
      });
      expect(mocks.asyncStart).not.toHaveBeenCalled();
      expect(mocks.batchCheck).not.toHaveBeenCalled();
      expect(mocks.processImage).not.toHaveBeenCalled();
    }
  );

  it('admits a valid Clarity Pro 1000x1000 8x request under the dedicated 64 MP policy', async () => {
    const paidProfile = profile({ purchased_credits_balance: 50 });
    mocks.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: paidProfile, error: null }),
          maybeSingle: async () => ({ data: { user_id: 'user-1' }, error: null }),
        }),
      }),
    }));
    mocks.parseUpscale.mockReturnValue({
      storagePath: 'user-1/55555555-5555-4555-8555-555555555555.jpg',
      jobId: '55555555-5555-4555-8555-555555555555',
      mimeType: 'image/jpeg',
      resolvedModel: 'clarity-pro-upscaler',
      config: {
        qualityTier: 'clarity-pro',
        scale: 8,
        additionalOptions: { smartAnalysis: false, enhance: true, enhanceFaces: true },
      },
    });
    mocks.decodeImageDimensions.mockReturnValue({ width: 1000, height: 1000 });
    mocks.getModelForTier.mockReturnValue('clarity-pro-upscaler');
    mocks.modelIdToTier.mockReturnValue('clarity-pro');
    mocks.getMaxInputPixels.mockReturnValue(4_000_000);
    mocks.resolveScalePreservingModel.mockReturnValue({
      usedFallback: false,
      modelId: 'clarity-pro-upscaler',
    });
    mocks.getModel.mockReturnValue({
      provider: 'replicate',
      isEnabled: true,
      supportedScales: [2, 4, 8],
      tierRestriction: 'hobby',
      capabilities: ['upscale', 'face-enhancement'],
      displayName: 'Clarity Pro',
      costPerRun: 0.03,
      maxOutputResolution: 4096 * 4096,
    });
    mocks.calculateCredits.mockReturnValue({
      finalCredits: 3,
      credits: 3,
      effectiveResolution: undefined,
      pricingModel: 'output-megapixel',
      providerCostUsd: 0.03,
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(202);
    expect(body).toMatchObject({ success: true, jobId: '11111111-1111-4111-8111-111111111111' });
    expect(mocks.asyncStart).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: 'clarity-pro-upscaler',
        resolvedTier: 'clarity-pro',
        creditCost: 3,
      })
    );
    expect(mocks.batchCheck).not.toHaveBeenCalled();
    expect(mocks.processImage).not.toHaveBeenCalled();
  });

  it('returns account setup pending for a provisional zero profile', async () => {
    mocks.setupPending.mockReturnValue(true);

    const response = await POST(request());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'ACCOUNT_SETUP_PENDING' },
    });
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expect(mocks.batchCheck).not.toHaveBeenCalled();
    expect(mocks.processImage).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it('reads the grant decision before the credit profile', async () => {
    const reads: string[] = [];
    mocks.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          single: async () => {
            reads.push(table);
            return { data: profile(), error: null };
          },
          maybeSingle: async () => {
            reads.push(table);
            return { data: null, error: null };
          },
        }),
      }),
    }));
    mocks.setupPending.mockReturnValue(true);

    const response = await POST(request());

    expect(response.status).toBe(409);
    expect(reads).toEqual(['free_credit_grants', 'profiles']);
  });

  it('returns INSUFFICIENT_CREDITS at zero free credits', async () => {
    const response = await POST(request());

    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INSUFFICIENT_CREDITS', details: { required: 1, available: 0 } },
    });
    expect(mocks.track).toHaveBeenCalledWith(
      'credit_wall_shown',
      {
        source: 'server_402',
        requiredCredits: 1,
        currentBalance: 0,
        deficit: 1,
      },
      { apiKey: 'test-key', userId: 'user-1' }
    );
  });

  it('keeps INSUFFICIENT_CREDITS for a paid user with zero current balance', async () => {
    const paidZeroProfile = profile({ subscription_status: 'active', subscription_tier: 'hobby' });
    mocks.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: paidZeroProfile, error: null }),
          maybeSingle: async () => ({ data: { user_id: 'user-1' }, error: null }),
        }),
      }),
    }));

    const response = await POST(request());

    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INSUFFICIENT_CREDITS', details: { required: 1, available: 0 } },
    });
  });

  it('keeps INSUFFICIENT_CREDITS for a former paid plan with zero current balance', async () => {
    const formerPaidProfile = profile({
      subscription_status: 'canceled',
      subscription_tier: 'hobby',
    });
    mocks.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: formerPaidProfile, error: null }),
          maybeSingle: async () => ({ data: { user_id: 'user-1' }, error: null }),
        }),
      }),
    }));

    const response = await POST(request());

    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INSUFFICIENT_CREDITS' },
    });
  });

  it('serves maintenance before consuming quota while the circuit is open', async () => {
    mocks.providerAvailability.mockResolvedValue({
      available: false,
      status: 'open',
      retryAt: new Date('2026-07-26T20:00:00Z'),
    });

    const response = await POST(request());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: {
        code: 'AI_UNAVAILABLE',
        message:
          'Image processing is temporarily unavailable due to a provider issue. Your credits have not been charged. Please try again shortly or contact our support team.',
        details: {
          providerUnavailable: true,
          suppressPurchaseCtas: true,
          retryAt: '2026-07-26T20:00:00.000Z',
        },
      },
    });
    expect(mocks.batchCheck).not.toHaveBeenCalled();
    expect(mocks.processImage).not.toHaveBeenCalled();
  });
});
