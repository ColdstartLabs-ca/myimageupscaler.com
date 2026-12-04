export const atCheckpoint =
  'EXISTS (SELECT 1 FROM migration_checkpoints WHERE source = ? AND position = ?)';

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

export async function applyPostgresBatch(db, source, batch, prepareChange) {
  const { previousPosition, position, changes } = batch;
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
  const results = await db.batch([
    ...changes.map(change => prepareChange(db, change, previous.text)),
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
  throw new Error('Replication checkpoint mismatch for ' + source);
}
