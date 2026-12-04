import type { IAccountDatabase } from '@server/cloudflare/account-database';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';

export type TRevenueRolloutFeature = 'auto_top_up' | 'repeat_purchase';

interface IRolloutRow {
  auto_top_up_enabled: boolean;
  auto_top_up_percent: number;
  repeat_purchase_enabled: boolean;
  repeat_purchase_percent: number;
}

export function revenueRolloutBucket(userId: string): number {
  let hash = 2166136261;
  for (let index = 0; index < userId.length; index++) {
    hash ^= userId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

export async function isRevenueFeatureEligible(
  userId: string,
  feature: TRevenueRolloutFeature,
  database?: IAccountDatabase
): Promise<boolean> {
  if (database) {
    const [eligibility] = await database.batch([
      database
        .prepare(
          `SELECT r.auto_top_up_enabled, r.auto_top_up_percent,
                r.repeat_purchase_enabled, r.repeat_purchase_percent, p.role, EXISTS(
                  SELECT 1 FROM credit_transactions
                  WHERE user_id = p.id AND type = 'purchase' AND description LIKE 'Credit pack purchase - %'
                ) AS purchased
         FROM repeat_purchase_rollout r JOIN profiles p ON p.id = ? WHERE r.id = 1`
        )
        .bind(userId),
    ]);
    const row = eligibility.results[0] as
      | (IRolloutRow & { role: string; purchased: number })
      | undefined;
    if (!row) return false;
    const enabled =
      feature === 'auto_top_up' ? row.auto_top_up_enabled : row.repeat_purchase_enabled;
    const percent =
      feature === 'auto_top_up' ? row.auto_top_up_percent : row.repeat_purchase_percent;
    return Boolean(
      enabled && (row.role === 'admin' || (row.purchased && revenueRolloutBucket(userId) < percent))
    );
  }
  const { data: rollout, error: rolloutError } = await supabaseAdmin
    .from('repeat_purchase_rollout')
    .select(
      'auto_top_up_enabled, auto_top_up_percent, repeat_purchase_enabled, repeat_purchase_percent'
    )
    .eq('id', true)
    .maybeSingle<IRolloutRow>();
  if (rolloutError || !rollout) return false;

  const enabled =
    feature === 'auto_top_up' ? rollout.auto_top_up_enabled : rollout.repeat_purchase_enabled;
  if (!enabled) return false;

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .maybeSingle<{ role: string | null }>();
  if (profileError) return false;
  if (profile?.role === 'admin') return true;

  const { data: purchase, error: purchaseError } = await supabaseAdmin
    .from('credit_transactions')
    .select('id')
    .eq('user_id', userId)
    .eq('type', 'purchase')
    .like('description', 'Credit pack purchase - %')
    .limit(1)
    .maybeSingle<{ id: string }>();
  if (purchaseError || !purchase) return false;

  const percent =
    feature === 'auto_top_up' ? rollout.auto_top_up_percent : rollout.repeat_purchase_percent;
  return revenueRolloutBucket(userId) < percent;
}
