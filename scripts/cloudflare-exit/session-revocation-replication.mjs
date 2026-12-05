import { atCheckpoint, applyPostgresBatch } from './replication-checkpoint.mjs';
import {
  advanceGalleryAuthActivity,
  normalizeGalleryAuthActivity,
} from './gallery-auth-activity.mjs';

const source = 'auth.sessions.revocations';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function decodeSessionRevocationTransaction(transaction) {
  if (!Array.isArray(transaction.change)) throw new Error('Invalid session WAL transaction');
  const changes = [];
  for (const change of transaction.change) {
    if (change.schema !== 'auth' || change.table !== 'sessions') {
      throw new Error('Unexpected legacy session replication source');
    }
    if (change.kind === 'insert' || change.kind === 'update') {
      const read = column => change.columnvalues?.[change.columnnames?.indexOf(column)];
      const userId = read('user_id');
      const timestamps = ['created_at', 'updated_at', 'refreshed_at']
        .map(read)
        .filter(value => value != null)
        .map(normalizeGalleryAuthActivity);
      if (!uuid.test(userId ?? '') || !timestamps.length || timestamps.includes(null)) {
        throw new Error('Source session change requires a user ID and activity time');
      }
      changes.push({ userId, observedAt: timestamps.sort().at(-1) });
      continue;
    }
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
  return applyPostgresBatch(db, source, batch, (database, change, previous) => {
    if (Object.hasOwn(change, 'userId')) {
      const { userId, observedAt } = change;
      if (
        !uuid.test(userId ?? '') ||
        !observedAt ||
        normalizeGalleryAuthActivity(observedAt) !== observedAt
      ) {
        throw new Error('Invalid source session activity');
      }
      return advanceGalleryAuthActivity(database, userId, observedAt, [source, previous]);
    }
    const { sessionId, revokedAt } = change;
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
