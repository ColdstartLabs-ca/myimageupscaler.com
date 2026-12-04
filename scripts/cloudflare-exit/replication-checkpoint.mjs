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
    ...changes.flatMap(change => prepareChange(db, change, previous.text)),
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

// A slot snapshot is too large for one batch: the CreditAuthority takes 64 rows and a Worker
// invocation about 1,000 D1 statements. Split it into ordered pages whose cursors count up to the
// slot's consistent point, so the last page leaves the checkpoint exactly where the first WAL
// delta expects it. A resumed import skips the pages at or below the stored checkpoint.
export function snapshotBatches(changes, consistentPoint, size = 64) {
  const end = parsePosition(consistentPoint).offset;
  const count = Math.max(1, Math.ceil(changes.length / size));
  if (end < BigInt(count)) throw new Error('Consistent point too low for the snapshot pages');
  const text = offset =>
    offset === 0n
      ? '0/0'
      : [offset >> 32n, offset & 0xffffffffn]
          .map(part => part.toString(16).toUpperCase())
          .join('/');
  return Array.from({ length: count }, (_, page) => ({
    previousPosition: page === 0 ? '0/0' : text(end - BigInt(count - page)),
    position: text(end - BigInt(count - page - 1)),
    changes: changes.slice(page * size, (page + 1) * size),
  }));
}
