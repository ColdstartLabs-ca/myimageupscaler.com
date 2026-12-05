import { applyPostgresBatch, atCheckpoint } from './replication-checkpoint.mjs';

const source = 'auth.users.blocks';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function decodeIdentityBlockTransaction(transaction) {
  if (!Array.isArray(transaction.change)) throw new Error('Invalid identity WAL transaction');
  return transaction.change.map(change => {
    if (change.schema !== 'auth' || change.table !== 'users') {
      throw new Error('Unexpected identity WAL source');
    }
    const previousIndex = change.oldkeys?.keynames.indexOf('id');
    const previousId = previousIndex >= 0 ? change.oldkeys.keyvalues[previousIndex] : undefined;
    if (change.kind === 'delete') {
      if (!uuid.test(previousId ?? '')) throw new Error('Identity delete is missing a UUID');
      return { userId: previousId, bannedUntil: null, deleted: true };
    }
    if (change.kind !== 'insert' && change.kind !== 'update') {
      throw new Error('Unsupported identity WAL operation');
    }
    const userId = change.columnvalues[change.columnnames.indexOf('id')];
    const bannedUntil = change.columnvalues[change.columnnames.indexOf('banned_until')];
    const deletedAt = change.columnvalues[change.columnnames.indexOf('deleted_at')];
    if (
      !uuid.test(userId ?? '') ||
      (previousId !== undefined && previousId !== userId) ||
      (bannedUntil !== null && !Number.isFinite(Date.parse(bannedUntil))) ||
      (deletedAt !== null && !Number.isFinite(Date.parse(deletedAt)))
    ) {
      throw new Error('Invalid source identity block columns');
    }
    return {
      userId,
      bannedUntil: bannedUntil === null ? null : new Date(bannedUntil).toISOString(),
      deleted: deletedAt !== null,
    };
  });
}

export function applyIdentityBlockBatch(db, batch) {
  return applyPostgresBatch(
    db,
    source,
    batch,
    (database, { userId, bannedUntil, deleted }, previous) => {
      if (
        !uuid.test(userId ?? '') ||
        typeof deleted !== 'boolean' ||
        (bannedUntil !== null && !Number.isFinite(Date.parse(bannedUntil)))
      )
        throw new Error('Invalid identity block');

      const block = database
        .prepare(
          `INSERT INTO legacy_identity_blocks (user_id, banned_until, deleted)
       SELECT ?, ?, ? WHERE ${atCheckpoint}
         AND (? IS NOT NULL OR ? = 1 OR EXISTS (SELECT 1 FROM legacy_identity_blocks WHERE user_id = ?))
       ON CONFLICT(user_id) DO UPDATE SET
         banned_until = excluded.banned_until,
         deleted = MAX(legacy_identity_blocks.deleted, excluded.deleted)
       WHERE legacy_identity_blocks.banned_until IS NOT excluded.banned_until
          OR (legacy_identity_blocks.deleted = 0 AND excluded.deleted = 1)`
        )
        .bind(
          userId,
          bannedUntil,
          Number(deleted),
          source,
          previous,
          bannedUntil,
          Number(deleted),
          userId
        );
      // A hard delete removes the native user too (account, session and activity cascade). Otherwise a
      // deleted user stays in D1 and holds its email against a re-signup.
      return deleted
        ? [
            block,
            database
              .prepare(`DELETE FROM "user" WHERE id = ? AND ${atCheckpoint}`)
              .bind(userId, source, previous),
          ]
        : [block];
    }
  );
}
