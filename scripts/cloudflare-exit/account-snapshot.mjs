import { z } from 'zod';
import { importCreditReferences } from './credit-snapshot.mjs';
import { applyPostgresBatch, atCheckpoint } from './replication-checkpoint.mjs';

const serialId = z.number().int().positive().safe();
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const timestamp = z
  .string()
  .datetime({ offset: true })
  .refine(value => !/\.\d{7}/.test(value), 'PostgreSQL timestamps have up to six fractional digits')
  .transform(value => {
    const microseconds = (/\.(\d{1,6})(?:Z|[+-]\d{2}:?\d{2})$/.exec(value)?.[1] ?? '').padEnd(
      6,
      '0'
    );
    return new Date(value).toISOString().replace(/\.\d{3}Z$/, '.' + microseconds + 'Z');
  });
const flag = z.boolean().transform(Number);
const text = z.string();
const integer = z.number().int().min(-2147483648).max(2147483647);
const json = z
  .union([z.string(), z.number(), z.boolean(), z.record(z.unknown()), z.array(z.unknown())])
  .transform(value => JSON.stringify(value));
const emailType = z.enum(['transactional', 'marketing']);
const emailPreference = z.enum(['marketing_emails', 'product_updates', 'low_credit_alerts']);
const recipientBand = z.enum(['protected', 'high', 'medium', 'experiment', 'cancel']);
const recipientDecision = z.enum([
  'protected',
  'keep_high',
  'keep_medium',
  'hold_experiment',
  'cancel',
]);
const jsonObject = z.record(z.unknown()).transform(value => JSON.stringify(value));
const jsonArray = z.array(z.unknown()).transform(value => JSON.stringify(value));
const tables = {
  profiles: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      stripe_customer_id: text.nullable(),
      subscription_status: z
        .enum(['active', 'trialing', 'past_due', 'canceled', 'unpaid'])
        .nullable(),
      subscription_tier: text.nullable(),
      role: z.enum(['user', 'admin']),
      created_at: timestamp,
      updated_at: timestamp,
      signup_country: text.nullable(),
      region_tier: z.enum(['standard', 'restricted', 'paywalled']).nullable(),
      is_flagged_freeloader: flag,
      engagement_discount_offered_at: timestamp.nullable(),
      engagement_discount_expires_at: timestamp.nullable(),
    },
  },
  dispute_events: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      dispute_id: text,
      user_id: uuid,
      charge_id: text.nullable(),
      invoice_id: text.nullable(),
      amount_cents: integer.nonnegative(),
      credits_held: integer.nonnegative(),
      status: z.enum(['created', 'updated', 'closed', 'won']),
      reason: text.nullable(),
      evidence_due_at: timestamp.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
    },
  },
  subscriptions: {
    cursorType: 'text',
    shape: {
      id: text.min(1),
      user_id: uuid,
      status: text.min(1),
      price_id: text.min(1),
      current_period_start: timestamp,
      current_period_end: timestamp,
      cancel_at_period_end: flag,
      canceled_at: timestamp.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
      trial_end: timestamp.nullable(),
      cancellation_reason: text.nullable(),
      scheduled_price_id: text.nullable(),
      scheduled_change_date: timestamp.nullable(),
      retention_claim_id: uuid.nullable(),
      retention_claimed_at: timestamp.nullable(),
    },
  },
  credit_transactions: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      user_id: uuid,
      amount: integer,
      type: z.enum([
        'purchase',
        'subscription',
        'usage',
        'refund',
        'bonus',
        'plan_upgrade',
        'plan_downgrade',
        'trial',
        'expiration',
        'clawback',
      ]),
      reference_id: text.nullable(),
      description: text.nullable(),
      created_at: timestamp,
    },
  },
  processing_credit_reservations: {
    cursorType: 'uuid',
    key: 'job_id',
    shape: {
      job_id: uuid,
      user_id: uuid,
      usage_transaction_id: uuid,
      refund_transaction_id: uuid.nullable(),
      amount: integer.positive(),
      consumed_subscription: integer.nonnegative(),
      consumed_purchased: integer.nonnegative(),
      status: z.enum(['processing', 'completed', 'refunded', 'quarantined']),
      output_url: text.nullable(),
      output_mime_type: text.nullable(),
      output_expires_at: timestamp.nullable(),
      failure_reason: text.nullable(),
      created_at: timestamp,
      completed_at: timestamp.nullable(),
      refunded_at: timestamp.nullable(),
      updated_at: timestamp,
      execution_mode: z.literal('replicate_async_v1').nullable(),
      request_fingerprint: text.nullable(),
      input_storage_path: text.nullable(),
      resolved_provider: text.nullable(),
      resolved_model: text.nullable(),
      quality_tier: text.nullable(),
      result_context: jsonObject.nullable(),
      attempt_id: uuid.nullable(),
      attempt_started_at: timestamp.nullable(),
      provider_phase: text.nullable(),
      next_observation_at: timestamp.nullable(),
      execution_deadline_at: timestamp.nullable(),
      batch_window_start: timestamp.nullable(),
      async_delivery_token: text.nullable(),
      delivery_token_hash: text.nullable(),
      provider_prediction_id: text.nullable(),
      provider_completed_at: timestamp.nullable(),
      delivery_deadline_at: timestamp.nullable(),
      output_staged_at: timestamp.nullable(),
      terminal_at: timestamp.nullable(),
      failure_code: text.nullable(),
      batch_slot_released_at: timestamp.nullable(),
      provider_health_recorded_at: timestamp.nullable(),
      delivery_attempted_at: timestamp.nullable(),
      acknowledged_at: timestamp.nullable(),
      recovery_count: z.number().int().min(0).max(1),
      recovery_state: z.enum(['queued', 'submitting']).nullable(),
      attempt_history: jsonArray,
      terminal_effects_claimed_at: timestamp.nullable(),
      observation_lease_expires_at: timestamp.nullable(),
      hard_worker_outcome: text.nullable(),
      hard_worker_observed_at: timestamp.nullable(),
    },
  },
  cron_job_health: {
    cursorType: 'text',
    key: 'job_key',
    shape: {
      job_key: text.refine(value => value.trim().length > 0),
      last_success_at: timestamp,
      counts: jsonObject,
      updated_at: timestamp,
    },
  },
  subscription_retention_events: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      event_key: text.min(1),
      subscription_id: text.min(1),
      user_id: uuid,
      event_type: z.enum([
        'holdout_assigned',
        'offer_shown',
        'offer_accepted',
        'cancellation_scheduled',
        'cancellation_completed',
        'later_cancellation',
        'invoice_paid',
        'billing_error',
        'refund',
        'chargeback',
      ]),
      variant: z.enum(['treatment', 'holdout']),
      reason: text.nullable(),
      current_price_id: text.nullable(),
      target_price_id: text.nullable(),
      current_monthly_cents: integer.nonnegative().nullable(),
      target_monthly_cents: integer.nonnegative().nullable(),
      amount_cents: integer.nonnegative().nullable(),
      metadata: json,
      occurred_at: timestamp,
    },
  },
  subscription_retention_rollout: {
    cursorType: 'boolean',
    shape: {
      id: z.literal(true).transform(Number),
      enabled: flag,
      treatment_percent: integer.min(0).max(100),
      updated_at: timestamp,
    },
  },
  processing_jobs: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      user_id: uuid,
      status: z.enum(['queued', 'processing', 'completed', 'failed']),
      input_image_path: text,
      output_image_path: text.nullable(),
      credits_used: integer,
      processing_mode: z.enum(['standard', 'enhanced', 'gentle', 'portrait', 'product']),
      settings: json.nullable(),
      error_message: text.nullable(),
      created_at: timestamp,
      completed_at: timestamp.nullable(),
      updated_at: timestamp,
      model_id: text.nullable(),
      quality_tier: text.nullable(),
      scale: integer.nullable(),
      effective_resolution: text.nullable(),
      provider_cost_usd: z.number().finite().nullable(),
      credits_charged: integer.nullable(),
    },
  },
  saved_images: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      user_id: uuid,
      storage_path: text,
      storage_backend: z.enum(['r2', 'supabase']),
      original_filename: text,
      file_size_bytes: integer.positive(),
      width: integer.positive(),
      height: integer.positive(),
      model_used: text,
      processing_mode: z.enum(['upscale', 'enhance', 'both', 'custom']),
      created_at: timestamp,
    },
  },
  gallery_expiry_notices: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      user_id: uuid,
      activity_anchor: timestamp,
      queue_id: uuid.nullable(),
      warning_sent_at: timestamp.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
    },
  },
  gallery_expiry_backups: {
    cursorType: 'uuid',
    key: 'image_id',
    shape: {
      image_id: uuid,
      user_id: uuid,
      storage_path: text,
      saved_row: z.record(z.unknown()).transform(value => JSON.stringify(value)),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      size_bytes: z.number().int().positive().safe(),
      source_etag: text,
      archive_key: text,
      archive_etag: text,
      backup_run_id: text,
      manifest_sha256: z.string().regex(/^[0-9a-f]{64}$/),
      local_verified_at: timestamp,
      remote_verified_at: timestamp,
      registered_at: timestamp,
      state: z.enum(['ready', 'deleting', 'completed']),
      attempt_id: uuid.nullable(),
      started_at: timestamp.nullable(),
      completed_at: timestamp.nullable(),
    },
  },
  billing_analytics_events: {
    cursorType: 'text',
    key: 'event_key',
    shape: {
      event_key: text.min(1),
      event_name: text.min(1),
      source_object_id: text.min(1),
      lifecycle_action: text.min(1),
      user_id: uuid.nullable(),
      created_at: timestamp,
    },
  },
  billing_payment_failures: {
    cursorType: 'text',
    key: 'failure_object_id',
    shape: {
      failure_object_id: text.min(1),
      user_id: uuid,
      purchase_type: z.enum(['subscription', 'credit_pack', 'unknown']),
      amount_cents: integer.nonnegative(),
      currency: text,
      failure_type: text,
      recovery_channel: text,
      failed_at: timestamp,
      recovered_at: timestamp.nullable(),
      recovery_source_object_id: text.nullable(),
    },
  },
  revenue_recovery_intents: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      user_id: uuid,
      audience_key: text,
      source: text,
      source_id: text.nullable(),
      price_id: text.nullable(),
      purchase_type: z.enum(['subscription', 'credit_pack']).nullable(),
      selected_key: text.nullable(),
      trigger: text.nullable(),
      pricing_region: text.nullable(),
      credits_remaining: integer.nullable(),
      free_usage_count: integer.nullable(),
      context: jsonObject,
      status: z.enum(['active', 'queued', 'converted', 'suppressed', 'expired']),
      first_seen_at: timestamp,
      last_seen_at: timestamp,
      queued_at: timestamp.nullable(),
      converted_at: timestamp.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
      identity_verified_at: timestamp.nullable(),
      consent_basis: z.literal('email_preferences.marketing_emails').nullable(),
      source_surface: text.nullable(),
      expires_at: timestamp.nullable(),
    },
  },
  email_provider_usage: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      provider: z.enum(['cloudflare', 'brevo', 'resend']),
      date: z.string().date(),
      month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
      daily_requests: integer,
      monthly_credits: integer,
      last_daily_reset: timestamp.nullable(),
      last_monthly_reset: timestamp.nullable(),
      created_at: timestamp.nullable(),
      updated_at: timestamp.nullable(),
    },
  },
  email_preferences: {
    cursorType: 'uuid',
    key: 'user_id',
    shape: {
      user_id: uuid,
      marketing_emails: flag,
      product_updates: flag,
      low_credit_alerts: flag,
      created_at: timestamp,
      updated_at: timestamp,
    },
  },
  email_lifecycle_campaigns: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      key: text,
      name: text,
      category: text,
      template_name: text,
      email_type: emailType,
      preference_key: emailPreference.nullable(),
      enabled: flag,
      cooldown_days: integer,
      sort_priority: integer,
      priority: z.enum(['transactional', 'revenue_critical', 'lifecycle', 'education']),
      created_at: timestamp,
      updated_at: timestamp,
    },
  },
  email_lifecycle_queue: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      campaign_key: text,
      user_id: uuid.nullable(),
      recipient_email: text,
      scheduled_for: timestamp,
      status: z.enum(['pending', 'sent', 'failed', 'skipped', 'cancelled']),
      reason: text.nullable(),
      template_data: jsonObject,
      metadata: jsonObject,
      sent_at: timestamp.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
      subscription_id: text.nullable(),
      processing_claim_id: uuid.nullable(),
      processing_claimed_at: timestamp.nullable(),
      recipient_value_score: integer.nullable(),
      recipient_value_band: recipientBand.nullable(),
      recipient_value_decision: recipientDecision.nullable(),
      recipient_value_reasons: jsonArray,
      recipient_value_policy_version: text.nullable(),
      recipient_value_classified_at: timestamp.nullable(),
      recipient_value_run_id: uuid.nullable(),
      recipient_value_holdout_released_at: timestamp.nullable(),
    },
  },
  email_lifecycle_events: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      queue_id: uuid.nullable(),
      user_id: uuid.nullable(),
      event_type: z.enum([
        'queued',
        'sent',
        'skipped',
        'failed',
        'clicked',
        'returned',
        'purchased_after_email',
        'unsubscribed',
        'suppressed_frequency_cap',
        'suppressed_preference',
      ]),
      campaign_key: text.nullable(),
      metadata: jsonObject,
      occurred_at: timestamp,
    },
  },
  email_logs: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      user_id: uuid.nullable(),
      email_type: emailType,
      template_name: text,
      recipient_email: text,
      status: z.enum(['sent', 'failed', 'skipped']),
      provider_response: json.nullable(),
      sent_at: timestamp,
    },
  },
  email_queue_pruning_runs: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      policy_version: text,
      mode: z.enum(['dry_run', 'applied', 'rolled_back']),
      queue_snapshot_at: timestamp,
      candidate_count: integer.nonnegative(),
      candidate_checksum: text,
      summary_by_decision: jsonObject,
      summary_by_reason: jsonObject,
      summary_by_campaign: jsonObject,
      summary_by_country: jsonObject,
      summary_by_band: jsonObject,
      created_at: timestamp,
      applied_at: timestamp.nullable(),
      rolled_back_at: timestamp.nullable(),
    },
  },
  email_queue_pruning_run_items: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      run_id: uuid,
      queue_id: uuid,
      queue_updated_at: timestamp,
      recipient_value_score: integer,
      recipient_value_band: text,
      recipient_value_decision: text,
      recipient_value_reasons: jsonArray,
      recipient_value_policy_version: text,
      created_at: timestamp,
    },
  },
  provider_health_state: {
    cursorType: 'text',
    key: 'provider',
    shape: {
      provider: text.min(1),
      status: z.enum(['closed', 'open', 'half_open']),
      consecutive_failures: integer.nonnegative(),
      opened_until: timestamp.nullable(),
      half_open_since: timestamp.nullable(),
      last_failure_at: timestamp.nullable(),
      last_success_at: timestamp.nullable(),
      last_alerted_at: timestamp.nullable(),
      updated_at: timestamp,
    },
  },
  provider_health_events: {
    cursorType: 'bigint',
    shape: {
      id: serialId,
      provider: text.min(1),
      success: flag,
      failure_kind: text.nullable(),
      created_at: timestamp,
    },
  },
  browser_fingerprints: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      fingerprint_hash: text,
      user_id: uuid,
      created_at: timestamp,
    },
  },
  free_credit_grants: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      identity_hash: z.string().regex(/^[a-f0-9]{64}$/),
      network_hash: z.string().regex(/^[a-f0-9]{64}$/),
      user_id: uuid.nullable(),
      granted_credits: z.number().int().nonnegative().max(2147483647),
      created_at: timestamp,
      decision_reason: text.nullable(),
      policy_version: text.nullable(),
    },
  },
  blog_images: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      url: text.min(1),
      storage_path: text.min(1),
      alt_text: text,
      tags: z.array(text).transform(value => JSON.stringify(value)),
      description: text,
      image_type: z.enum(['featured', 'inline']),
      width: integer.positive(),
      height: integer.positive(),
      prompt: text.nullable(),
      used_in_posts: z.array(text).transform(value => JSON.stringify(value)),
      created_at: timestamp,
    },
  },
  blog_posts: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      slug: text,
      title: text,
      description: text,
      content: text,
      author: text,
      category: text,
      tags: z.array(text).transform(value => JSON.stringify(value)),
      featured_image_url: text.nullable(),
      featured_image_alt: text.nullable(),
      status: z.enum(['draft', 'published']),
      published_at: timestamp.nullable(),
      reading_time: text.nullable(),
      seo_title: text.nullable(),
      seo_description: text.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
      created_by: text.nullable(),
    },
  },
  sync_runs: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      job_type: z.enum([
        'expiration_check',
        'webhook_recovery',
        'full_reconciliation',
        'three_kings_sitemap_refresh',
      ]),
      started_at: timestamp,
      completed_at: timestamp.nullable(),
      status: z.enum(['running', 'completed', 'failed']),
      records_processed: integer.nullable(),
      records_fixed: integer.nullable(),
      discrepancies_found: integer.nullable(),
      error_message: text.nullable(),
      metadata: json.nullable(),
      created_at: timestamp.nullable(),
    },
  },
  three_kings_sitemap_entries: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      refresh_run_id: uuid,
      url: text,
      slug: text,
      title: text.nullable(),
      position: z.number().finite(),
      impressions: integer,
      clicks: integer,
      ctr: z.number().finite(),
      opportunity_score: z.number().finite(),
      position_score: z.number().finite(),
      impression_score: z.number().finite(),
      ctr_gap_score: z.number().finite(),
      query_intent_score: z.number().finite(),
      top_query: text.nullable(),
      source_property: text,
      source_range_start: text.date(),
      source_range_end: text.date(),
      source_lag_days: integer,
      last_refreshed_at: timestamp,
      created_at: timestamp,
    },
  },
  repeat_purchase_rollout: {
    cursorType: 'boolean',
    shape: {
      id: z.literal(true).transform(Number),
      auto_top_up_enabled: flag,
      auto_top_up_percent: integer,
      repeat_purchase_enabled: flag,
      repeat_purchase_percent: integer,
      updated_at: timestamp,
    },
  },
  auto_top_up_checkout_consents: {
    cursorType: 'uuid',
    key: 'consent_version',
    shape: {
      consent_version: uuid,
      user_id: uuid,
      checkout_session_id: text.nullable(),
      threshold_credits: integer,
      pack_key: z.enum(['small', 'medium']),
      stripe_price_id: text,
      stripe_customer_id: text,
      consented_at: timestamp,
      created_at: timestamp,
    },
  },
  auto_top_up_settings: {
    cursorType: 'uuid',
    key: 'user_id',
    shape: {
      user_id: uuid,
      enabled: flag,
      pending_enabled: flag,
      threshold_credits: integer,
      pack_key: z.enum(['small', 'medium']),
      stripe_price_id: text,
      stripe_customer_id: text,
      stripe_payment_method_id: text.nullable(),
      consent_version: uuid,
      checkout_session_id: text.nullable(),
      consented_at: timestamp,
      last_refill_at: timestamp.nullable(),
      consecutive_failures: integer,
      failure_reason: text.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
      charge_claim_id: uuid.nullable(),
      charge_claimed_at: timestamp.nullable(),
    },
  },
  auto_top_up_attempts: {
    cursorType: 'uuid',
    shape: {
      id: uuid,
      user_id: uuid,
      idempotency_key: text,
      starting_balance: integer,
      status: z.enum(['claimed', 'payment_pending', 'succeeded', 'failed', 'cancelled']),
      stripe_payment_intent_id: text.nullable(),
      amount_cents: integer,
      currency: text,
      credited_transaction_id: uuid.nullable(),
      error_class: text.nullable(),
      created_at: timestamp,
      updated_at: timestamp,
      failure_notification_pending: flag,
      failure_notified_at: timestamp.nullable(),
      failure_notification_claim_id: uuid.nullable(),
      failure_notification_claimed_at: timestamp.nullable(),
      pack_key: z.enum(['small', 'medium']).nullable(),
      credits: integer.nullable(),
    },
  },
  experiment_arms: {
    cursorType: 'bigint',
    shape: {
      id: serialId,
      experiment_key: text,
      context_key: text,
      arm_key: text,
      arm_config: json,
      impressions: integer,
      rewards: integer,
      revenue_cents: integer,
      guardrail_failures: integer,
      is_active: flag,
      created_at: timestamp,
      updated_at: timestamp,
    },
  },
  experiment_assignments: {
    cursorType: 'bigint',
    shape: {
      id: serialId,
      experiment_key: text,
      context_key: text,
      arm_id: serialId,
      assignment_key: text,
      surface: text,
      metadata: json,
      assigned_at: timestamp,
    },
  },
  experiment_rewards: {
    cursorType: 'bigint',
    shape: {
      id: serialId,
      experiment_key: text,
      context_key: text,
      arm_id: serialId,
      assignment_key: text.nullable(),
      reward_type: text,
      reward_value: integer,
      revenue_cents: integer,
      source_event: text.nullable(),
      metadata: json,
      rewarded_at: timestamp,
      purchase_id: text.nullable(),
    },
  },
  pricing_bandit_arms: {
    cursorType: 'integer',
    shape: {
      id: serialId,
      region: text,
      discount_percent: integer,
      impressions: integer,
      conversions: integer,
      revenue_cents: integer,
      is_active: flag,
      created_at: timestamp,
      updated_at: timestamp,
    },
  },
};
export const accountSnapshotKey = table => tables[table]?.key ?? 'id';
const pageSize = 64;
const replicationSource = 'public.account_state';

