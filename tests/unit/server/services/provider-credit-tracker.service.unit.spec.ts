import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { AIProvider, EmailProvider } from '@shared/types/provider-adapter.types';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  increment: vi.fn(),
  reset: vi.fn(),
  database: { prepare: vi.fn(), batch: vi.fn() },
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => mocks.database,
}));
vi.mock('@server/cloudflare/email-provider-usage', () => ({
  readEmailProviderUsage: mocks.read,
  incrementEmailProviderUsage: mocks.increment,
  resetEmailProviderUsage: mocks.reset,
}));

import {
  ProviderCreditTracker,
  getProviderCreditTracker,
} from '@server/services/provider-credit-tracker.service';

function emailUsage(overrides: Record<string, unknown> = {}) {
  return {
    provider: EmailProvider.BREVO,
    todayRequests: 0,
    monthCredits: 0,
    lastDailyReset: '2026-12-05T00:00:00.000Z',
    lastMonthlyReset: '2026-12-01T00:00:00.000Z',
    totalRequests: 0,
    totalCredits: 0,
    ...overrides,
  };
}

describe('ProviderCreditTracker', () => {
  let tracker: ProviderCreditTracker;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.read.mockResolvedValue(emailUsage());
    mocks.reset.mockResolvedValue(undefined);
    tracker = new ProviderCreditTracker();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getProviderLimits', () => {
    it('should return correct limits for REPLICATE AI provider', () => {
      const limits = tracker.getProviderLimits(AIProvider.REPLICATE);

      expect(limits).toEqual({
        dailyRequests: 0,
        monthlyCredits: 0,
        hardLimit: false,
        resetTimezone: 'UTC',
      });
    });

    it('should return correct limits for GEMINI AI provider', () => {
      const limits = tracker.getProviderLimits(AIProvider.GEMINI);

      expect(limits).toEqual({
        dailyRequests: 500,
        monthlyCredits: 15000,
        hardLimit: true,
        resetTimezone: 'UTC',
      });
    });

    it('should return correct limits for STABILITY_AI AI provider', () => {
      const limits = tracker.getProviderLimits(AIProvider.STABILITY_AI);

      expect(limits).toEqual({
        dailyRequests: 0,
        monthlyCredits: 0,
        hardLimit: false,
        resetTimezone: 'UTC',
      });
    });

    it('should return correct limits for OPENAI AI provider', () => {
      const limits = tracker.getProviderLimits(AIProvider.OPENAI);

      expect(limits).toEqual({
        dailyRequests: 0,
        monthlyCredits: 0,
        hardLimit: false,
        resetTimezone: 'UTC',
      });
    });

    it('should return correct limits for BREVO email provider', () => {
      const limits = tracker.getProviderLimits(EmailProvider.BREVO);

      expect(limits).toEqual({
        dailyRequests: 300,
        monthlyCredits: 9000,
        hardLimit: true,
        resetTimezone: 'UTC',
      });
    });

    it('tracks cloudflare email usage limits', () => {
      const limits = tracker.getProviderLimits(EmailProvider.CLOUDFLARE);

      expect(limits).toEqual({
        dailyRequests: 0,
        monthlyCredits: 3000,
        hardLimit: true,
        resetTimezone: 'UTC',
      });
    });

    it('should return correct limits for RESEND email provider', () => {
      const limits = tracker.getProviderLimits(EmailProvider.RESEND);

      expect(limits).toEqual({
        dailyRequests: 100,
        monthlyCredits: 3000,
        hardLimit: true,
        resetTimezone: 'UTC',
      });
    });

    it('should return default limits for unknown provider', () => {
      const limits = tracker.getProviderLimits('unknown' as AIProvider);

      expect(limits).toEqual({
        dailyRequests: 0,
        monthlyCredits: 0,
        hardLimit: false,
        resetTimezone: 'UTC',
      });
    });
  });

  describe('isProviderAvailable', () => {
    it('should return true for providers with no limits', async () => {
      await expect(tracker.isProviderAvailable(AIProvider.REPLICATE)).resolves.toBe(true);
      expect(mocks.read).not.toHaveBeenCalled();
    });

    it('should return true for an email provider within its daily and monthly limits', async () => {
      mocks.read.mockResolvedValue(emailUsage({ todayRequests: 299, monthCredits: 8999 }));

      await expect(tracker.isProviderAvailable(EmailProvider.BREVO)).resolves.toBe(true);
      expect(mocks.read).toHaveBeenCalledWith(
        mocks.database,
        EmailProvider.BREVO,
        expect.any(Date)
      );
    });

    it('should return false when the daily limit is exceeded', async () => {
      mocks.read.mockResolvedValue(emailUsage({ todayRequests: 300 }));

      await expect(tracker.isProviderAvailable(EmailProvider.BREVO)).resolves.toBe(false);
    });

    it('should return false when the monthly limit is exceeded', async () => {
      mocks.read.mockResolvedValue(emailUsage({ monthCredits: 9000 }));

      await expect(tracker.isProviderAvailable(EmailProvider.BREVO)).resolves.toBe(false);
    });

    it('should ignore the daily cap for a provider that only has a monthly cap', async () => {
      mocks.read.mockResolvedValue(
        emailUsage({ provider: EmailProvider.CLOUDFLARE, todayRequests: 5000, monthCredits: 10 })
      );

      await expect(tracker.isProviderAvailable(EmailProvider.CLOUDFLARE)).resolves.toBe(true);
    });

    it('should leave AI providers available because only email usage is metered', async () => {
      await expect(tracker.isProviderAvailable(AIProvider.GEMINI)).resolves.toBe(true);
      expect(mocks.read).not.toHaveBeenCalled();
    });
  });

  describe('incrementUsage', () => {
    it('should meter an email provider through D1 with its limits', async () => {
      mocks.increment.mockResolvedValue({
        success: true,
        dailyRemaining: 250,
        monthlyRemaining: 8500,
      });

      const result = await tracker.incrementUsage(EmailProvider.BREVO, 1, 5);

      expect(result).toEqual({ success: true, dailyRemaining: 250, monthlyRemaining: 8500 });
      expect(mocks.increment).toHaveBeenCalledWith(
        mocks.database,
        EmailProvider.BREVO,
        expect.any(Date),
        tracker.getProviderLimits(EmailProvider.BREVO),
        1,
        5
      );
    });

    it('should use default values when requests and credits are not provided', async () => {
      mocks.increment.mockResolvedValue({ success: true, dailyRemaining: 1, monthlyRemaining: 1 });

      await tracker.incrementUsage(EmailProvider.RESEND);

      expect(mocks.increment).toHaveBeenCalledWith(
        mocks.database,
        EmailProvider.RESEND,
        expect.any(Date),
        expect.anything(),
        1,
        0
      );
    });

    it('should not meter AI providers', async () => {
      await expect(tracker.incrementUsage(AIProvider.GEMINI, 1, 10)).resolves.toEqual({
        success: true,
        dailyRemaining: null,
        monthlyRemaining: null,
      });
      expect(mocks.increment).not.toHaveBeenCalled();
    });

    it('should report a failed increment without throwing', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.increment.mockRejectedValue(new Error('D1 unavailable'));

      await expect(tracker.incrementUsage(EmailProvider.BREVO)).resolves.toEqual({
        success: false,
        dailyRemaining: null,
        monthlyRemaining: null,
        error: 'D1 unavailable',
      });
      expect(error).toHaveBeenCalled();
    });

    it('should report an unknown failure reason for a non-Error rejection', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.increment.mockRejectedValue('boom');

      const result = await tracker.incrementUsage(EmailProvider.BREVO);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unknown error');
    });
  });

  describe('getProviderUsage', () => {
    it('should read email provider usage from D1', async () => {
      mocks.read.mockResolvedValue(emailUsage({ todayRequests: 12, monthCredits: 340 }));

      await expect(tracker.getProviderUsage(EmailProvider.BREVO)).resolves.toEqual(
        expect.objectContaining({
          provider: EmailProvider.BREVO,
          todayRequests: 12,
          monthCredits: 340,
        })
      );
    });

    it('should return zero usage for an AI provider without reading D1', async () => {
      const usage = await tracker.getProviderUsage(AIProvider.GEMINI);

      expect(usage).toEqual(
        expect.objectContaining({
          provider: AIProvider.GEMINI,
          todayRequests: 0,
          monthCredits: 0,
          totalRequests: 0,
          totalCredits: 0,
        })
      );
      expect(mocks.read).not.toHaveBeenCalled();
    });

    it('should return usage for every AI provider', async () => {
      const usageMap = await tracker.getAllProvidersUsage();

      expect(Object.keys(usageMap)).toHaveLength(Object.values(AIProvider).length);
    });
  });

  describe.each([
    ['resetDailyCounters', 'daily'],
    ['resetMonthlyCounters', 'monthly'],
  ] as const)('%s', (method, window) => {
    it('should reset the email provider window in D1', async () => {
      await tracker[method](EmailProvider.BREVO);

      expect(mocks.reset).toHaveBeenCalledWith(
        mocks.database,
        EmailProvider.BREVO,
        expect.any(Date),
        window
      );
    });

    it('should do nothing for AI providers', async () => {
      await tracker[method](AIProvider.GEMINI);

      expect(mocks.reset).not.toHaveBeenCalled();
    });

    it('should log and continue when the reset fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.reset.mockRejectedValue(new Error('D1 unavailable'));

      await expect(tracker[method](EmailProvider.BREVO)).resolves.toBeUndefined();
      expect(error).toHaveBeenCalled();
    });
  });

  describe('logProviderUsage', () => {
    it('should log provider usage information', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      tracker.logProviderUsage(AIProvider.GEMINI);
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(consoleSpy).toHaveBeenCalledWith(
        '[ProviderTracker] gemini:',
        expect.objectContaining({
          daily: expect.any(String),
          monthly: expect.any(String),
          available: expect.any(Boolean),
        })
      );
    });

    it('should handle providers with no limits', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      tracker.logProviderUsage(AIProvider.REPLICATE);
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(consoleSpy).toHaveBeenCalledWith(
        '[ProviderTracker] replicate:',
        expect.objectContaining({ daily: '0/∞', monthly: '0/∞' })
      );
    });
  });

  describe('getProviderCreditTracker singleton', () => {
    it('should return same instance on multiple calls', () => {
      expect(getProviderCreditTracker()).toBe(getProviderCreditTracker());
    });

    it('should create new instance if none exists', () => {
      expect(getProviderCreditTracker()).toBeInstanceOf(ProviderCreditTracker);
    });
  });

  describe('edge cases', () => {
    it('should handle null provider gracefully', () => {
      expect(tracker.getProviderLimits(null as unknown as AIProvider)).toEqual({
        dailyRequests: 0,
        monthlyCredits: 0,
        hardLimit: false,
        resetTimezone: 'UTC',
      });
    });

    it('should handle undefined provider gracefully', () => {
      expect(tracker.getProviderLimits(undefined as unknown as AIProvider)).toEqual({
        dailyRequests: 0,
        monthlyCredits: 0,
        hardLimit: false,
        resetTimezone: 'UTC',
      });
    });

    it('should pass zero, negative and very large increments to the D1 meter unchanged', async () => {
      mocks.increment.mockResolvedValue({ success: true, dailyRemaining: 0, monthlyRemaining: 0 });

      await tracker.incrementUsage(EmailProvider.BREVO, 0, 0);
      await tracker.incrementUsage(EmailProvider.BREVO, -1, -10);
      await tracker.incrementUsage(
        EmailProvider.BREVO,
        Number.MAX_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER
      );

      expect(mocks.increment.mock.calls.map(call => call.slice(4))).toEqual([
        [0, 0],
        [-1, -10],
        [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      ]);
    });
  });
});
