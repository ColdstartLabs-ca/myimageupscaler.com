import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { importAccountSnapshotPage } from '../account-snapshot.mjs';

test('D1 payment recovery retains historical order, owner isolation and a single completion', async () => {
  const fixtureModules = {
    '@opennextjs/cloudflare': 'export const getCloudflareContext = () => globalThis.binding;',
    '@server/analytics':
      'export const trackServerEvent = (...args) => { globalThis.events.push(args); return true; };',
    '@server/supabase/supabaseAdmin':
      'export const supabaseAdmin = { from() { throw new Error("Legacy storage reached"); } };',
    '@shared/config/env': 'export const serverEnv = { ENV: "production" };',
  };
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { recordPaymentFailure, trackPaymentRecovered } from '../../../server/analytics/paymentRecovery.ts';
        export default { async fetch(request, env) {
          globalThis.binding = { env };
          globalThis.events = [];
          const { action, payload } = await request.json();
          if (action === 'record') await recordPaymentFailure(payload);
          const result = action === 'recover' ? await trackPaymentRecovered(payload) : null;
          return Response.json({ result, events: globalThis.events });
        } };
      `,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    write: false,
    format: 'esm',
    plugins: [
      {
        name: 'payment-recovery-fixtures',
        setup(hooks) {
          hooks.onResolve(
            {
              filter:
                /^(@opennextjs\/cloudflare|@server\/(analytics|supabase\/supabaseAdmin)|@shared\/config\/env)$/,
            },
            args => ({ path: args.path, namespace: 'fixtures' })
          );
          hooks.onLoad({ filter: /.*/, namespace: 'fixtures' }, args => ({
            contents: fixtureModules[args.path],
          }));
        },
      },
    ],
  });
  const runtime = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    d1Databases: ['APP_DB'],
    bindings: { PAYMENT_RECOVERY_ON_D1: '1' },
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const name of ['0005_account_reads', '0022_billing_payment_recovery']) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${name}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(sql => sql.trim())
          .filter(Boolean)
          .map(sql => db.prepare(sql))
      );
    }
    const [owner, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const when = '2026-11-30T13:00:00.123555+01:00';
    for (const id of [owner, other]) {
      await db
        .prepare('INSERT INTO profiles (id, created_at, updated_at) VALUES (?, ?, ?)')
        .bind(id, when, when)
        .run();
    }
    const imported = {
      failure_object_id: 'pi_imported',
      user_id: owner,
      purchase_type: 'credit_pack',
      amount_cents: 300,
      currency: 'usd',
      failure_type: 'card_declined',
      recovery_channel: 'checkout_retry',
      failed_at: when,
      recovered_at: null,
      recovery_source_object_id: null,
    };
    await importAccountSnapshotPage(db, 'billing_payment_failures', [imported]);
    await importAccountSnapshotPage(db, 'billing_payment_failures', [imported]);
    await assert.rejects(
      importAccountSnapshotPage(db, 'billing_payment_failures', [{ ...imported, user_id: other }])
    );
    assert.equal(
      await db.prepare('SELECT failed_at FROM billing_payment_failures').first('failed_at'),
      '2026-11-30T12:00:00.123555Z'
    );

    const call = async (action, payload) => {
      const response = await runtime.dispatchFetch('http://localhost/', {
        method: 'POST',
        body: JSON.stringify({ action, payload }),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const payment = {
      userId: owner,
      purchaseType: 'credit_pack',
      amountCents: 500,
      currency: 'USD',
      recoveryChannel: 'checkout retry',
    };
    const failureObjectId = 'pi_workerd_failed';
    await call('record', { ...payment, failureObjectId, failureType: 'Card Declined' });
    await call('record', {
      ...payment,
      userId: other,
      failureObjectId,
      failureType: 'wrong owner',
    });
    const recovered = {
      ...payment,
      candidateFailureObjectIds: ['pi_imported', failureObjectId],
      sourceObjectId: 'pi_workerd_recovered',
    };
    assert.deepEqual(await call('recover', { ...recovered, userId: other }), {
      result: false,
      events: [],
    });
    const result = await call('recover', recovered);
    assert.equal(result.result, true);
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0][1].originalFailureObjectId, failureObjectId);
    assert.equal(result.events[0][2].sourceObjectId, failureObjectId);
    assert.deepEqual(
      await call('recover', { ...recovered, candidateFailureObjectIds: [failureObjectId] }),
      { result: false, events: [] }
    );
    const stored = await db
      .prepare(
        'SELECT user_id, currency, failure_type, recovery_source_object_id FROM billing_payment_failures WHERE failure_object_id = ?'
      )
      .bind(failureObjectId)
      .first();
    assert.deepEqual(stored, {
      user_id: owner,
      currency: 'usd',
      failure_type: 'card_declined',
      recovery_source_object_id: 'pi_workerd_recovered',
    });
  } finally {
    await runtime.dispose();
  }
});
