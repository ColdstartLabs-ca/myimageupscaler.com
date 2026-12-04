import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { previewRollbackRequest, runPreviewRollback } from '../cutover-rollback.mjs';
import * as postgres from './postgres-control.ts';

const [archive, tokenFile] = process.argv.slice(2);
const token = (await readFile(tokenFile, 'utf8')).trim();
const cli = fileURLToPath(new URL('../cutover-rollback.mjs', import.meta.url));
const { startPostgresControl } = postgres.default ?? postgres;
const fixture = await startPostgresControl(archive);
const { database } = fixture;

try {
  const results = [];
  for (const [scenario, interrupt] of [
    ['pre-write', false],
    ['confirmed', false],
    ['ambiguous', false],
    ['pre-write', true],
  ]) {
    const id = randomUUID();
    const start = performance.now();
    const eventId = 'evt_preview_rollback_' + id;
    const reference = 'pi_test_rollback_' + id.replaceAll('-', '_');
    const request = (step, details) => previewRollbackRequest(token, id, scenario, step, details);
    await fixture.invoke('seed', { userId: id, subscription: 0, purchased: 0 });
    await request('prepare');
    await assert.rejects(request('claim-postgres'), /not the active authority/);

    const replay = async () => {
      const { lease, delivered } = await request('claim-postgres');
      if (delivered) return delivered;
      assert.equal(lease.receivedEpoch, 2);
      const event = {
        id: eventId,
        livemode: false,
        type: 'preview.rollback',
        data: { object: { scenario, id } },
      };
      assert.deepEqual(lease.event, event);
      const client = await database.connect();
      try {
        await client.query('BEGIN');
        const claim = await client.query(
          `INSERT INTO public.webhook_events(event_id,event_type,payload,status,processed_at)
           VALUES ($1,$2,$3,'completed',now()) ON CONFLICT(event_id) DO NOTHING`,
          [eventId, event.type, event]
        );
        if (claim.rowCount)
          await client.query('SELECT public.add_purchased_credits($1,6,$2,$3)', [
            id,
            reference,
            'Synthetic rollback purchase',
          ]);
        await client.query('COMMIT');
      } finally {
        client.release(true);
      }
      const receipt = await database.query(
        'SELECT payload,status FROM public.webhook_events WHERE event_id=$1',
        [eventId]
      );
      assert.deepEqual(receipt.rows, [{ payload: event, status: 'completed' }]);
      const proof =
        'postgres-fixture:' +
        createHash('sha256').update(JSON.stringify(lease.event)).digest('hex');
      await assert.rejects(
        request('confirm-postgres', { leaseId: lease.leaseId, proof: 'bad' }),
        /proof/
      );
      return request('confirm-postgres', { leaseId: lease.leaseId, proof });
    };

    if (interrupt) {
      await assert.rejects(
        promisify(execFile)(process.execPath, [
          cli,
          '--preview',
          id,
          scenario,
          tokenFile,
          '--interrupt-after-fence',
        ]),
        { signal: 'SIGTERM' }
      );
      assert.equal((await request('begin')).state.fenced, true);
    }
    const result = await runPreviewRollback(request, { replay });
    assert.deepEqual(await runPreviewRollback(request, { replay }), result);
    const actual = await database.query(
      `SELECT p.purchased_credits_balance AS balance,
         (SELECT count(*)::int FROM public.credit_transactions WHERE user_id=p.id AND reference_id=$2) AS ledger,
         (SELECT count(*)::int FROM public.webhook_events WHERE event_id=$3) AS receipts
       FROM public.profiles p WHERE p.id=$1`,
      [id, reference, eventId]
    );
    if (scenario === 'pre-write') {
      assert.equal(result.state.authority, 'supabase');
      assert.equal(result.replay.eventId, eventId);
      assert.deepEqual(actual.rows, [{ balance: 6, ledger: 1, receipts: 1 }]);
    } else {
      assert.equal(result.state.fenced, true);
      await assert.rejects(request('claim-postgres'), /not the active authority/);
      assert.deepEqual(actual.rows, [{ balance: 0, ledger: 0, receipts: 0 }]);
    }
    results.push({
      scenario,
      interrupt,
      ...actual.rows[0],
      milliseconds: Math.round(performance.now() - start),
    });
  }
  console.log(JSON.stringify(results));
} finally {
  await fixture.close();
}
