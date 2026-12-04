import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { createLogger } from '@server/monitoring/logger';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import {
  ensureAntiFreeloaderProfile,
  type IAntiFreeloaderProfile,
} from '@server/services/anti-freeloader.service';
import { claimFreeCreditGrant } from '@server/services/free-credit-grant.service';
import { serverEnv } from '@shared/config/env';
import { trackServerEvent } from '@server/analytics';
import { normalizeCoreEventProperties } from '@server/analytics/core-event-contract';
import { isFreeTierProfile } from '@/lib/anti-freeloader/check-freeloader';
import { getFreeCreditsForTier, type RegionTier } from '@/lib/anti-freeloader/region-classifier';
import { NextRequest, NextResponse } from 'next/server';

function isRegionTier(value: string | null | undefined): value is RegionTier {
  return value === 'standard' || value === 'restricted' || value === 'paywalled';
}

/**
 * Analytics must never block account setup, but a promise that is neither awaited
 * nor registered with the Workers runtime dies with the response. Local Next.js and
 * unit tests have no execution context; there the promise simply runs unawaited.
 */
function runAfterResponse(promise: Promise<unknown>): void {
  try {
    getCloudflareContext().ctx.waitUntil(promise);
  } catch {
    // No Workers execution context: nothing to keep the promise alive.
  }
}

async function readAccountSetupAttribution(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await req.json();
    if (typeof body !== 'object' || body === null) return {};

    const bodyRecord = body as Record<string, unknown>;
    const attribution = bodyRecord.attribution;
    return typeof attribution === 'object' && attribution !== null
      ? (attribution as Record<string, unknown>)
      : bodyRecord;
  } catch {
    // Older clients send an empty body. Setup must remain idempotent even when
    // attribution capture is unavailable or the body cannot be parsed.
    return {};
  }
}

/**
 * The middleware has already verified this JWT, so its claims can be read. Setup
 * must still succeed if they cannot be: the normalizer maps a miss to `unknown`.
 */
function readAuthProvider(req: NextRequest): unknown {
  try {
    const payload = req.headers.get('Authorization')?.split('.')[1] ?? '';
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return claims?.app_metadata?.provider;
  } catch {
    return undefined;
  }
}

// Measured Sep 1-Nov 1 2026 on production: 3,404 of 3,405 first setups landed within
// 300 s of auth user creation. Median age of the unclassified legacy profiles: 252 days.
const FIRST_SESSION_WINDOW_MS = 300_000;
const NEW_USER_LOOKUP_TIMEOUT_MS = 1_500;