export async function readAccountSnapshotPage(connection, table, afterId = null) {
  if (!Object.hasOwn(tables, table)) throw new Error('Unknown account snapshot table');
  const { cursorType, shape, key = 'id' } = tables[table];
  const { rows } = await connection.query(
    // `snapshot_page.*` is the whole row. A bare `to_jsonb(source)` resolves to a column named `source`
    // (revenue_recovery_intents has one) and returns that text instead of the row.
    `SELECT to_jsonb(snapshot_page.*) AS row FROM (
      SELECT ${Object.keys(shape).join(', ')} FROM public.${table}
      WHERE ($1::${cursorType} IS NULL OR ${key} > $1)
      ORDER BY ${key} LIMIT ${pageSize}
    ) snapshot_page`,
    [afterId]
  );
  return rows.map(({ row }) => row);
}

// Reads every keyset page of one table inside the caller's snapshot transaction.
export async function readAccountSnapshot(connection, table) {
  const key = tables[table]?.key ?? 'id';
  const rows = [];
  for (
    let page;
    (page = await readAccountSnapshotPage(connection, table, page?.at(-1)[key] ?? null)).length;
  )
    rows.push(...page);
  return rows;
}

export async function importAccountSnapshotPage(db, table, rows) {
  if (!Object.hasOwn(tables, table)) throw new Error('Unknown account snapshot table');
  const { shape, key = 'id' } = tables[table];
  const parsed = z.array(z.object(shape)).min(1).max(pageSize).safeParse(rows);
  if (!parsed.success) throw new Error('Invalid account snapshot page for ' + table);
  if (new Set(parsed.data.map(row => row[key])).size !== parsed.data.length) {
    throw new Error('Repeated source account snapshot identifier');
  }
  const columns = Object.keys(shape);
  const matches = columns
    .filter(column => column !== key)
    .map(column => `${table}.${column} IS excluded.${column}`);
  // A non-identical repeat violates the existing ID constraint and rolls back the batch.
  const insert = `INSERT INTO ${table} (${columns.join(', ')})
    VALUES (${columns.map(() => '?').join(', ')})
    ON CONFLICT(${key}) DO UPDATE SET ${key} = CASE WHEN ${matches.join(' AND ')}
      THEN excluded.${key} ELSE NULL END`;
  await db.batch(
    parsed.data.map(row => db.prepare(insert).bind(...columns.map(column => row[column])))
  );
}

