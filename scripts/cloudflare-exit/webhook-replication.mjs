const source = 'public.webhook_events';
const atCheckpoint =
  'EXISTS (SELECT 1 FROM migration_checkpoints WHERE source = ? AND position = ?)';
const columns = [
  'id',
  'event_id',
  'event_type',
  'processed_at',
  'status',
  'created_at',
  'updated_at',
  'payload',
  'error_message',
  'completed_at',
  'retry_count',
  'last_retry_at',
  'recoverable',
];

const upsertSql = `
  INSERT INTO webhook_events (${columns.join(', ')})
  SELECT ${columns.map(() => '?').join(', ')} WHERE ${atCheckpoint}
  ON CONFLICT(id) DO UPDATE SET ${columns
    .slice(1)
    .map(column => `${column} = excluded.${column}`)
    .join(', ')}
`;

function parsePosition(position) {
  if (typeof position !== 'string' || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(position)) {
    throw new Error('Invalid PostgreSQL replication position');
  }
  const [upper, lower] = position.split('/').map(value => parseInt(value, 16));
  return {
    text: [upper, lower].map(value => value.toString(16).toUpperCase()).join('/'),
    offset: (BigInt(upper) << 32n) + BigInt(lower),
  };
}

function d1Value(column, value) {
  if (value === null) return null;
  if (column === 'payload') return JSON.stringify(value);
  if (column === 'recoverable') return Number(value);
  return value;
}

function prepareChange(db, change, previous) {
  if (change.kind === 'delete') {
    return db
      .prepare(`DELETE FROM webhook_events WHERE id = ? AND ${atCheckpoint}`)
      .bind(change.id, source, previous);
  }
  if (change.kind === 'upsert') {
    return db
      .prepare(upsertSql)
      .bind(...columns.map(column => d1Value(column, change.row[column])), source, previous);
  }
  if (change.kind !== 'patch') throw new Error('Unsupported webhook receipt change');

  const { id } = change.row;
  const fields = columns.slice(1).filter(column => Object.hasOwn(change.row, column));
  if (fields.length === 0) throw new Error('Webhook receipt patch has no fields');
  // Require the prior row and leave any unchanged TOAST columns intact.
  return db
    .prepare(
      `
    INSERT INTO webhook_events (id, event_id, event_type)
    SELECT ?, (SELECT event_id FROM webhook_events WHERE id = ?),
      (SELECT event_type FROM webhook_events WHERE id = ?) WHERE ${atCheckpoint}
    ON CONFLICT(id) DO UPDATE SET ${fields.map(column => `${column} = ?`).join(', ')}
  `
    )
    .bind(
      id,
      id,
      id,
      source,
      previous,
      ...fields.map(column => d1Value(column, change.row[column]))
    );
}

const timestamps = new Set([
  'processed_at',
  'created_at',
  'updated_at',
  'completed_at',
  'last_retry_at',
]);

export function normalizeWebhookReceipt(row) {
  return Object.fromEntries(
    Object.entries(row).map(([column, value]) => {
      if (!timestamps.has(column) || value === null) return [column, value];
      const match =
        /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00(?::00)?)$/.exec(
          value
        );
      if (!match) throw new Error('Expected a UTC PostgreSQL webhook timestamp');
      const [, date, time, fraction = ''] = match;
      return [column, `${date}T${time}.${fraction.padEnd(6, '0')}Z`];
    })
  );
}

export function decodeWebhookReceiptTransaction(transaction) {
  return transaction.change.map(change => {
    if (change.schema !== 'public' || change.table !== 'webhook_events') {
      throw new Error('Unexpected webhook replication source');
    }
    const key = change.oldkeys?.keynames.indexOf('id');
    const previousId = key >= 0 ? change.oldkeys.keyvalues[key] : undefined;
    if (change.kind === 'delete') {
      if (!previousId) throw new Error('Webhook receipt delete has no source ID');
      return { kind: 'delete', id: previousId };
    }
    if (change.kind !== 'insert' && change.kind !== 'update') {
      throw new Error('Unsupported webhook WAL operation');
    }
    const row = Object.fromEntries(
      change.columnnames.map((column, index) => {
        if (!columns.includes(column)) throw new Error('Unexpected webhook receipt column');
        const value = change.columnvalues[index];
        return [column, column === 'payload' && value !== null ? JSON.parse(value) : value];
      })
    );
    if (!row.id || (previousId && previousId !== row.id)) {
      throw new Error('Webhook receipt source ID changed');
    }
    return {
      kind: change.kind === 'insert' ? 'upsert' : 'patch',
      row: normalizeWebhookReceipt(row),
    };
  });
}

export async function applyWebhookReceiptBatch(db, { previousPosition, position, changes }) {
  const previous = parsePosition(previousPosition);
  const next = parsePosition(position);
  if (next.offset <= previous.offset) throw new Error('Replication checkpoint must advance');

  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([previous.text, next.text, changes]))
  );
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(
    ''
  );
  const statements = changes.map(change => prepareChange(db, change, previous.text));
  // Keep the checkpoint and writes in one transaction, including when another importer races us.
  const results = await db.batch([
    ...statements,
    db
      .prepare(
        'UPDATE migration_checkpoints SET position = ?, batch_digest = ? WHERE source = ? AND position = ?'
      )
      .bind(next.text, key, source, previous.text),
    db
      .prepare('SELECT position, batch_digest FROM migration_checkpoints WHERE source = ?')
      .bind(source),
  ]);
  if (results.at(-2).meta.changes === 1) return 'applied';

  const checkpoint = results.at(-1).results[0];
  if (checkpoint?.position === next.text && checkpoint.batch_digest === key) return 'replayed';
  throw new Error('Webhook replication checkpoint mismatch');
}
