import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  flush: vi.fn(),
}));

vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: () => ({
    authority: { claimFreeCreditGrant: mocks.claim, flush: mocks.flush },
    env: {},
  }),
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: { ENV: 'test' },
}));

import { getFreeCreditsForTier } from '@/lib/anti-freeloader/region-classifier';
import {
  claimFreeCreditGrant,
  getFreeCreditGrantIdentity,
} from '@server/services/free-credit-grant.service';

function makeRequest(ip = '203.0.113.42', userAgent = 'test browser'): NextRequest {
  return new NextRequest('http://localhost/api/users/setup', {
    headers: {
      'CF-Connecting-IP': ip,
      'user-agent': userAgent,
    },
  });
}

describe('free credit grants', () => {
  it('passes the request identity only to the service-role hashing RPC', () => {
    expect(getFreeCreditGrantIdentity(makeRequest())).toEqual({
      ip: '203.0.113.42',
      userAgent: 'test browser',
    });
  });

  it('calls the credit authority with the region allowance', async () => {
    mocks.claim.mockResolvedValue({
      grantedCredits: 3,
      existingGrant: false,
      matchedAccountCount: 1,
      newTotalBalance: 3,
    });

    const result = await claimFreeCreditGrant(
      makeRequest(),
      '00000000-0000-4000-8000-000000000001',
      'standard'
    );

    expect(mocks.claim).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
      '203.0.113.42',
      'test browser',
      getFreeCreditsForTier('standard')
    );
    expect(mocks.flush).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      grantedCredits: 3,
      existingGrant: false,
      matchedAccountCount: 1,
      newTotalBalance: 3,
    });
  });
});
