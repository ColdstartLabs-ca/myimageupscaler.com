import { clientEnv } from '@shared/config/env';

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
      if (response && !response.ok && exchange?.request === request) exchange = undefined;
    })
    .catch(() => {
      if (exchange?.request === request) exchange = undefined;
    });
  exchange = { accessToken, request };
}

export function revokeBrowserNativeSession(): Promise<Response> {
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
