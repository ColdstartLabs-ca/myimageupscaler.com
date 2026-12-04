import dayjs from 'dayjs';
import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';

const DEFAULT_BATCH_SIZE = 1000;
const MAX_BATCH_SIZE = 5000;

// Supabase REST encodes `.in()` ids into the request URL. A 1000-id batch is
// about 37 KB and a gateway can reject it before the query runs, so destructive
// calls chunk the ids well under that limit.
const REST_IN_CHUNK_SIZE = 100;

function chunkIds(ids: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size));
  }
  return chunks;
}

const EMAIL_QUEUE_TERMINAL_RETENTION_DAYS = 30;
const EMAIL_CLICK_ATTRIBUTION_WINDOW_DAYS = 90;
const WEBHOOK_TOMBSTONE_RETENTION_DAYS = 90;
const WEBHOOK_TOMBSTONE_STATUSES = ['completed'];

type RetentionFilter =
  | { operator: 'eq'; column: string; value: string }
  | { operator: 'in'; column: string; values: string[] };

interface IRetentionPolicy {
  key: string;
  table: string;
  timestampColumn: string;
  retentionDays: number;
  filters: RetentionFilter[];
}

export interface IRetentionPolicyResult {
  key: string;
  table: string;
  cutoff: string;
  candidates: number;
  deleted: number;
}

export interface IDatabaseRetentionResult {
  dryRun: boolean;
  batchSize: number;
  totalCandidates: number;
  totalDeleted: number;
  policies: IRetentionPolicyResult[];
  timestamp: string;
}

export interface IDatabaseRetentionOptions {
  now?: Date;
  dryRun?: boolean;
  batchSize?: number;
}

// Bounded select-then-delete policies with no cross-table dependencies. The
// email queue and webhook policies are handled separately below.
const DELETE_POLICIES: IRetentionPolicy[] = [
  {
    key: 'email_suppression_events',
    table: 'email_lifecycle_events',
    timestampColumn: 'occurred_at',
    retentionDays: 30,
    filters: [
      {
        operator: 'in',
        column: 'event_type',
        values: ['suppressed_frequency_cap', 'suppressed_preference'],
      },
    ],
  },
  {
    key: 'sync_completed_runs',
    table: 'sync_runs',
    timestampColumn: 'created_at',
    retentionDays: 90,
    filters: [{ operator: 'eq', column: 'status', value: 'completed' }],
  },
  {
    key: 'sync_failed_runs',
    table: 'sync_runs',
    timestampColumn: 'created_at',
    retentionDays: 180,
    filters: [{ operator: 'eq', column: 'status', value: 'failed' }],
  },
];

const syncCompletedPolicy = DELETE_POLICIES[1];
const syncFailedPolicy = DELETE_POLICIES[2];

function requireNonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Malformed ${label} from prune_email_lifecycle_queue`);
  }
  return value;
}

function normalizeBatchSize(batchSize: number | undefined, dryRun: boolean): number {
  if (!Number.isFinite(batchSize)) return DEFAULT_BATCH_SIZE;
  const maximum = dryRun ? MAX_BATCH_SIZE : DEFAULT_BATCH_SIZE;
  return Math.min(maximum, Math.max(1, Math.floor(batchSize as number)));
}

function applyFilters<
  T extends { eq(column: string, value: string): T; in(column: string, values: string[]): T },
>(query: T, filters: RetentionFilter[]): T {
  let filtered = query;
  for (const filter of filters) {
    filtered =
      filter.operator === 'eq'
        ? filtered.eq(filter.column, filter.value)
        : filtered.in(filter.column, filter.values);
  }
  return filtered;
}

async function deletePolicy(
  policy: IRetentionPolicy,
  now: Date,
  dryRun: boolean,
  batchSize: number
): Promise<IRetentionPolicyResult> {
  const cutoff = dayjs(now).subtract(policy.retentionDays, 'day').toISOString();
  let query = supabaseAdmin.from(policy.table).select('id');
  query = applyFilters(query, policy.filters);
  const { data, error } = await query
    .lt(policy.timestampColumn, cutoff)
    .order(policy.timestampColumn, { ascending: true })
    .limit(batchSize);

  if (error) {
    throw new Error(`Failed to select ${policy.key} retention candidates: ${error.message}`);
  }

  const ids = (data ?? []).map(row => row.id as string);
  let deleted = 0;
  if (!dryRun && ids.length > 0) {
    for (const chunk of chunkIds(ids, REST_IN_CHUNK_SIZE)) {
      let deleteQuery = supabaseAdmin.from(policy.table).delete();
      deleteQuery = applyFilters(deleteQuery, policy.filters);
      const { data: deletedRows, error: deleteError } = await deleteQuery
        .lt(policy.timestampColumn, cutoff)
        .in('id', chunk)
        .select('id');
      if (deleteError) {
        throw new Error(
          `Failed to delete ${policy.key} retention candidates: ${deleteError.message}`
        );
      }
      deleted += deletedRows?.length ?? 0;
    }
  }

  return { key: policy.key, table: policy.table, cutoff, candidates: ids.length, deleted };
}

/**
 * Prune terminal lifecycle queue rows by terminal age through a database
 * function that refuses to delete rows any audit, rollback, holdout or click
 * attribution dependency still needs.
 */
async function pruneEmailQueue(
  now: Date,
  dryRun: boolean,
  batchSize: number
): Promise<IRetentionPolicyResult> {
  const cutoff = dayjs(now).subtract(EMAIL_QUEUE_TERMINAL_RETENTION_DAYS, 'day').toISOString();
  const attributionCutoff = dayjs(now)
    .subtract(EMAIL_CLICK_ATTRIBUTION_WINDOW_DAYS, 'day')
    .toISOString();

  const { data, error } = await supabaseAdmin.rpc('prune_email_lifecycle_queue', {
    p_terminal_cutoff: cutoff,
    p_attribution_cutoff: attributionCutoff,
    p_limit: batchSize,
    p_dry_run: dryRun,
  });

  if (error) {
    throw new Error(`Failed to prune email_terminal_queue retention candidates: ${error.message}`);
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | { candidates?: number; deleted?: number }
    | null
    | undefined;

  if (!row) {
    throw new Error('prune_email_lifecycle_queue returned no counts');
  }

  return {
    key: 'email_terminal_queue',
    table: 'email_lifecycle_queue',
    cutoff,
    candidates: requireNonNegativeInteger(row.candidates, 'candidates'),
    deleted: dryRun ? 0 : requireNonNegativeInteger(row.deleted, 'deleted'),
  };
}

/**
 * After the tombstone window, keep the event_id dedupe row but drop the bulky
 * payload. Deleting the row would remove the Stripe replay guard.
 */
async function tombstoneWebhookEvents(
  now: Date,
  dryRun: boolean,
  batchSize: number
): Promise<IRetentionPolicyResult> {
  const cutoff = dayjs(now).subtract(WEBHOOK_TOMBSTONE_RETENTION_DAYS, 'day').toISOString();
  const { data, error } = await supabaseAdmin
    .from('webhook_events')
    .select('id')
    .in('status', WEBHOOK_TOMBSTONE_STATUSES)
    .not('payload', 'is', null)
    .lt('created_at', cutoff)
    .order('created_at', { ascending: true })
    .limit(batchSize);

  if (error) {
    throw new Error(
      `Failed to select webhook_terminal_events retention candidates: ${error.message}`
    );
  }

  const ids = (data ?? []).map(row => row.id as string);
  let tombstoned = 0;
  if (!dryRun && ids.length > 0) {
    for (const chunk of chunkIds(ids, REST_IN_CHUNK_SIZE)) {
      const { data: updatedRows, error: updateError } = await supabaseAdmin
        .from('webhook_events')
        .update({ payload: null })
        .in('id', chunk)
        .in('status', WEBHOOK_TOMBSTONE_STATUSES)
        .not('payload', 'is', null)
        .lt('created_at', cutoff)
        .select('id');
      if (updateError) {
        throw new Error(`Failed to tombstone webhook_terminal_events: ${updateError.message}`);
      }
      tombstoned += updatedRows?.length ?? 0;
    }
  }

  return {
    key: 'webhook_terminal_events',
    table: 'webhook_events',
    cutoff,
    candidates: ids.length,
    deleted: tombstoned,
  };
}

export async function runD1DatabaseRetention(
  db: IAccountDatabase,
  options: IDatabaseRetentionOptions = {}
): Promise<IDatabaseRetentionResult> {
  const now = options.now ?? new Date();
  const dryRun = options.dryRun ?? false;
  const batchSize = normalizeBatchSize(options.batchSize, dryRun);
  const attributionCutoff = dayjs(now)
    .subtract(EMAIL_CLICK_ATTRIBUTION_WINDOW_DAYS, 'day')
    .toISOString();

  const retention = (
    key: string,
    table: string,
    timeColumn: string,
    retentionDays: number,
    eligibility: string,
    values: string[],
    tombstone = false
  ) => {
    const cutoff = dayjs(now).subtract(retentionDays, 'day').toISOString();
    const limit =
      table === 'email_lifecycle_queue' ? Math.min(batchSize, DEFAULT_BATCH_SIZE) : batchSize;
    const eligible = `SELECT id FROM ${table}
        WHERE julianday(${timeColumn}) < julianday(?) AND ${eligibility}
        ORDER BY julianday(${timeColumn}), id LIMIT ?`;
    const mutation = tombstone ? `UPDATE ${table} SET payload = NULL` : `DELETE FROM ${table}`;
    const query = dryRun ? eligible : `${mutation} WHERE id IN (${eligible}) RETURNING id`;
    return { key, table, cutoff, statement: db.prepare(query).bind(cutoff, ...values, limit) };
  };

  const plainPolicy = (policy: IRetentionPolicy) => {
    const filters = policy.filters.map(filter =>
      filter.operator === 'eq'
        ? `${filter.column} = ?`
        : `${filter.column} IN (${filter.values.map(() => '?').join(', ')})`
    );
    const values = policy.filters.flatMap(filter =>
      filter.operator === 'eq' ? [filter.value] : filter.values
    );
    return retention(
      policy.key,
      policy.table,
      policy.timestampColumn,
      policy.retentionDays,
      filters.join(' AND '),
      values
    );
  };

  const tasks = [
    plainPolicy(DELETE_POLICIES[0]),
    retention(
      'email_terminal_queue',
      'email_lifecycle_queue',
      'updated_at',
      EMAIL_QUEUE_TERMINAL_RETENTION_DAYS,
      `status IN ('skipped', 'cancelled', 'failed') AND sent_at IS NULL
       AND recipient_value_run_id IS NULL AND recipient_value_holdout_released_at IS NULL
       AND COALESCE(recipient_value_decision, '') <> 'hold_experiment'
       AND NOT EXISTS (SELECT 1 FROM email_queue_pruning_run_items i WHERE i.queue_id = email_lifecycle_queue.id)
       AND NOT EXISTS (SELECT 1 FROM email_lifecycle_events e WHERE e.queue_id = email_lifecycle_queue.id
         AND e.event_type IN ('clicked', 'returned', 'purchased_after_email')
         AND julianday(e.occurred_at) >= julianday(?))`,
      [attributionCutoff]
    ),
    retention(
      'webhook_terminal_events',
      'webhook_events',
      'created_at',
      WEBHOOK_TOMBSTONE_RETENTION_DAYS,
      "status = 'completed' AND payload IS NOT NULL",
      [],
      true
    ),
    plainPolicy(syncCompletedPolicy),
    plainPolicy(syncFailedPolicy),
  ];

  const results = await db.batch(tasks.map(task => task.statement));
  const policies = tasks.map(({ key, table, cutoff }, index) => ({
    key,
    table,
    cutoff,
    candidates: results[index].results.length,
    deleted: dryRun ? 0 : results[index].results.length,
  }));
  return summarizeRetention(policies, now, dryRun, batchSize);
}

function summarizeRetention(
  policies: IRetentionPolicyResult[],
  now: Date,
  dryRun: boolean,
  batchSize: number
): IDatabaseRetentionResult {
  return {
    dryRun,
    batchSize,
    totalCandidates: policies.reduce((sum, policy) => sum + policy.candidates, 0),
    totalDeleted: policies.reduce((sum, policy) => sum + policy.deleted, 0),
    policies,
    timestamp: now.toISOString(),
  };
}

export async function runDatabaseRetention(
  options: IDatabaseRetentionOptions = {}
): Promise<IDatabaseRetentionResult> {
  const db = configuredApplicationDatabase('DATABASE_RETENTION_ON_D1');
  if (db) return runD1DatabaseRetention(db, options);
  const now = options.now ?? new Date();
  const dryRun = options.dryRun ?? false;
  const batchSize = normalizeBatchSize(options.batchSize, dryRun);
  const policies: IRetentionPolicyResult[] = [];

  policies.push(await deletePolicy(DELETE_POLICIES[0], now, dryRun, batchSize));
  policies.push(await pruneEmailQueue(now, dryRun, batchSize));
  policies.push(await tombstoneWebhookEvents(now, dryRun, batchSize));
  policies.push(await deletePolicy(syncCompletedPolicy, now, dryRun, batchSize));
  policies.push(await deletePolicy(syncFailedPolicy, now, dryRun, batchSize));

  return summarizeRetention(policies, now, dryRun, batchSize);
}