/** Fails closed: an unknown or slow creation lookup is not evidence and never stalls setup. */
async function isNewAuthUser(userId: string, database?: IAccountDatabase): Promise<boolean> {
  const lookup = (async (): Promise<boolean> => {
    try {
      let createdAt: string | number | undefined;
      if (database) {
        const [users] = await database.batch([
          database.prepare('SELECT createdAt FROM "user" WHERE id = ?').bind(userId),
        ]);
        createdAt = (users.results[0] as { createdAt: string | number } | undefined)?.createdAt;
      } else {
        const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
        createdAt = data.user?.created_at;
      }
      const ageMs =
        Date.now() - (typeof createdAt === 'number' ? createdAt : Date.parse(createdAt ?? ''));
      return Math.abs(ageMs) <= FIRST_SESSION_WINDOW_MS;
    } catch {
      return false;
    }
  })();
  const timeout = new Promise<boolean>(resolve => {
    setTimeout(() => resolve(false), NEW_USER_LOOKUP_TIMEOUT_MS);
  });

  return Promise.race([lookup, timeout]);
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const logger = createLogger(req, 'users-setup');

  // Get userId from middleware header (X-User-Id is set by Next.js middleware after JWT verification)
  const userId = req.headers.get('X-User-Id');
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const attribution = await readAccountSetupAttribution(req);

  let database: IAccountDatabase | undefined;
  let profile: IAntiFreeloaderProfile | null;
  let nativeProvider: 'google' | 'email' = 'email';
  try {
    database = configuredApplicationDatabase('ACCOUNT_SETUP_ON_D1');
    if (database) {
      const [profiles] = await database.batch([
        database
          .prepare(
            `SELECT p.region_tier, p.subscription_tier, p.subscription_status, p.signup_country,
                  b.subscription AS subscription_credits_balance, b.purchased AS purchased_credits_balance,
                  EXISTS(SELECT 1 FROM account a WHERE a.userId=p.id AND a.providerId='google') AS has_google
           FROM profiles p JOIN credit_balance_projection b ON b.user_id = p.id WHERE p.id = ?`
          )
          .bind(userId),
      ]);
      const found = profiles.results[0] as
        | (IAntiFreeloaderProfile & { has_google: number })
        | undefined;
      profile = found ?? null;
      if (found?.has_google) nativeProvider = 'google';
    } else {
      ({ data: profile } = await supabaseAdmin
        .from('profiles')
        .select(
          'region_tier, subscription_tier, subscription_status, subscription_credits_balance, purchased_credits_balance, signup_country'
        )
        .eq('id', userId)
        .single());
    }
  } catch (error) {
    logger.error('Failed to read setup profile', { userId, error: String(error) });
    await logger.flush();
    return NextResponse.json({ error: 'Failed to read profile' }, { status: 503 });
  }

  // Setup must never block authentication. A missing profile row means the auth
  // record has outrun its trigger; the next setup call (sign-in, auth state
  // change) classifies the profile and grants credits.
  if (!profile) {
    logger.error('Profile row missing during setup', { userId });
    await logger.flush();
    return NextResponse.json({
      success: true,
      setupStatus: 'complete',
      creditGrantDeferred: true,
    });
  }

  const alreadySetup = Boolean(profile?.region_tier);

  let resolvedProfile: IAntiFreeloaderProfile | null = profile;

  try {
    resolvedProfile = await ensureAntiFreeloaderProfile(req, userId, profile, {
      persist: !database,
    });
    if (
      database &&
      resolvedProfile &&
      (profile.signup_country !== resolvedProfile.signup_country ||
        profile.region_tier !== resolvedProfile.region_tier)
    ) {
      const [profiles] = await database.batch([
        database
          .prepare(
            `UPDATE profiles
           SET signup_country = COALESCE(NULLIF(signup_country, ''), ?),
               region_tier = COALESCE(region_tier, ?), updated_at = ?
           WHERE id = ? RETURNING signup_country, region_tier`
          )
          .bind(
            resolvedProfile.signup_country ?? null,
            resolvedProfile.region_tier ?? null,
            new Date().toISOString(),
            userId
          ),
      ]);
      const saved = profiles.results[0] as
        | Pick<IAntiFreeloaderProfile, 'signup_country' | 'region_tier'>
        | undefined;
      if (!saved) throw new Error('Setup profile is unavailable');
      resolvedProfile = { ...resolvedProfile, ...saved };
    }
  } catch (error) {
    logger.error('Failed to update profile', { userId, error: String(error) });
    return NextResponse.json({ error: 'Failed to update profile' }, { status: 500 });
  }

  let grant;
  let creditGrantDeferred = false;
  const isUnsubscribedFreeProfile =
    isFreeTierProfile(profile.subscription_tier) &&
    profile.subscription_status !== 'active' &&
    profile.subscription_status !== 'trialing';

  if (isUnsubscribedFreeProfile && !isRegionTier(resolvedProfile?.region_tier)) {
    await logger.flush();
    return NextResponse.json(
      { success: false, setupStatus: 'pending', retryable: true },
      { status: 202 }
    );
  }

  if (isUnsubscribedFreeProfile && isRegionTier(resolvedProfile?.region_tier)) {
    try {
      grant = database
        ? await claimFreeCreditGrant(req, userId, resolvedProfile.region_tier, true)
        : await claimFreeCreditGrant(req, userId, resolvedProfile.region_tier);
    } catch (error) {
      // A failed grant costs the user credits, never their account. The grant is
      // idempotent per user, so the next setup call retries it safely.
      logger.error('Failed to claim free credits', { userId, error: String(error) });
      creditGrantDeferred = true;
    }

    const requestedCredits = getFreeCreditsForTier(resolvedProfile.region_tier);
    if (grant && !grant.existingGrant && grant.grantedCredits < requestedCredits) {
      runAfterResponse(
        trackServerEvent(
          'free_credits_reduced',
          {
            requestedCredits,
            grantedCredits: grant.grantedCredits,
            matchedAccountCount: grant.matchedAccountCount,
            reason: grant.matchedAccountCount > 0 ? 'shared_identity' : 'region_tier',
          },
          { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
        ).catch(err =>
          logger.error('Failed to track free_credits_reduced event', { userId, error: String(err) })
        )
      );
    }
  }

  const firstSetup = !alreadySetup && !grant?.existingGrant;
  const accountCreatedProperties = normalizeCoreEventProperties('account_created', {
    method: database && !req.headers.has('Authorization') ? nativeProvider : readAuthProvider(req),
    pricingRegion: resolvedProfile?.region_tier,
    utmSource: attribution.utmSource,
    utmMedium: attribution.utmMedium,
    utmCampaign: attribution.utmCampaign,
    attributionAvailable: attribution.attributionAvailable,
  });

  if (firstSetup) {
    runAfterResponse(
      trackServerEvent(
        'account_created',
        { ...accountCreatedProperties },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
      ).catch(err =>
        logger.error('Failed to track account_created event', { userId, error: String(err) })
      )
    );
  }

  // Missing region or a first grant does not prove a new account, because a legacy user
  // can return with both. Auth creation proves new. The atomic grant RPC picks one winner.
  const accountCreated =
    grant !== undefined && !grant.existingGrant && (await isNewAuthUser(userId, database));

  await logger.flush();
  return NextResponse.json({
    success: true,
    setupStatus: 'complete',
    ...(alreadySetup || grant?.existingGrant ? { alreadySetup: true } : {}),
    ...(creditGrantDeferred ? { creditGrantDeferred: true } : {}),
    // The browser reports sign_up from this, because only its session carries the
    // organic traffic source.
    ...(accountCreated
      ? {
          accountCreated: true,
          signupMethod: accountCreatedProperties.method,
          signupUserId: userId,
        }
      : {}),
  });
}
