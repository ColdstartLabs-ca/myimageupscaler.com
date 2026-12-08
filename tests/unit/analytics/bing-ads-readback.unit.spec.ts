import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  evaluateBingAdsGate,
  parseFirstTouchCookie,
  PREFLIGHT_PATHS,
} = require('../../../scripts/analytics/bing-ads-readback.cjs');

const base = {
  spendUsd: 100,
  clicks: 250,
  signups: 30,
  activated: 10,
  checkouts: 0,
  purchases: 0,
  netRevenueUsd: 0,
};

describe('evaluateBingAdsGate', () => {
  it('computes CPC, signup rate, CAC and ROAS', () => {
    const r = evaluateBingAdsGate({ ...base, spendUsd: 200, purchases: 4, netRevenueUsd: 50 });
    expect(r.cpcUsd).toBeCloseTo(0.8);
    expect(r.signupRate).toBeCloseTo(0.12);
    expect(r.cacUsd).toBe(50);
    expect(r.roas).toBeCloseTo(0.25);
  });

  it('returns null ratios instead of NaN/Infinity on zero denominators', () => {
    const r = evaluateBingAdsGate({ ...base, spendUsd: 0, clicks: 0, signups: 0 });
    expect(r).toMatchObject({ cpcUsd: null, signupRate: null, cacUsd: null, roas: null });
    expect(r.stage).toBe('EARLY');
    expect(r.verdict).toBe('CONTINUE');
  });

  describe('Day 7 ($100)', () => {
    it('HARD_KILL: 0 purchases and < 15 signups', () => {
      expect(evaluateBingAdsGate({ ...base, signups: 14 }).verdict).toBe('HARD_KILL');
    });
    it('15 signups is not the signup hard-kill', () => {
      expect(
        evaluateBingAdsGate({ ...base, signups: 15, activated: 20, checkouts: 3 }).verdict
      ).toBe('CONTINUE');
    });
    it('HARD_KILL: CPC > $0.55 with < 10% click-to-signup, even with a purchase', () => {
      // 100 / 180 = $0.556 CPC, 17 / 180 = 9.4%
      const r = evaluateBingAdsGate({ ...base, clicks: 180, signups: 17, purchases: 1 });
      expect(r.verdict).toBe('HARD_KILL');
    });
    it('CPC exactly $0.55 is not the CPC hard-kill', () => {
      const r = evaluateBingAdsGate({ ...base, clicks: 100 / 0.55, signups: 15, purchases: 1 });
      expect(r.verdict).toBe('CONTINUE');
    });
    it('CONTINUE: >= 1 purchase', () => {
      expect(evaluateBingAdsGate({ ...base, purchases: 1 }).verdict).toBe('CONTINUE');
    });
    it('CONTINUE: 20 activated + 3 checkouts + CPC <= $0.45', () => {
      const r = evaluateBingAdsGate({ ...base, clicks: 100 / 0.45, activated: 20, checkouts: 3 });
      expect(r.verdict).toBe('CONTINUE');
    });
    it('KILL when CPC > $0.45 blocks the activation path', () => {
      const r = evaluateBingAdsGate({ ...base, clicks: 200, activated: 20, checkouts: 3 });
      expect(r.verdict).toBe('KILL');
    });
    it('KILL when neither CONTINUE path is met (19 activated)', () => {
      expect(evaluateBingAdsGate({ ...base, activated: 19, checkouts: 3 }).verdict).toBe('KILL');
    });
  });

  describe('Day 14 ($200)', () => {
    const d14 = { ...base, spendUsd: 200, clicks: 800, signups: 120 };
    it('GO: ROAS >= 0.7 and CAC <= $16', () => {
      const r = evaluateBingAdsGate({ ...d14, purchases: 13, netRevenueUsd: 140 });
      expect(r.stage).toBe('DAY_14');
      expect(r.verdict).toBe('GO');
    });
    it('not GO when CAC > $16 (12 purchases = $16.67)', () => {
      const r = evaluateBingAdsGate({ ...d14, purchases: 12, netRevenueUsd: 200 });
      expect(r.verdict).not.toBe('GO');
    });
    it('CONDITIONAL: >= 15% signup, CPC <= $0.35, 1 purchase, signup->paid < 8%', () => {
      const r = evaluateBingAdsGate({ ...d14, purchases: 1, netRevenueUsd: 15 });
      expect(r.verdict).toBe('CONDITIONAL');
    });
    it('KILL: < 2 purchases when the CONDITIONAL rule fails', () => {
      const r = evaluateBingAdsGate({ ...d14, signups: 100, purchases: 1, netRevenueUsd: 15 });
      expect(r.verdict).toBe('KILL');
    });
    it('KILL: ROAS < 0.4', () => {
      const r = evaluateBingAdsGate({ ...d14, signups: 100, purchases: 3, netRevenueUsd: 79 });
      expect(r.verdict).toBe('KILL');
    });
    it('CONDITIONAL fallback between the KILL and GO bars', () => {
      const r = evaluateBingAdsGate({ ...d14, signups: 100, purchases: 5, netRevenueUsd: 100 });
      expect(r.verdict).toBe('CONDITIONAL');
    });
  });
});

describe('parseFirstTouchCookie', () => {
  it('reads the encoded JSON cookie from a Set-Cookie header', () => {
    const value = encodeURIComponent(
      JSON.stringify({ utmSource: 'bing', utmMedium: 'cpc', landingPage: '/scale/upscale-8x' })
    );
    const header = `miu_first_touch_utm=${value}; Path=/; Max-Age=31536000; SameSite=lax`;
    expect(parseFirstTouchCookie(header)).toMatchObject({ utmSource: 'bing', utmMedium: 'cpc' });
  });
  it('returns null when the cookie is absent or malformed', () => {
    expect(parseFirstTouchCookie('other=1; Path=/')).toBeNull();
    expect(parseFirstTouchCookie('miu_first_touch_utm=%7Bbad')).toBeNull();
    expect(parseFirstTouchCookie(null)).toBeNull();
  });
});

describe('PREFLIGHT_PATHS', () => {
  it('covers the 11 ad-group landing URLs plus the pricing sitelink', () => {
    expect(PREFLIGHT_PATHS).toHaveLength(12);
    expect(new Set(PREFLIGHT_PATHS).size).toBe(12);
  });
});
