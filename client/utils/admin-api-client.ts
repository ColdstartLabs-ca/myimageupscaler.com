/**
 * Make an authenticated API request to an admin endpoint
 * Authenticates with the native session cookie
 */
export async function adminFetch<T = unknown>(
  url: string,
  options: Partial<{
    method: string;
    headers: Record<string, string>;
    body: string;
  }> = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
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
