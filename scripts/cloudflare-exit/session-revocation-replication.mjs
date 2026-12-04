import { atCheckpoint, applyPostgresBatch } from './replication-checkpoint.mjs';

const source = 'auth.sessions.revocations';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function decodeSessionRevocationTransaction(transaction) {
  if (!Array.isArray(transaction.change)) throw new Error('Invalid session WAL transaction');
  const changes = [];
  for (const change of transaction.change) {
    if (change.schema !== 'auth' || change.table !== 'sessions') {
      throw new Error('Unexpected legacy session replication source');
    }
    if (change.kind === 'insert' || change.kind === 'update') continue;
    if (change.kind !== 'delete') throw new Error('Unsupported session WAL operation');
    const key = change.oldkeys?.keynames.indexOf('id');
    const sessionId = key >= 0 ? change.oldkeys.keyvalues[key] : undefined;
    const at = Date.parse(transaction.timestamp);
    if (!uuid.test(sessionId ?? '') || !Number.isFinite(at)) {
      throw new Error('Source session delete requires an ID and commit time');
    }
    changes.push({ sessionId, revokedAt: new Date(at).toISOString() });
  }
  return changes;
}

export function applySessionRevocationBatch(db, batch) {
  return applyPostgresBatch(db, source, batch, (database, { sessionId, revokedAt }, previous) => {
    if (!uuid.test(sessionId ?? '') || !Number.isFinite(Date.parse(revokedAt))) {
      throw new Error('Invalid legacy session revocation');
    }
    return database
      .prepare(
        `INSERT INTO legacy_session_revocations (session_id, revoked_at)
         SELECT ?, ? WHERE ${atCheckpoint} ON CONFLICT(session_id) DO NOTHING`
      )
      .bind(sessionId, revokedAt, source, previous);
  });
}
