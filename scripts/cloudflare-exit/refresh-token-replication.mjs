import { createHash } from 'node:crypto';
import { applyPostgresBatch, atCheckpoint } from './replication-checkpoint.mjs';

// Keeps legacy_refresh_token in step with auth.refresh_tokens. The decoder hashes each token, so
// no raw token leaves the process that reads the WAL.
const source = 'auth.refresh_tokens';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = token => createHash('sha256').update(token).digest('hex');

export function decodeRefreshTokenTransaction(transaction) {
  if (!Array.isArray(transaction.change)) throw new Error('Invalid refresh token WAL transaction');
  return transaction.change.map(change => {
    if (change.schema !== 'auth' || change.table !== 'refresh_tokens') {
      throw new Error('Unexpected refresh token replication source');
    }
    if (change.kind === 'delete') {
      const key = change.oldkeys?.keynames.indexOf('id');
      const id = key >= 0 ? Number(change.oldkeys.keyvalues[key]) : NaN;
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Refresh token delete needs an ID');
      return { id, revoked: true };
    }
    if (change.kind !== 'insert' && change.kind !== 'update') {
      throw new Error('Unsupported refresh token WAL operation');
    }
    const read = column => change.columnvalues?.[change.columnnames?.indexOf(column)];
    const id = Number(read('id'));
    const token = read('token');
    const userId = read('user_id');
    const sessionId = read('session_id');
    const revoked = read('revoked');
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      typeof token !== 'string' ||
      !token ||
      !uuid.test(userId ?? '') ||
      typeof revoked !== 'boolean'
    ) {
      throw new Error('Invalid source refresh token columns');
    }
    // A token without a session cannot be exchanged, so it is carried as revoked.
    const live = uuid.test(sessionId ?? '') && !revoked;
    return {
      id,
      tokenHash: hash(token),
      userId,
      sessionId: live ? sessionId : '00000000-0000-0000-0000-000000000000',
      revoked: !live,
    };
  });
}

export function applyRefreshTokenBatch(db, batch) {
  return applyPostgresBatch(db, source, batch, (database, change, previous) => {
    const { id, revoked } = change;
    if (!Number.isSafeInteger(id) || id <= 0 || typeof revoked !== 'boolean') {
      throw new Error('Invalid refresh token change');
    }
    if (!change.tokenHash) {
      return database
        .prepare(
          `UPDATE legacy_refresh_token SET revoked = 1 WHERE source_id = ? AND ${atCheckpoint}`
        )
        .bind(id, source, previous);
    }
    const { tokenHash, userId, sessionId } = change;
    if (
      !/^[0-9a-f]{64}$/.test(tokenHash ?? '') ||
      !uuid.test(userId ?? '') ||
      !uuid.test(sessionId ?? '')
    ) {
      throw new Error('Invalid refresh token change');
    }
    // A source revocation always lands as 1, even over an in-flight claim (2). A live row never lowers
    // a spent or claimed token back to 0.
    return database
      .prepare(
        `INSERT INTO legacy_refresh_token (token_hash, source_id, user_id, session_id, revoked)
         SELECT ?, ?, ?, ?, ? WHERE ${atCheckpoint}
         ON CONFLICT(token_hash) DO UPDATE SET revoked =
           CASE WHEN excluded.revoked = 1 THEN 1 ELSE legacy_refresh_token.revoked END`
      )
      .bind(tokenHash, id, userId, sessionId, Number(revoked), source, previous);
  });
}
