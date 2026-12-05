import { clientEnv } from '@shared/config/env';

const NATIVE_HINT_KEY = `${clientEnv.CACHE_USER_KEY_PREFIX}_native_session`;

/** The session cookie is HttpOnly, so the browser keeps this flag to know when to ask /api/me. */
export function hasNativeSessionHint(): boolean {
  try {
    return localStorage.getItem(NATIVE_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setNativeSessionHint(present: boolean): void {
  try {
    if (present) localStorage.setItem(NATIVE_HINT_KEY, '1');
    else localStorage.removeItem(NATIVE_HINT_KEY);
  } catch {
    // Storage may be disabled; the dashboard still restores the session.
  }
}

export function revokeBrowserNativeSession(): Promise<Response> {
  setNativeSessionHint(false);
  return fetch('/api/auth/sign-out', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  });
}
