/**
 * Pricing Bandit Service Tests
 *
 * Tests Thompson Sampling arm selection, Beta distribution sampling,
 * conversion recording, and fallback behavior.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sampleBeta, selectBanditArm, recordBanditConversion } from '@/lib/pricing-bandit';

// ─── Mocks ────────────────────────────────────────────────────────────────────

const mockBatch = vi.fn();
const mockPrepare = vi.fn();
const mockBind = vi.fn();
const mockImpression = vi.fn();
const mockConversion = vi.fn();

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => ({ prepare: mockPrepare, batch: mockBatch }),
}));
vi.mock('@server/cloudflare/bandits.mjs', () => ({
  recordD1PricingImpression: (...args: unknown[]) => mockImpression(...args),
  recordD1PricingConversion: (...args: unknown[]) => mockConversion(...args),
}));

function useArms(arms: unknown[]) {
  mockBatch.mockResolvedValue([{ results: arms }]);
}

// ─── sampleBeta ───────────────────────────────────────────────────────────────

describe('sampleBeta', () => {
  it('returns value between 0 and 1', () => {
    for (let i = 0; i < 100; i++) {
      const sample = sampleBeta(1, 1);
      expect(sample).toBeGreaterThanOrEqual(0);
      expect(sample).toBeLessThanOrEqual(1);
    }
  });

  it('Beta(1,1) is approximately uniform — mean near 0.5', () => {
    const N = 2000;
    let sum = 0;
    for (let i = 0; i < N; i++) sum += sampleBeta(1, 1);
    const mean = sum / N;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it('Beta(10,1) is skewed high — mean near 10/11 ≈ 0.91', () => {
    const N = 2000;
    let sum = 0;
    for (let i = 0; i < N; i++) sum += sampleBeta(10, 1);
    const mean = sum / N;
    expect(mean).toBeGreaterThan(0.85);
    expect(mean).toBeLessThan(0.97);
  });

  it('Beta(1,10) is skewed low — mean near 1/11 ≈ 0.09', () => {
    const N = 2000;
    let sum = 0;
    for (let i = 0; i < N; i++) sum += sampleBeta(1, 10);
    const mean = sum / N;
    expect(mean).toBeGreaterThan(0.03);
    expect(mean).toBeLessThan(0.16);
  });

  it('high-conversion arm (50/100) scores above low-conversion arm (5/100) most of the time', () => {
    let highWins = 0;
    const N = 1000;
    for (let i = 0; i < N; i++) {
      // 50 conversions out of 100 impressions
      const highArm = sampleBeta(51, 51);
      // 5 conversions out of 100 impressions
      const lowArm = sampleBeta(6, 96);
      if (highArm > lowArm) highWins++;
    }
    // High-conversion arm should win most of the time (>90%)
    expect(highWins / N).toBeGreaterThan(0.9);
  });
});

// ─── selectBanditArm ─────────────────────────────────────────────────────────

describe('selectBanditArm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBind.mockReturnValue('statement');
    mockPrepare.mockReturnValue({ bind: mockBind });
    mockImpression.mockResolvedValue(undefined);
    mockConversion.mockResolvedValue(undefined);
  });

  it('returns null for standard region', async () => {
    const result = await selectBanditArm('standard');
    expect(result).toBeNull();
    expect(mockPrepare).not.toHaveBeenCalled();
  });

  it('returns null when DB query fails', async () => {
    mockBatch.mockRejectedValue(new Error('DB error'));

    const result = await selectBanditArm('south_asia');
    expect(result).toBeNull();
    expect(mockImpression).not.toHaveBeenCalled();
  });

  it('returns null when no active arms exist', async () => {
    useArms([]);

    const result = await selectBanditArm('south_asia');
    expect(result).toBeNull();
    expect(mockBind).toHaveBeenCalledWith('south_asia');
  });

  it('returns a valid IBanditResult when arms exist', async () => {
    const arms = [
      {
        id: 1,
        region: 'south_asia',
        discount_percent: 50,
        impressions: 0,
        conversions: 0,
        revenue_cents: 0,
      },
      {
        id: 2,
        region: 'south_asia',
        discount_percent: 65,
        impressions: 0,
        conversions: 0,
        revenue_cents: 0,
      },
    ];

    useArms(arms);

    const result = await selectBanditArm('south_asia');
    expect(result).not.toBeNull();
    expect(result!.isBanditArm).toBe(true);
    expect([1, 2]).toContain(result!.armId);
    expect([50, 65]).toContain(result!.discountPercent);
    expect(mockImpression).toHaveBeenCalledWith(expect.anything(), result!.armId);
  });

  it('selected armId matches arm discountPercent', async () => {
    const arms = [
      {
        id: 10,
        region: 'latam',
        discount_percent: 35,
        impressions: 10,
        conversions: 5,
        revenue_cents: 5000,
      },
      {
        id: 11,
        region: 'latam',
        discount_percent: 55,
        impressions: 10,
        conversions: 1,
        revenue_cents: 800,
      },
    ];

    useArms(arms);

    // Run many times: selected arm's discountPercent must match its id
    for (let i = 0; i < 20; i++) {
      const result = await selectBanditArm('latam');
      expect(result).not.toBeNull();
      if (result!.armId === 10) expect(result!.discountPercent).toBe(35);
      if (result!.armId === 11) expect(result!.discountPercent).toBe(55);
    }
  });

  it('strongly favors high-revenue arm after sufficient data', async () => {
    // Arm 1: 50% discount, 40 conversions / 100 impressions, high revenue
    // Arm 2: 80% discount, 2 conversions / 100 impressions, low revenue
    const arms = [
      {
        id: 20,
        region: 'africa',
        discount_percent: 50,
        impressions: 100,
        conversions: 40,
        revenue_cents: 200000,
      },
      {
        id: 21,
        region: 'africa',
        discount_percent: 80,
        impressions: 100,
        conversions: 2,
        revenue_cents: 2000,
      },
    ];

    useArms(arms);

    let arm20Wins = 0;
    const N = 50;
    for (let i = 0; i < N; i++) {
      const result = await selectBanditArm('africa');
      if (result!.armId === 20) arm20Wins++;
    }
    // High-revenue arm should win the vast majority of the time
    expect(arm20Wins / N).toBeGreaterThan(0.8);
  });
});

// ─── recordBanditConversion ───────────────────────────────────────────────────

describe('recordBanditConversion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConversion.mockResolvedValue(undefined);
  });

  it('records the conversion and revenue for the arm once per purchase', async () => {
    await recordBanditConversion(5, 900, 'purchase_1');
    expect(mockConversion).toHaveBeenCalledWith(expect.anything(), 5, 900, 'purchase_1');
  });

  it('does not record a conversion without a purchase identifier', async () => {
    await expect(recordBanditConversion(5, 900)).resolves.toBeUndefined();
    expect(mockConversion).not.toHaveBeenCalled();
  });

  it('handles a D1 counter error gracefully without throwing', async () => {
    mockConversion.mockRejectedValue(new Error('DB error'));

    await expect(recordBanditConversion(1, 500, 'purchase_2')).resolves.toBeUndefined();
  });
});
