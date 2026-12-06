import { fetchCurrentUser } from '@client/utils/current-user';
import { loadAnalytics } from '@client/utils/loadAnalytics';

const PENDING_KEY = 'miu_pending_signup_conversion';
const RETRY_DELAY_MS = 500;
const MAX_RETRIES = 20;
// Auth flows hard-redirect right after setup, which destroys a hit still queued in
// gtag. The redirect target delivers it instead. Without a redirect, this timer does.
const SEND_DELAY_MS = 2000;
const AUTH_PAGE_PATTERN = /\/auth\//;
// The conversion belongs to the signup that set it, not to a later visit to this tab.
const MAX_PENDING_AGE_MS = 10 * 60 * 1000;

interface ISignupConversionAnalytics {
  isEnabled(): boolean;
  getConsent(): string;
  track(name: 'signup_completed', properties: { method: string }): void;
}

interface IPendingSignup {
  method: string;
  userId: string;
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** Returns null when signed out, and undefined when auth gave no answer. */
function resolveCurrentUserId(): Promise<string | null | undefined> {
  return fetchCurrentUser(AbortSignal.timeout(1500))
    .then(account => account.userId)
    .catch(error => (error?.status === 401 ? null : undefined));
}

/**
 * Setup finishes before analytics starts and before the lazy-loaded gtag exists,
 * so the conversion waits here. The owner stays in this entry and never reaches
 * analytics. A reload or the next page delivers it, and each flush checks the owner.
 */
export async function markSignupConversion(method = 'unknown', userId: string): Promise<void> {
  const currentUserId = await resolveCurrentUserId();
  // No answer is not a mismatch: the flush checks this owner again before any send.
  if (currentUserId !== undefined && currentUserId !== userId) return;

  try {
    window.sessionStorage.setItem(
      PENDING_KEY,
      JSON.stringify({
        method,
        userId,
        expiresAt: Date.now() + MAX_PENDING_AGE_MS,
      })
    );
  } catch {
    return; // No storage means no safe way to send only once.
  }

  setTimeout(() => {
    void loadAnalytics()
      .then(analytics => flushSignupConversion(analytics))
      .catch(() => {});
  }, SEND_DELAY_MS);
}

/** Fails closed: an expired or malformed entry is removed and never sent. */
function readPending(): IPendingSignup | null {
  const raw = window.sessionStorage.getItem(PENDING_KEY);
  if (raw === null) return null;

  try {
    const { method, userId, expiresAt } = JSON.parse(raw);
    if (
      typeof method === 'string' &&
      typeof userId === 'string' &&
      typeof expiresAt === 'number' &&
      Date.now() < expiresAt
    ) {
      return { method, userId };
    }
  } catch {
    // Handled below.
  }

  window.sessionStorage.removeItem(PENDING_KEY);
  return null;
}

function retryLater(analytics: ISignupConversionAnalytics, retriesLeft: number): void {
  if (retriesLeft <= 0 || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushSignupConversion(analytics, retriesLeft - 1);
  }, RETRY_DELAY_MS);
}

export async function flushSignupConversion(
  analytics: ISignupConversionAnalytics,
  retriesLeft = MAX_RETRIES
): Promise<void> {
  try {
    const pending = readPending();
    if (!pending) return;

    if (analytics.getConsent() === 'denied') {
      window.sessionStorage.removeItem(PENDING_KEY);
      return;
    }

    const mustWait =
      !analytics.isEnabled() || !window.gtag || AUTH_PAGE_PATTERN.test(window.location.pathname);
    if (mustWait) {
      retryLater(analytics, retriesLeft);
      return;
    }

    const currentUserId = await resolveCurrentUserId();
    if (currentUserId === undefined) {
      retryLater(analytics, retriesLeft);
      return;
    }

    const latest = readPending();
    if (latest?.userId !== pending.userId) return;

    if (currentUserId !== pending.userId) {
      window.sessionStorage.removeItem(PENDING_KEY);
      return;
    }

    window.sessionStorage.removeItem(PENDING_KEY);
    analytics.track('signup_completed', { method: pending.method });
  } catch {
    // Analytics must never break the page that carries it.
  }
}
