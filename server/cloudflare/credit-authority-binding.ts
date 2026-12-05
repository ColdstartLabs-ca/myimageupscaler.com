import { getCloudflareContext } from '@opennextjs/cloudflare';

/**
 * Returns the credit Durable Object stub. Cloudflare is the only credit authority since the
 * 2026-12-05 cutover, so there is no flag and no fallback.
 */
export function configuredCreditAuthority<T>(): {
  authority: T;
  env: Record<string, unknown>;
} {
  const env = getCloudflareContext()?.env as
    | (Record<string, unknown> & {
        CREDIT_AUTHORITY_NAME?: string;
        CREDIT_AUTHORITY?: { getByName(name: string): T };
      })
    | undefined;
  if (!env?.CREDIT_AUTHORITY_NAME) throw new Error('Credit authority name is unavailable');
  if (!env.CREDIT_AUTHORITY) throw new Error('Credit authority binding is unavailable');
  return { authority: env.CREDIT_AUTHORITY.getByName(env.CREDIT_AUTHORITY_NAME), env };
}