function decodeBlogTags(value) {
  if (value === '{}') return [];
  if (!value.startsWith('{') || !value.endsWith('}')) throw new Error('Invalid blog WAL tags');
  const body = value.slice(1, -1);
  const element = /"((?:[^"\\]|\\[\s\S])*)"|([^,"{}\\\s]+)/y;
  const tags = [];
  let offset = 0;
  while (offset < body.length) {
    element.lastIndex = offset;
    const match = element.exec(body);
    if (!match || match[2] === 'NULL') throw new Error('Invalid blog WAL tag');
    tags.push(match[1] === undefined ? match[2] : match[1].replace(/\\([\s\S])/g, '$1'));
    if (element.lastIndex === body.length) return tags;
    if (body[element.lastIndex] !== ',') break;
    offset = element.lastIndex + 1;
  }
  throw new Error('Invalid blog WAL tags');
}

export function decodeAccountTransaction(transaction) {
  if (!Array.isArray(transaction.change)) throw new Error('Invalid account WAL transaction');
  return transaction.change.map(change => {
    const { table } = change;
    if (change.schema !== 'public' || !Object.hasOwn(tables, table)) {
      throw new Error('Unexpected account replication source');
    }
    const { shape, key = 'id' } = tables[table];
    const keyIndex = change.oldkeys?.keynames.indexOf(key);
    const previousId = keyIndex >= 0 ? change.oldkeys.keyvalues[keyIndex] : undefined;
    if (change.kind === 'delete') {
      shape[key].parse(previousId);
      return { table, kind: 'delete', id: previousId };
    }
    if (change.kind !== 'insert' && change.kind !== 'update') {
      throw new Error('Unsupported account WAL operation');
    }
    const row = Object.fromEntries(
      change.columnnames.flatMap((column, index) => {
        if (!Object.hasOwn(shape, column)) return [];
        let value = change.columnvalues[index];
        const type = change.columntypes[index];
        if (typeof value === 'string' && type === 'timestamp with time zone') {
          value = value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
        }
        if (typeof value === 'string' && type === 'jsonb') value = JSON.parse(value);
        if (
          typeof value === 'string' &&
          ((table === 'blog_posts' && column === 'tags') ||
            (table === 'blog_images' && ['tags', 'used_in_posts'].includes(column)))
        ) {
          value = decodeBlogTags(value);
        }
        return [[column, value]];
      })
    );
    // wal2json omits unchanged TOAST columns from UPDATE records of every table.
    const patch = change.kind === 'update';
    (patch
      ? z
          .object(shape)
          .partial()
          .extend({ [key]: shape[key] })
      : z.object(shape)
    ).parse(row);
    if (previousId !== undefined && previousId !== row[key]) {
      throw new Error('Account WAL source ID changed');
    }
    return { table, kind: patch ? 'patch' : 'upsert', row };
  });
}

