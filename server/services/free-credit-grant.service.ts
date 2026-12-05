import { getFreeCreditsForTier, type RegionTier } from '@/lib/anti-freeloader/region-classifier';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { getRequestIp } from '@server/services/anti-freeloader.service';
import { serverEnv } from '@shared/config/env';
import { NextRequest } from 'next/server';

export interface IFreeCreditGrantResult {
  grantedCredits: number;
  existingGrant: boolean;
  matchedAccountCount: number;
  newTotalBalance: number;
}

export interface IFreeCreditGrantIdentity {
  ip: string;
  userAgent: string;
}

/**
 * Raw request identity is passed only to the credit authority, which hashes it
 * with its private salt and never persists the raw values.
 */
export function getFreeCreditGrantIdentity(req: NextRequest): IFreeCreditGrantIdentity {
  const ip = getRequestIp(req);
  if (!ip) {
    throw new Error('Unable to determine signup IP for free credit grant');
  }

  return { ip, userAgent: req.headers.get('user-agent')?.trim().toLowerCase() ?? '' };
}

export async function claimFreeCreditGrant(
  req: NextRequest,
  userId: string,
  tier: RegionTier
): Promise<IFreeCreditGrantResult> {
  // In local development every signup comes from the same machine, so the
  // shared-identity gate would deny credits after two test accounts. Use a
  // per-user identity instead; prod/test keep the real request identity.
  const identity =
    serverEnv.ENV === 'development'
      ? { ip: `dev-${userId}`, userAgent: '' }
      : getFreeCreditGrantIdentity(req);
  const binding = configuredCreditAuthority<{
    claimFreeCreditGrant(
      userId: string,
      ip: string,
      userAgent: string,
      amount: number
    ): Promise<IFreeCreditGrantResult>;
    flush(): Promise<void>;
  }>();
  const grant = await binding.authority.claimFreeCreditGrant(
    userId,
    identity.ip,
    identity.userAgent,
    getFreeCreditsForTier(tier)
  );
  await binding.authority.flush();
  return grant;
}
