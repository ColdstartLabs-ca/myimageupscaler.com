import type { IAccountDatabase } from './account-database';

export async function convertRecoveryIntents(
  database: IAccountDatabase,
  userId: string,
  conversion: Record<string, unknown>,
  campaignKeys: readonly string[],
  now: Date
): Promise<number> {
  const timestamp = now.toISOString();
  const [converted] = await database.batch([
    database
      .prepare(
        `UPDATE revenue_recovery_intents
         SET status = 'converted', converted_at = ?1, last_seen_at = ?1, updated_at = ?1, context = ?2
         WHERE user_id = ?3 AND status IN ('active', 'queued') RETURNING id`
      )
      .bind(timestamp, JSON.stringify({ conversion }), userId),
    database
      .prepare(
        `UPDATE email_lifecycle_queue SET status = 'cancelled',
           reason = 'purchased_after_recovery_intent', updated_at = ?,
           processing_claim_id = NULL, processing_claimed_at = NULL
         WHERE user_id = ? AND status = 'pending' AND delivery_started_at IS NULL
           AND campaign_key IN (${campaignKeys.map(() => '?').join(', ')})`
      )
      .bind(timestamp, userId, ...campaignKeys),
  ]);
  return converted.results.length;
}

export interface IRecoveryIntentCapture {
  userId: string;
  audienceKey: string;
  source: string;
  sourceId?: string;
  priceId?: string;
  purchaseType?: 'subscription' | 'credit_pack';
  selectedKey?: string;
  trigger?: string;
  pricingRegion?: string;
  creditsRemaining?: number;
  freeUsageCount?: number;
  identityVerifiedAt: string;
  consentBasis: 'email_preferences.marketing_emails';
  sourceSurface: string;
  expiresAt: string;
  context: Record<string, unknown>;
}

export async function captureRecoveryIntent(
  database: IAccountDatabase,
  input: IRecoveryIntentCapture,
  now: Date
): Promise<boolean> {
  const timestamp = now.toISOString();
  const [captured] = await database.batch([
    database
      .prepare(
        `INSERT INTO revenue_recovery_intents (
           id, user_id, audience_key, source, source_id, price_id, purchase_type, selected_key,
           trigger, pricing_region, credits_remaining, free_usage_count, context, status,
           first_seen_at, last_seen_at, created_at, updated_at,
           identity_verified_at, consent_basis, source_surface, expires_at
         )
         SELECT ?1, u.id, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'active',
                ?13, ?13, ?13, ?13, ?14, ?15, ?16, ?17
         FROM "user" u JOIN email_preferences p ON p.user_id = u.id
         WHERE u.id = ?18 AND u.emailVerified = 1 AND length(u.email) > 0 AND p.marketing_emails = 1
         ON CONFLICT(user_id, audience_key) DO UPDATE SET
           source = excluded.source, status = 'active', context = excluded.context,
           source_id = COALESCE(excluded.source_id, revenue_recovery_intents.source_id),
           price_id = COALESCE(excluded.price_id, revenue_recovery_intents.price_id),
           purchase_type = COALESCE(excluded.purchase_type, revenue_recovery_intents.purchase_type),
           selected_key = COALESCE(excluded.selected_key, revenue_recovery_intents.selected_key),
           trigger = COALESCE(excluded.trigger, revenue_recovery_intents.trigger),
           pricing_region = COALESCE(excluded.pricing_region, revenue_recovery_intents.pricing_region),
           credits_remaining = COALESCE(excluded.credits_remaining, revenue_recovery_intents.credits_remaining),
           free_usage_count = COALESCE(excluded.free_usage_count, revenue_recovery_intents.free_usage_count),
           last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at,
           identity_verified_at = excluded.identity_verified_at, consent_basis = excluded.consent_basis,
           source_surface = excluded.source_surface, expires_at = excluded.expires_at
         WHERE julianday(excluded.last_seen_at) >= julianday(revenue_recovery_intents.last_seen_at)
           AND (excluded.source <> 'amplitude_cohort' OR NOT EXISTS (
             SELECT 1 FROM email_lifecycle_queue q WHERE q.user_id = excluded.user_id
               AND q.status = 'pending' AND json_extract(q.metadata, '$.audience_key') = excluded.audience_key
           ))
         RETURNING id`
      )
      .bind(
        crypto.randomUUID(),
        input.audienceKey,
        input.source,
        input.sourceId ?? null,
        input.priceId ?? null,
        input.purchaseType ?? null,
        input.selectedKey ?? null,
        input.trigger ?? null,
        input.pricingRegion ?? null,
        input.creditsRemaining ?? null,
        input.freeUsageCount ?? null,
        JSON.stringify(input.context),
        timestamp,
        input.identityVerifiedAt,
        input.consentBasis,
        input.sourceSurface,
        input.expiresAt,
        input.userId
      ),
  ]);
  return captured.results.length > 0;
}

export async function expireD1RecoveryIntents(
  database: IAccountDatabase,
  now: Date
): Promise<void> {
  await database.batch([
    database
      .prepare(
        `UPDATE revenue_recovery_intents SET status = CASE WHEN expires_at IS NULL THEN 'active' ELSE 'expired' END,
           context = '{}', updated_at = ?
         WHERE status = 'active' AND (
           (expires_at IS NULL AND context <> '{}') OR julianday(expires_at) < julianday(?)
         )`
      )
      .bind(now.toISOString(), now.toISOString()),
  ]);
}

export async function readActiveD1RecoveryIntents(
  database: IAccountDatabase,
  audienceKeys: readonly string[],
  now: Date,
  limit: number
): Promise<unknown[]> {
  const [intents] = await database.batch([
    database
      .prepare(
        `SELECT user_id, audience_key, source, source_id, selected_key, trigger, purchase_type, last_seen_at
         FROM revenue_recovery_intents
         WHERE audience_key IN (SELECT value FROM json_each(?)) AND status = 'active'
           AND identity_verified_at IS NOT NULL AND consent_basis = 'email_preferences.marketing_emails'
           AND julianday(expires_at) > julianday(?)
         ORDER BY last_seen_at, id LIMIT ?`
      )
      .bind(JSON.stringify(audienceKeys), now.toISOString(), limit),
  ]);
  return intents.results;
}