export function applyAccountBatch(db, batch) {
  return applySnapshotBatch(db, replicationSource, batch);
}

export async function applyFinanceBatch(db, batch, authority) {
  if (
    !Array.isArray(batch.changes) ||
    batch.changes.some(
      change =>
        !['credit_transactions', 'processing_credit_reservations', 'auto_top_up_attempts'].includes(
          change.table
        )
    )
  )
    throw new Error('Unexpected financial replication table');
  if (authority) {
    // A stale or mismatched batch must be rejected before it touches the CreditAuthority. A checkpoint
    // inside a chunked transaction reads "<previous>#<chunks applied>".
    const base = (
      await db
        .prepare('SELECT position FROM migration_checkpoints WHERE source = ?')
        .bind('public.credit_state')
        .first('position')
    )?.split('#')[0];
    if (base !== batch.previousPosition && base !== batch.position)
      throw new Error('Replication checkpoint mismatch for public.credit_state');
    // The DO references go in first: they are idempotent, and D1 advances the checkpoint that lets a
    // resumed import skip this page. A crash between the stores must leave the page replayable.
    const { shape } = tables.credit_transactions;
    const references = batch.changes
      .filter(change => change.table === 'credit_transactions' && change.kind !== 'delete')
      .map(change =>
        (change.kind === 'patch' ? z.object(shape).partial() : z.object(shape)).parse(change.row)
      )
      .filter(
        row =>
          row.user_id !== undefined &&
          row.amount > 0 &&
          ['purchase', 'subscription'].includes(row.type) &&
          row.reference_id != null
      );
    await importCreditReferences(authority, references);
  }
  return applySnapshotBatch(db, 'public.credit_state', batch);
}

