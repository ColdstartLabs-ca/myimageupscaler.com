import { clientEnv } from '@shared/config/env';

export async function startNativeOAuth(
  provider: 'google' | 'facebook' | 'microsoft',
  returnTo?: string
): Promise<boolean> {
  if (clientEnv.ENABLE_NATIVE_OAUTH !== 'true') return false;
  const completion = new URLSearchParams({ native: '1' });
  if (returnTo) completion.set('returnTo', returnTo);
  const response = await fetch('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, returnTo: '/auth/callback?' + completion }),
  });
  if (response.status === 404) return false;
  const result = await response.json();
  if (!response.ok || typeof result.url !== 'string') {
    throw new Error(typeof result.error === 'string' ? result.error : 'Unable to start sign-in');
  }
  window.location.assign(result.url);
  return true;
}
