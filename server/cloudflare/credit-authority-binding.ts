import { getCloudflareContext } from '@opennextjs/cloudflare';

export function configuredCreditAuthority<T>(
  feature?: 'CREDIT_PACK_WRITES_ON_DO' | 'BG_REMOVAL_WRITES_ON_DO' | 'ADMIN_CREDIT_WRITES_ON_DO'
): { authority: T; env: Record<string, unknown> } | undefined {
  let env;
  try {
    env = getCloudflareContext()?.env as
      | (Record<string, unknown> & {
          CREDIT_AUTHORITY_NAME?: string;
          CREDIT_AUTHORITY?: { getByName(name: string): T };
        })
      | undefined;
  } catch {
    // Local Next.js and unit tests may run without a Workers execution context.
    return;
  }
  if (!env || (feature && env[feature] !== '1')) return;
  if (!env.CREDIT_AUTHORITY_NAME) {
    if (feature) throw new Error('Credit authority name is unavailable');
    return;
  }
  if (!env.CREDIT_AUTHORITY) throw new Error('Credit authority binding is unavailable');
  return { authority: env.CREDIT_AUTHORITY.getByName(env.CREDIT_AUTHORITY_NAME), env };
}
