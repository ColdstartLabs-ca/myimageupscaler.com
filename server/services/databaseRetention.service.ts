import dayjs from 'dayjs';
import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';

const DEFAULT_BATCH_SIZE = 1000;
const MAX_BATCH_SIZE = 5000;

const EMAIL_QUEUE_TERMINAL_RETENTION_DAYS = 30;
const EMAIL_CLICK_ATTRIBUTION_WINDOW_DAYS = 90;
const WEBHOOK_TOMBSTONE_RETENTION_DAYS = 90;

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

// Bounded delete policies with no cross-table dependencies. The email queue and webhook
// policies are handled separately below.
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

function normalizeBatchSize(batchSize: number | undefined, dryRun: boolean): number {
  if (!Number.isFinite(batchSize)) return DEFAULT_BATCH_SIZE;
  const maximum = dryRun ? MAX_BATCH_SIZE : DEFAULT_BATCH_SIZE;
  return Math.min(maximum, Math.max(1, Math.floor(batchSize as number)));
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
  return runD1DatabaseRetention(configuredApplicationDatabase(), options);
}
