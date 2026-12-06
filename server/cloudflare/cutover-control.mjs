import { DurableObject } from 'cloudflare:workers';

export class CutoverControl extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS write_leases (
        operation_id TEXT PRIMARY KEY NOT NULL,
        authority TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        outcome TEXT NOT NULL DEFAULT 'active',
        proof TEXT
      ) WITHOUT ROWID
    `);
    this.storage.sql.exec(
      "CREATE INDEX IF NOT EXISTS unsettled_leases ON write_leases(outcome) WHERE outcome IN ('active', 'uncertain')"
    );
  }

  #state() {
    return this.storage.kv.get('cutover') ?? { authority: 'supabase', epoch: 1, fenced: false };
  }

  #lease(operationId) {
    return this.storage.sql
      .exec('SELECT * FROM write_leases WHERE operation_id = ?', operationId)
      .toArray()[0];
  }

  status() {
    const state = this.#state();
    const { unsettled, cloudflare } = this.storage.sql
      .exec(
        `SELECT count(*) AS unsettled, count(CASE WHEN authority = 'cloudflare' THEN 1 END) AS cloudflare
         FROM write_leases WHERE outcome IN ('active', 'uncertain')`
      )
      .one();
    let rollback = 'reopen_supabase';
    if (state.firstCloudflareWrite || cloudflare > 0) rollback = 'recover_forward';
    else if (unsettled > 0) rollback = 'verify_legacy_writes';

    return { ...state, unsettled, rollback };
  }

  // One page of at most 100 leases after the `after` operation ID, so an operator can walk them all.
  unsettledWrites(after = '') {
    return this.storage.sql
      .exec(
        `SELECT operation_id AS operationId, authority, epoch, outcome FROM write_leases
         WHERE outcome IN ('active', 'uncertain') AND operation_id > ?
         ORDER BY operation_id LIMIT 100`,
        after
      )
      .toArray();
  }

  // An operator who verified a stuck legacy write settles it so the fenced epoch can reopen.
  // A Cloudflare lease is settled only through recovery forward.
  settleLegacyWrite(operationId, outcome, proof) {
    if (!['committed', 'aborted'].includes(outcome))
      throw new Error('Settled outcome must be committed or aborted');
    return this.storage.transactionSync(() => {
      if (!this.#state().fenced) throw new Error('Legacy writes settle only while fenced');
      const lease = this.#lease(operationId);
      if (!lease) throw new Error('Unknown write operation');
      if (lease.authority !== 'supabase')
        throw new Error('Only a legacy Supabase write settles here');
      return this.finishWrite(operationId, outcome, proof);
    });
  }

  acquireWrite(operationId, authority, epoch) {
    if (typeof operationId !== 'string' || !operationId.trim()) {
      throw new Error('Write operation ID is required');
    }
    return this.storage.transactionSync(() => {
      const state = this.#state();
      if (state.epoch !== epoch || state.authority !== authority)
        throw new Error('Writer epoch is stale');
      if (state.fenced) throw new Error('Writes are fenced');

      const [lease] = this.storage.sql
        .exec(
          `INSERT INTO write_leases (operation_id, authority, epoch) VALUES (?, ?, ?)
         ON CONFLICT(operation_id) DO NOTHING RETURNING operation_id`,
          operationId,
          authority,
          epoch
        )
        .toArray();
      if (!lease) throw new Error('Write operation already recorded');
      return { operationId, authority, epoch };
    });
  }

  finishWrite(operationId, outcome, proof) {
    if (!['committed', 'aborted', 'uncertain'].includes(outcome)) {
      throw new Error('Invalid writer outcome');
    }
    if (outcome !== 'uncertain' && (typeof proof !== 'string' || !proof.trim())) {
      throw new Error('Write outcome proof is required');
    }
    return this.storage.transactionSync(() => {
      const lease = this.#lease(operationId);
      if (!lease) throw new Error('Unknown write operation');
      if (lease.outcome === outcome && lease.proof === (proof ?? null)) return this.status();
      if (lease.outcome !== 'active' && lease.outcome !== 'uncertain') {
        throw new Error('Write operation already finalized');
      }

      this.storage.sql.exec(
        'UPDATE write_leases SET outcome = ?, proof = ? WHERE operation_id = ?',
        outcome,
        proof ?? null,
        operationId
      );
      const state = this.#state();
      if (
        lease.authority === 'cloudflare' &&
        outcome === 'committed' &&
        !state.firstCloudflareWrite
      ) {
        state.firstCloudflareWrite = {
          operationId,
          epoch: lease.epoch,
          proof,
          recordedAt: new Date().toISOString(),
        };
        this.storage.kv.put('cutover', state);
      }
      return this.status();
    });
  }

  fence(epoch) {
    return this.storage.transactionSync(() => {
      const state = this.#state();
      if (state.epoch !== epoch) throw new Error('Fence epoch is stale');
      this.storage.kv.put('cutover', { ...state, fenced: true });
      return this.status();
    });
  }

  beginRollback(epoch) {
    if (!Number.isSafeInteger(epoch) || epoch < 1) throw new Error('Invalid rollback epoch');
    return this.storage.transactionSync(() => {
      const key = 'rollback:' + epoch;
      const recorded = this.storage.kv.get(key);
      const state = this.status();
      // A write in flight at begin records verify_legacy_writes. Settling it clears the block, so
      // that one decision re-reads the live state; every other decision stays frozen.
      if (recorded && !(recorded.action === 'verify_legacy_writes' && state.epoch === epoch))
        return recorded;
      if (state.epoch !== epoch) throw new Error('Rollback epoch is stale');
      const decision = {
        epoch,
        action: state.rollback,
        authority: state.authority,
        unsettled: state.unsettled,
        recordedAt: new Date().toISOString(),
        ...(state.firstCloudflareWrite && { firstCloudflareWrite: state.firstCloudflareWrite }),
      };
      this.storage.kv.put('cutover', { ...this.#state(), fenced: true });
      this.storage.kv.put(key, decision);
      return decision;
    });
  }

  activate(authority, fencedEpoch, reconciliationProof) {
    if (authority !== 'supabase' && authority !== 'cloudflare')
      throw new Error('Invalid write authority');
    if (typeof reconciliationProof !== 'string' || !reconciliationProof.trim()) {
      throw new Error('Reconciliation proof is required');
    }
    return this.storage.transactionSync(() => {
      const state = this.status();
      if (
        !state.fenced &&
        state.authority === authority &&
        state.epoch === fencedEpoch + 1 &&
        state.reconciliationProof === reconciliationProof
      ) {
        return state;
      }
      if (state.epoch !== fencedEpoch || !state.fenced) throw new Error('Expected fenced epoch');
      if (state.unsettled > 0) throw new Error('Write leases are unsettled');
      if (authority === 'supabase' && state.firstCloudflareWrite) {
        throw new Error('Supabase reversal requires recovery after the first Cloudflare write');
      }
      if (
        authority === 'supabase' &&
        this.storage.kv.get('rollback:' + fencedEpoch)?.action === 'recover_forward'
      ) {
        throw new Error('Rollback decision requires operator recovery to recover forward');
      }
      this.storage.kv.put('cutover', {
        ...this.#state(),
        authority,
        epoch: state.epoch + 1,
        fenced: false,
        reconciliationProof,
      });
      return this.status();
    });
  }
}
