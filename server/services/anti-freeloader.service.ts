import { getRegionTier } from '@/lib/anti-freeloader/region-classifier';
import { serverEnv } from '@shared/config/env';
import { NextRequest } from 'next/server';

export interface IAntiFreeloaderProfile {
  subscription_status?: string | null;
  subscription_tier?: string | null;
  subscription_credits_balance?: number | null;
  purchased_credits_balance?: number | null;
  is_flagged_freeloader?: boolean | null;
  region_tier?: string | null;
  signup_country?: string | null;
}

export function getRequestCountry(req: NextRequest): string | null {
  return (
    req.headers.get('CF-IPCountry') ||
    req.headers.get('cf-ipcountry') ||
    (serverEnv.ENV !== 'production' ? req.headers.get('x-test-country') : null) ||
    // Local dev has no Cloudflare edge to set CF-IPCountry; without a country the
    // setup route must return ACCOUNT_SETUP_PENDING forever. Never applies in prod/test.
    (serverEnv.ENV === 'development' ? 'US' : null)
  );
}

export function getRequestIp(req: NextRequest): string | null {
  const forwardedFor = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (
    req.headers.get('CF-Connecting-IP') ||
    req.headers.get('cf-connecting-ip') ||
    forwardedFor ||
    null
  );
}

/**
 * Derives anti-freeloader fields in-memory. Callers persist them (account setup writes to D1).
 */
export async function ensureAntiFreeloaderProfile(
  req: NextRequest,
  userId: string,
  profile: IAntiFreeloaderProfile | null
): Promise<IAntiFreeloaderProfile | null> {
  if (!profile) {
    return null;
  }

  const country = getRequestCountry(req);
  const updates: Partial<IAntiFreeloaderProfile> = {};

  if (!profile.signup_country && country) {
    updates.signup_country = country;
  }

  if (!profile.region_tier && country) {
    updates.region_tier = getRegionTier(country);
  }

  return { ...profile, ...updates };
}
