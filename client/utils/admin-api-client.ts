import { clientEnv } from '@shared/config/env';
import { createClient } from '@shared/utils/supabase/client';

/**
 * Get the current user's access token for authenticated API requests
 */
async function getAccessToken(): Promise<string | null> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.access_token ?? null;
}

/**
 * Make an authenticated API request to an admin endpoint
 * Automatically includes the Authorization header with JWT token
 */
export async function adminFetch<T = unknown>(
  url: string,
  options: Partial<{
    method: string;
    headers: Record<string, string>;
    body: string;
  }> = {}
): Promise<T> {
  const accessToken = await getAccessToken();

  const nativeAccess =
    clientEnv.ENABLE_NATIVE_SESSION_BRIDGE === 'true' &&
    (!options.method ||
      options.method === 'GET' ||
      (options.method === 'POST' &&
        ['/api/admin/credits/adjust', '/api/admin/subscription'].includes(url)) ||
      (['PATCH', 'DELETE'].includes(options.method) &&
        /^\/api\/admin\/users\/[a-f0-9-]{36}$/i.test(url)));
  if (!accessToken && !nativeAccess) {
    throw new Error('Authentication required. Please log in again.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    ...((options.headers as Record<string, string>) || {}),
  };

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({
      error: 'An error occurred',
    }));
    throw new Error(errorData.error || `HTTP ${response.status}: ${response.statusText}`);
  }

  return response.json();
}
