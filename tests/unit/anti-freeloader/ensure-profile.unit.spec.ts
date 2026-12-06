import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@shared/config/env', () => ({
  serverEnv: { ENV: 'test' },
}));

import {
  ensureAntiFreeloaderProfile,
  type IAntiFreeloaderProfile,
} from '@server/services/anti-freeloader.service';

function makeReq(country?: string, ip?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (country) headers['x-test-country'] = country;
  if (ip) headers['CF-Connecting-IP'] = ip;
  return new NextRequest('http://localhost/api/upscale', { method: 'POST', headers });
}

function makeProfile(overrides: Partial<IAntiFreeloaderProfile> = {}): IAntiFreeloaderProfile {
  return {
    region_tier: null,
    subscription_tier: null,
    subscription_credits_balance: 0,
    purchased_credits_balance: 0,
    is_flagged_freeloader: false,
    signup_country: null,
    ...overrides,
  };
}

describe('ensureAntiFreeloaderProfile', () => {
  it('derives region metadata from the request without a raw IP or credit balance', async () => {
    const result = await ensureAntiFreeloaderProfile(
      makeReq('US', '203.0.113.42'),
      'uid-1',
      makeProfile()
    );

    expect(result).toMatchObject({ region_tier: 'standard', signup_country: 'US' });
    expect(JSON.stringify(result)).not.toContain('203.0.113.42');
    expect(result).not.toHaveProperty('signup_ip');
  });

  it('derives a restricted tier for a restricted country', async () => {
    const result = await ensureAntiFreeloaderProfile(
      makeReq('BR', '203.0.113.42'),
      'uid-2',
      makeProfile()
    );

    expect(result).toMatchObject({ region_tier: 'restricted', signup_country: 'BR' });
  });

  it('keeps an already classified profile unchanged', async () => {
    const profile = makeProfile({ region_tier: 'standard', signup_country: 'US' });
    expect(await ensureAntiFreeloaderProfile(makeReq('BR'), 'uid-3', profile)).toMatchObject({
      region_tier: 'standard',
      signup_country: 'US',
    });
  });
});
