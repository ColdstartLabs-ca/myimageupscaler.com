import type { IAntiFreeloaderProfile } from '@server/services/anti-freeloader.service';
import { configuredAccountDatabase } from './account-database';

type D1UpscaleProfile = Omit<IAntiFreeloaderProfile, 'is_flagged_freeloader'> & {
  is_flagged_freeloader: 0 | 1;
  created_at: string;
};

interface IUpscaleAccountRead {
  grant: { data: unknown; error: unknown };
  profile: { data: (IAntiFreeloaderProfile & { created_at: string }) | null; error: unknown };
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
          `SELECT p.subscription_status, p.subscription_tier,
                  b.subscription AS subscription_credits_balance, b.purchased AS purchased_credits_balance,
                  p.is_flagged_freeloader, p.region_tier, p.signup_country, p.created_at
           FROM profiles p JOIN credit_balance_projection b ON b.user_id = p.id WHERE p.id = ?`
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
