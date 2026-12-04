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

let exchange: { accessToken: string; request: Promise<void> } | undefined;
let signingOut: Promise<void> | undefined;

export function bridgeBrowserSession(accessToken: string): void {
  if (clientEnv.ENABLE_NATIVE_SESSION_BRIDGE !== 'true' || signingOut) return;
  if (exchange?.accessToken === accessToken) return;

  const previous = exchange?.request;
  const request = Promise.resolve(previous)
    .then(() => {
      if (signingOut || exchange?.request !== request) return;
      return fetch('/api/auth/bridge', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(5000),
      });
    })
    .then(response => {
      if (response?.ok) setNativeSessionHint(true);
      if (response && !response.ok && exchange?.request === request) exchange = undefined;
    })
    .catch(() => {
      if (exchange?.request === request) exchange = undefined;
    });
  exchange = { accessToken, request };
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

export async function signOutOfBrowserSession<T>(legacySignOut: () => Promise<T>): Promise<T> {
  if (clientEnv.ENABLE_NATIVE_SESSION_BRIDGE !== 'true') return legacySignOut();

  const current =
    signingOut ??
    (async () => {
      await exchange?.request;
      exchange = undefined;
      await revokeBrowserNativeSession().catch(() => {});
    })();
  signingOut = current;
  try {
    await current;
    return await legacySignOut();
  } finally {
    if (signingOut === current) signingOut = undefined;
  }
}
