import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { IAccountDatabase } from '@server/cloudflare/account-database';

type SqlValue = string | number | null;

interface ISqliteStatement {
  sql: string;
  values: SqlValue[];
  bind(...values: SqlValue[]): ISqliteStatement;
}

interface ISqliteHandle {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): { all(...values: SqlValue[]): unknown[] };
}

export interface ISqliteD1 {
  /** The IAccountDatabase-compatible binding to hand to `getCloudflareContext().env.APP_DB`. */
  database: IAccountDatabase;
  /** Run a query directly against the in-memory database (seed rows, read state). */
  all<TRow = Record<string, unknown>>(sql: string, ...values: SqlValue[]): TRow[];
  close(): void;
}

/**
 * An in-memory SQLite database with every `d1/migrations/*.sql` applied, shaped like the D1
 * binding the application code uses. A batch runs in one transaction, as D1 does, so a failing
 * statement rolls the whole batch back.
 */
export function createSqliteD1(): ISqliteD1 {
  const { DatabaseSync } = createRequire(import.meta.url)(
    'node:sqlite'
  ) as typeof import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:') as unknown as ISqliteHandle;
  const migrations = path.resolve(__dirname, '../../d1/migrations');
  for (const file of readdirSync(migrations).sort()) {
    sqlite.exec(readFileSync(path.join(migrations, file), 'utf8'));
  }

  const all = <TRow>(sql: string, ...values: SqlValue[]): TRow[] =>
    sqlite.prepare(sql).all(...values) as TRow[];
  const prepare = (sql: string): ISqliteStatement => ({
    sql,
    values: [],
    bind(...values: SqlValue[]) {
      return { ...this, values };
    },
  });
  const database = {
    prepare,
    batch: async (statements: ISqliteStatement[]) => {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => ({
          results: all(statement.sql, ...statement.values),
        }));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as IAccountDatabase;

  return { database, all, close: () => sqlite.close() };
}
