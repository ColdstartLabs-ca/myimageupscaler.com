import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  cloudflare: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.cloudflare }));

vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: () => ({ insert: mocks.insert }),
  },
}));

import { recordProcessingCostTelemetry } from '@server/services/cost-telemetry.service';

describe('processing cost telemetry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insert.mockResolvedValue({ error: null });
    mocks.cloudflare.mockReturnValue(undefined);
  });

  it('should record model, resolution and provider cost for each run', async () => {
    await recordProcessingCostTelemetry({
      userId: 'user-1',
      jobId: 'job-1',
      outputImagePath: 'https://example.com/output.png',
      attribution: {
        modelId: 'nano-banana-pro',
        qualityTier: 'ultra',
        scale: 2,
        effectiveResolution: '4K',
        providerCostUsd: 0.3,
        creditsCharged: 25,
        pricingModel: 'per-resolution',
      },
    });

    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-1',
        status: 'completed',
        model_id: 'nano-banana-pro',
        quality_tier: 'ultra',
        scale: 2,
        effective_resolution: '4K',
        provider_cost_usd: 0.3,
        credits_charged: 25,
        credits_used: 25,
        settings: {
          provider_job_id: 'job-1',
          pricing_model: 'per-resolution',
        },
      })
    );
  });

  it('routes completed cost rows exclusively to the configured preview database', async () => {
    const batch = vi.fn().mockResolvedValue([{ results: [] }]);
    const bind = vi.fn().mockReturnValue('prepared statement');
    const prepare = vi.fn().mockReturnValue({ bind });
    mocks.cloudflare.mockReturnValue({
      env: { PROCESSING_JOBS_ON_D1: '1', APP_DB: { batch, prepare } },
    });
    await recordProcessingCostTelemetry({
      userId: 'preview-owner',
      jobId: 'preview-job',
      attribution: {
        modelId: 'real-esrgan',
        qualityTier: 'quick',
        scale: 2,
        providerCostUsd: 0.0017,
        creditsCharged: 1,
        pricingModel: 'flat',
      },
    });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO processing_jobs'));
    expect(batch).toHaveBeenCalledWith(['prepared statement']);
    expect(bind.mock.calls[0]).toEqual(
      expect.arrayContaining([
        'preview-owner',
        'completed',
        'inline://redacted',
        0.0017,
        expect.stringContaining('"provider_job_id":"preview-job"'),
      ])
    );
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('should not fail the run when telemetry insert throws', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.insert.mockRejectedValue(new Error('telemetry unavailable'));

    await expect(
      recordProcessingCostTelemetry({
        userId: 'user-1',
        jobId: 'job-2',
        attribution: {
          modelId: 'real-esrgan',
          qualityTier: 'quick',
          scale: 2,
          providerCostUsd: 0.0017,
          creditsCharged: 1,
          pricingModel: 'flat',
        },
      })
    ).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to record processing cost telemetry:',
      expect.any(Error)
    );

    consoleError.mockRestore();
  });

  it('should persist safe per-attempt provider attribution without double charging credits', async () => {
    await recordProcessingCostTelemetry({
      userId: 'user-1',
      jobId: 'prediction-recovery',
      attribution: {
        modelId: 'real-esrgan-large',
        qualityTier: 'quick',
        scale: 2,
        providerCostUsd: 0.0064,
        creditsCharged: 10,
        pricingModel: 'flat',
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

    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        model_id: 'real-esrgan-large',
        provider_cost_usd: 0.0064,
        credits_charged: 10,
        settings: {
          provider_job_id: 'prediction-recovery',
          pricing_model: 'flat',
          attempt_count: 2,
          attempts: [
            expect.objectContaining({
              modelId: 'real-esrgan',
              predictionId: 'prediction-primary',
              providerCostUsd: 0.0017,
            }),
            expect.objectContaining({
              modelId: 'real-esrgan-large',
              predictionId: 'prediction-recovery',
              providerCostUsd: 0.0047,
            }),
          ],
        },
      })
    );
  });

  it('should mark failed provider attempts as refunded while retaining the quoted amount', async () => {
    await recordProcessingCostTelemetry({
      userId: 'user-1',
      jobId: 'prediction-failed',
      status: 'failed',
      attribution: {
        modelId: 'real-esrgan-large',
        qualityTier: 'quick',
        scale: 2,
        providerCostUsd: 0.0064,
        creditsCharged: 0,
        quotedCredits: 10,
        pricingModel: 'flat',
        attempts: [
          {
            modelId: 'real-esrgan',
            modelVersion: 'nightmareai/real-esrgan:test-version',
            predictionId: 'prediction-primary',
            status: 'failed',
            providerCostUsd: 0.0017,
            failureCode: 'PROVIDER_UNAVAILABLE',
          },
        ],
      },
      failureReason: 'replicate_provider_unavailable',
    });

    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        credits_used: 0,
        credits_charged: 0,
        error_message: 'replicate_provider_unavailable',
        settings: expect.objectContaining({ quoted_credits: 10, attempt_count: 1 }),
        completed_at: null,
      })
    );
  });
});
