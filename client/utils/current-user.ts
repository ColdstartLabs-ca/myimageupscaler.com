import type { ICurrentUserResponse } from '@shared/types/current-user';

export async function fetchCurrentUser(
  accessToken?: string,
  signal?: AbortSignal
): Promise<ICurrentUserResponse> {
  const response = await fetch('/api/me', {
    cache: 'no-store',
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    signal,
  });

  if (!response.ok) {
    throw Object.assign(new Error('Failed to load account'), { status: response.status });
  }

  return response.json();
}
