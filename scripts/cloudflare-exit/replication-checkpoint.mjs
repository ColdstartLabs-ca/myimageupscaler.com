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

// One WAL transaction can hold more changes than a CreditAuthority batch (64) or a Worker invocation
// (about 1,000 D1 statements) accepts, and it has a single commit position. A transaction therefore
// splits into chunks that all share (previousPosition, position). A checkpoint inside a transaction
// reads "<previous>#<chunks applied>"; the finished transaction leaves the plain position. The digest
// column holds one 64-character digest per chunk, so any chunk of the latest transaction replays.
export const chunkSize = 60;
const digestLength = 64;

export function transactionBatches(previousPosition, position, changes, size = chunkSize) {
  const chunks = Math.max(1, Math.ceil(changes.length / size));
  return Array.from({ length: chunks }, (_, chunk) => ({
    previousPosition,
    position,
    changes: changes.slice(chunk * size, (chunk + 1) * size),
    chunk,
    chunks,
  }));
}

export async function applyPostgresBatch(db, source, batch, prepareChange) {
  const { previousPosition, position, changes, chunk = 0, chunks = 1 } = batch;
  const previous = parsePosition(previousPosition);
  const next = parsePosition(position);
  if (next.offset <= previous.offset) throw new Error('Replication checkpoint must advance');
  if (
    !Number.isInteger(chunks) ||
    chunks < 1 ||
    !Number.isInteger(chunk) ||
    chunk < 0 ||
    chunk >= chunks
  )
    throw new Error('Invalid replication chunk');

  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(
      JSON.stringify(
        chunks === 1
          ? [previous.text, next.text, changes]
          : [previous.text, next.text, changes, chunk, chunks]
      )
    )
  );
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(
    ''
  );
  const expected = chunk === 0 ? previous.text : `${previous.text}#${chunk}`;
  const last = chunk === chunks - 1;
  const results = await db.batch([
    ...changes.flatMap(change => prepareChange(db, change, expected)),
    db
      .prepare(
        `UPDATE migration_checkpoints SET position = ?,
           batch_digest = CASE WHEN ? = 0 THEN ? ELSE batch_digest || ? END
         WHERE source = ? AND position = ?`
      )
      .bind(last ? next.text : `${previous.text}#${chunk + 1}`, chunk, key, key, source, expected),
    db
      .prepare('SELECT position, batch_digest FROM migration_checkpoints WHERE source = ?')
      .bind(source),
  ]);
  if (results.at(-2).meta.changes === 1) return 'applied';

  const stored = results.at(-1).results[0];
  const [base, applied = '0'] = (stored?.position ?? '').split('#');
  const digests = stored?.batch_digest ?? '';
  const at = digests.slice(chunk * digestLength, (chunk + 1) * digestLength);
  // A finished transaction keeps all its chunk digests; an unfinished one keeps the chunks applied.
  const replayed =
    at === key &&
    ((base === next.text && applied === '0' && digests.length === chunks * digestLength) ||
      (base === previous.text &&
        Number(applied) > chunk &&
        digests.length === Number(applied) * digestLength));
  if (replayed) return 'replayed';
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
