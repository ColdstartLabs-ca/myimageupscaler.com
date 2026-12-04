import { applyPostgresBatch, atCheckpoint } from './replication-checkpoint.mjs';

const source = 'public.credit_balances';

export function decodeCreditBalanceTransaction(transaction) {
  if (!Array.isArray(transaction.change)) throw new Error('Invalid balance WAL transaction');
  const balances = new Map();
  for (const change of transaction.change) {
    if (change.schema !== 'public' || change.table !== 'profiles')
      throw new Error('Unexpected balance replication source');
    const oldId = change.oldkeys?.keyvalues[change.oldkeys.keynames.indexOf('id')];
    if (change.kind === 'delete') {
      balances.set(oldId, { userId: oldId, subscription: null, purchased: null });
      continue;
    }
    if (!['insert', 'update'].includes(change.kind))
      throw new Error('Unsupported balance WAL operation');
    const get = column => change.columnvalues[change.columnnames.indexOf(column)];
    const userId = get('id');
    if (oldId !== undefined && oldId !== userId) throw new Error('Balance WAL source ID changed');
    balances.set(userId, {
      userId,
      subscription: get('subscription_credits_balance'),
      purchased: get('purchased_credits_balance'),
    });
  }
  return [...balances.values()];
}

export async function applyCreditBalanceBatch(db, authority, batch) {
  const checkpoint = await db
    .prepare('SELECT position FROM migration_checkpoints WHERE source=?')
    .bind(source)
    .first('position');
  // A checkpoint inside a chunked transaction reads "<previous>#<chunks applied>".
  const base = checkpoint?.split('#')[0];
  if (base !== batch.previousPosition && base !== batch.position)
    throw new Error('Balance projection checkpoint mismatch');

  // An unavailable D1 sink leaves an exact DO replay. PostgreSQL retains the WAL until both are current.
  await authority.reconcileLegacyBalances(batch);
  return applyPostgresBatch(db, source, batch, (database, row, previous) => {
    if (row.subscription === null)
      return database
        .prepare(
          `DELETE FROM credit_balance_projection WHERE user_id=? AND ${atCheckpoint}
           AND CASE WHEN seq=0 THEN 1 ELSE json_extract('native projection owns balance', '$') END`
        )
        .bind(row.userId, source, previous);
    return database
      .prepare(
        `INSERT INTO credit_balance_projection(user_id,seq,subscription,purchased)
       SELECT ?,0,?,? WHERE ${atCheckpoint}
       ON CONFLICT(user_id) DO UPDATE SET
       subscription=CASE WHEN credit_balance_projection.seq=0 THEN excluded.subscription ELSE NULL END,
       purchased=excluded.purchased`
      )
      .bind(row.userId, row.subscription, row.purchased, source, previous);
  });
}
