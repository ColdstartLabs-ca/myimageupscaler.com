import { z } from 'zod';
import { applyPostgresBatch, atCheckpoint } from './replication-checkpoint.mjs';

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
};
const pageSize = 64;
const replicationSource = 'public.account_state';

export async function readAccountSnapshotPage(connection, table, afterId = null) {
  if (!Object.hasOwn(tables, table)) throw new Error('Unknown account snapshot table');
  const { cursorType, shape, key = 'id' } = tables[table];
  const { rows } = await connection.query(
    `SELECT to_jsonb(source) AS row FROM (
      SELECT ${Object.keys(shape).join(', ')} FROM public.${table}
      WHERE ($1::${cursorType} IS NULL OR ${key} > $1)
      ORDER BY ${key} LIMIT ${pageSize}
    ) source`,
    [afterId]
  );
  return rows.map(({ row }) => row);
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
      const id = shape[key].parse(previousId);
      return { table, kind: 'delete', id };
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
        return [[column, value]];
      })
    );
    z.object(shape).parse(row);
    if (previousId !== undefined && previousId !== row[key]) {
      throw new Error('Account WAL source ID changed');
    }
    return { table, kind: 'upsert', row };
  });
}

export function applyAccountBatch(db, batch) {
  return applyPostgresBatch(db, replicationSource, batch, (database, change, previous) => {
    const { table } = change;
    if (!Object.hasOwn(tables, table)) throw new Error('Unknown account snapshot table');
    const { shape, key = 'id' } = tables[table];
    if (change.kind === 'delete') {
      return database
        .prepare(`DELETE FROM ${table} WHERE ${key} = ? AND ${atCheckpoint}`)
        .bind(shape[key].parse(change.id), replicationSource, previous);
    }
    if (change.kind !== 'upsert') throw new Error('Unsupported account replication operation');
    const row = z.object(shape).parse(change.row);
    const columns = Object.keys(shape);
    return database
      .prepare(
        `INSERT INTO ${table} (${columns.join(', ')})
      SELECT ${columns.map(() => '?').join(', ')} WHERE ${atCheckpoint}
      ON CONFLICT(${key}) DO UPDATE SET ${columns
        .filter(column => column !== key)
        .map(column => column + ' = excluded.' + column)
        .join(', ')}`
      )
      .bind(...columns.map(column => row[column]), replicationSource, previous);
  });
}
