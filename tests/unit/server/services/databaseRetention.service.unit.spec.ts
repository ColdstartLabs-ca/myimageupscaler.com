import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  database: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: mocks.database,
}));

import { runDatabaseRetention } from '@server/services/databaseRetention.service';

interface IStatement {
  sql: string;
  values: unknown[];
}

const NOW = new Date('2026-09-21T12:00:00.000Z');
const rowsByTable: Record<string, string[]> = {};
let batchCalls: IStatement[][] = [];

/** Fake D1 binding: each statement returns the ids staged for its table. */
const database = {
  prepare: (sql: string) => ({ bind: (...values: unknown[]): IStatement => ({ sql, values }) }),
  batch: vi.fn(async (statements: IStatement[]) => {
    batchCalls.push(statements);
    return statements.map(({ sql }) => {
      const table = /(?:FROM|UPDATE) (\w+)/.exec(sql)?.[1] ?? '';
      return { results: (rowsByTable[table] ?? []).map(id => ({ id })) };
    });
  }),
};

function statementFor(table: string, verb: 'DELETE FROM' | 'UPDATE' | 'SELECT', index = 0) {
  const matches = batchCalls[0].filter(
    ({ sql }) =>
      sql.trimStart().startsWith(verb) && new RegExp(`(?:FROM|UPDATE) ${table}\\b`).test(sql)
  );
  return matches[index];
}

describe('runDatabaseRetention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    batchCalls = [];
    Object.keys(rowsByTable).forEach(key => delete rowsByTable[key]);
    rowsByTable.email_lifecycle_events = ['event-1', 'event-2'];
    rowsByTable.email_lifecycle_queue = ['queue-1', 'queue-2', 'queue-3'];
    rowsByTable.webhook_events = ['webhook-1', 'webhook-2'];
    rowsByTable.sync_runs = ['sync-1'];
    mocks.database.mockReturnValue(database);
  });

  it('prunes terminal lifecycle queue rows by terminal age and keeps attribution evidence', async () => {
    const result = await runDatabaseRetention({ now: NOW, batchSize: 500 });

    const queue = result.policies.find(policy => policy.key === 'email_terminal_queue');
    expect(queue).toEqual({
      key: 'email_terminal_queue',
      table: 'email_lifecycle_queue',
      cutoff: '2026-08-22T12:00:00.000Z',
      candidates: 3,
      deleted: 3,
    });

    const statement = statementFor('email_lifecycle_queue', 'DELETE FROM');
    expect(statement.values).toEqual(['2026-08-22T12:00:00.000Z', '2026-06-23T12:00:00.000Z', 500]);
    expect(statement.sql).toContain("status IN ('skipped', 'cancelled', 'failed')");
    expect(statement.sql).toContain('sent_at IS NULL');
    expect(statement.sql).toContain('recipient_value_holdout_released_at IS NULL');
    expect(statement.sql).toContain('email_queue_pruning_run_items');
    expect(statement.sql).toContain("'clicked', 'returned', 'purchased_after_email'");
  });

  it('tombstones old webhook payloads instead of deleting the dedupe row', async () => {
    const result = await runDatabaseRetention({ now: NOW, batchSize: 500 });

    const update = statementFor('webhook_events', 'UPDATE');
    expect(update.sql).toContain('SET payload = NULL');
    expect(update.sql).toContain("status = 'completed' AND payload IS NOT NULL");
    expect(update.values).toEqual(['2026-06-23T12:00:00.000Z', 500]);
    expect(statementFor('webhook_events', 'DELETE FROM')).toBeUndefined();

    expect(result.policies.find(policy => policy.key === 'webhook_terminal_events')).toEqual({
      key: 'webhook_terminal_events',
      table: 'webhook_events',
      cutoff: '2026-06-23T12:00:00.000Z',
      candidates: 2,
      deleted: 2,
    });
  });

  it('keeps the approved policy order and bounded delete policies in one batch', async () => {
    const result = await runDatabaseRetention({ now: NOW, batchSize: 500 });

    expect(batchCalls).toHaveLength(1);
    expect(result.dryRun).toBe(false);
    expect(result.totalDeleted).toBe(2 + 3 + 2 + 1 + 1);
    expect(result.policies.map(policy => policy.key)).toEqual([
      'email_suppression_events',
      'email_terminal_queue',
      'webhook_terminal_events',
      'sync_completed_runs',
      'sync_failed_runs',
    ]);

    const suppression = statementFor('email_lifecycle_events', 'DELETE FROM');
    expect(suppression.sql).toContain('event_type IN (?, ?)');
    expect(suppression.values).toEqual([
      '2026-08-22T12:00:00.000Z',
      'suppressed_frequency_cap',
      'suppressed_preference',
      500,
    ]);

    const completed = statementFor('sync_runs', 'DELETE FROM', 0);
    expect(completed.sql).toContain('status = ?');
    expect(completed.values).toEqual(['2026-06-23T12:00:00.000Z', 'completed', 500]);
    const failed = statementFor('sync_runs', 'DELETE FROM', 1);
    expect(failed.values).toEqual(['2026-03-25T12:00:00.000Z', 'failed', 500]);
  });

  it('caps destructive batches at 1000 rows per policy', async () => {
    const result = await runDatabaseRetention({ now: NOW, batchSize: 5000 });

    expect(result.batchSize).toBe(1000);
    for (const statement of batchCalls[0]) {
      expect(statement.values.at(-1)).toBe(1000);
    }
  });

  it('reports candidates without mutating during dry-run', async () => {
    const result = await runDatabaseRetention({ now: NOW, dryRun: true, batchSize: 100 });

    expect(result.dryRun).toBe(true);
    expect(result.totalDeleted).toBe(0);
    expect(result.totalCandidates).toBe(2 + 3 + 2 + 1 + 1);
    for (const { sql, values } of batchCalls[0]) {
      expect(sql.trimStart().startsWith('SELECT id FROM')).toBe(true);
      expect(sql).not.toMatch(/DELETE|UPDATE/);
      expect(values.at(-1)).toBe(100);
    }
  });
});