function applySnapshotBatch(db, source, batch) {
  return applyPostgresBatch(db, source, batch, (database, change, previous) => {
    const { table } = change;
    if (!Object.hasOwn(tables, table)) throw new Error('Unknown account snapshot table');
    const { shape, key = 'id' } = tables[table];
    if (change.kind === 'delete') {
      return database
        .prepare(`DELETE FROM ${table} WHERE ${key} = ? AND ${atCheckpoint}`)
        .bind(shape[key].parse(change.id), source, previous);
    }
    const patch = change.kind === 'patch';
    if (!patch && change.kind !== 'upsert') {
      throw new Error('Unsupported account replication operation');
    }
    const schema = z.object(shape);
    const row = (patch ? schema.partial().extend({ [key]: shape[key] }) : schema).parse(change.row);
    const columns = Object.keys(shape);
    const assignments = Object.keys(row).filter(column => column !== key);
    if (assignments.length === 0) throw new Error('Empty account replication update');
    const useExisting = column => patch && (column === key || !Object.hasOwn(row, column));
    const values = columns.map(column => {
      if (!useExisting(column)) return '?';
      const existing = `(SELECT ${column} FROM ${table} WHERE ${key} = ?)`;
      // A missing row must abort the batch even when SQLite can generate an integer key.
      return column === key
        ? `COALESCE(${existing}, json_extract('missing source row', '$'))`
        : existing;
    });
    const upsert = database
      .prepare(
        `INSERT INTO ${table} (${columns.join(', ')})
      SELECT ${values.join(', ')} WHERE ${atCheckpoint}
      ON CONFLICT(${key}) DO UPDATE SET ${assignments
        .map(column => column + ' = excluded.' + column)
        .join(', ')}`
      )
      .bind(
        ...columns.map(column => (useExisting(column) ? row[key] : row[column])),
        source,
        previous
      );
    if (table === 'subscriptions')
      // The D1 subscription trigger fabricates a retention event (id without dashes) for every cancel or
      // status change. PostgreSQL only records one for a measured cohort, and sends its own row (a UUID).
      return [
        upsert,
        database
          .prepare(
            `DELETE FROM subscription_retention_events
             WHERE subscription_id = ? AND id NOT LIKE '%-%' AND ${atCheckpoint}`
          )
          .bind(row.id, source, previous),
      ];
    if (table !== 'subscription_retention_events' || row.event_key === undefined) return upsert;
    // The D1 subscription trigger may already hold its own copy of this event under the same
    // unique event_key. The PostgreSQL row is authoritative, so the copy goes first.
    return [
      database
        .prepare(`DELETE FROM ${table} WHERE event_key = ? AND id <> ? AND ${atCheckpoint}`)
        .bind(row.event_key, row.id, source, previous),
      upsert,
    ];
  });
}
