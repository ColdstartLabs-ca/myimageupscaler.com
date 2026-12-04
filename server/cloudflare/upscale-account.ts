import type { IAntiFreeloaderProfile } from '@server/services/anti-freeloader.service';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { configuredAccountDatabase } from './account-database';

type D1UpscaleProfile = Omit<IAntiFreeloaderProfile, 'is_flagged_freeloader'> & {
  is_flagged_freeloader: 0 | 1;
  created_at: string;
};

interface IUpscaleAccountRead {
  grant: { data: unknown; error: unknown };
  profile: { data: (IAntiFreeloaderProfile & { created_at: string }) | null; error: unknown };
}

interface IModelEntitlementProfile {
  subscription_status: string | null;
  subscription_tier: string | null;
  subscription_credits_balance: number | null;
  purchased_credits_balance: number | null;
}

const creditProfileColumns = `p.subscription_status, p.subscription_tier,
  b.subscription AS subscription_credits_balance, b.purchased AS purchased_credits_balance`;
const creditProfileByOwner =
  'FROM profiles p JOIN credit_balance_projection b ON b.user_id = p.id WHERE p.id = ?';

export async function readModelEntitlementProfile(
  userId: string
): Promise<{ data: IModelEntitlementProfile | null; error: unknown }> {
  try {
    const database = configuredAccountDatabase();
    if (!database) {
      return await supabaseAdmin
        .from('profiles')
        .select(
          'subscription_status, subscription_tier, subscription_credits_balance, purchased_credits_balance'
        )
        .eq('id', userId)
        .single();
    }
    const [profiles] = await database.batch([
      database.prepare(`SELECT ${creditProfileColumns} ${creditProfileByOwner}`).bind(userId),
    ]);
    return {
      data: (profiles.results[0] as IModelEntitlementProfile | undefined) ?? null,
      error: null,
    };
  } catch (error) {
    return { data: null, error };
  }
}

export async function readConfiguredUpscaleAccount(
  userId: string
): Promise<IUpscaleAccountRead | undefined> {
  try {
    const database = configuredAccountDatabase();
    if (!database) return;
    const [grants, profiles] = await database.batch([
      database.prepare('SELECT user_id FROM free_credit_grants WHERE user_id = ?').bind(userId),
      database
        .prepare(
          `SELECT ${creditProfileColumns},
                  p.is_flagged_freeloader, p.region_tier, p.signup_country, p.created_at
           ${creditProfileByOwner}`
        )
        .bind(userId),
    ]);
    const data = profiles.results[0] as D1UpscaleProfile | undefined;
    return {
      grant: { data: grants.results[0] ?? null, error: null },
      profile: data
        ? {
            data: { ...data, is_flagged_freeloader: data.is_flagged_freeloader === 1 },
            error: null,
          }
        : { data: null, error: new Error('D1 upscale account profile is unavailable') },
    };
  } catch (error) {
    return { grant: { data: null, error }, profile: { data: null, error } };
  }
}
