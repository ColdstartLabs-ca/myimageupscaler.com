import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const { outputFiles } = await build({
  stdin: {
    contents: `export { CreditAuthority } from '../../../server/cloudflare/credit-authority.mjs';
      export default {
        async fetch(request, env) {
          const { method, args } = await request.json();
          try {
            const value = await env.CREDIT_AUTHORITY.getByName('billing')[method](...args);
            return Response.json(value ?? null);
          } catch (error) {
            return Response.json({ error: error.message }, { status: 409 });
          }
        },
      };`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  external: ['cloudflare:*'],
});

test('credit grants preserve source references, pool balances and durable projection', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
  });
  const id = '66666666-6666-4666-8666-666666666666';
  const other = '77777777-7777-4777-8777-777777777777';
  async function call(method, ...args) {
    const response = await runtime.dispatchFetch('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ method, args }),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error);
    return value;
  }
  try {
    const sink = await runtime.getD1Database('APP_DB');
    const migration = await readFile(
      new URL('../../../d1/migrations/0003_credit_projection.sql', import.meta.url),
      'utf8'
    );
    await sink.batch(
      migration
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => sink.prepare(sql))
    );
    await sink
      .prepare(
        `CREATE TRIGGER fixture_baseline_failure BEFORE INSERT ON credit_balance_projection
         BEGIN SELECT RAISE(ABORT, 'fixture baseline projection unavailable'); END`
      )
      .run();
    await assert.rejects(call('importBalances', id, 3, 24), /baseline projection unavailable/);
    await sink.prepare('DROP TRIGGER fixture_baseline_failure').run();
    await call('importBalances', id, 3, 24);
    await call('importBalances', other, 4, 2);
    await call('importBalances', id, 3, 24);
    assert.deepEqual(
      await sink
        .prepare('SELECT * FROM credit_balance_projection WHERE user_id = ?')
        .bind(id)
        .first(),
      { user_id: id, seq: 0, subscription: 3, purchased: 24 }
    );
    await assert.rejects(call('importBalances', id, 4, 24), /differ/);
    await call('importSubscriptionReferences', ['in_historical']);
    await call('importSubscriptionReferences', ['in_historical']);
    assert.equal(await call('addSubscriptionCredits', id, 25, 'in_historical', null), 3);

    const balances = await Promise.all(
      Array.from({ length: 20 }, () =>
        call('addSubscriptionCredits', id, 100, 'in_fixture', 'Subscription renewal')
      )
    );
    assert.ok(balances.every(balance => balance === 103));
    assert.equal(await call('addSubscriptionCredits', other, 100, 'in_fixture', null), 4);
    assert.equal(await call('addSubscriptionCredits', id, 2, null, 'Manual grant'), 105);
    assert.equal(await call('addSubscriptionCredits', id, 100, 'in_fixture', null), 105);
    await assert.rejects(call('addSubscriptionCredits', id, 0, 'in_bad', null), /positive/);
    await assert.rejects(
      call('addSubscriptionCredits', id, 2147483647, 'in_overflow', null),
      /constraint/i
    );
    const historical = { userId: id, amount: 7, reference: 'pi_historical' };
    await call('importPurchaseReferences', [historical]);
    await call('importPurchaseReferences', [historical]);
    assert.equal(await call('addPurchasedCredits', id, 7, historical.reference), 24);
    await assert.rejects(
      call('importPurchaseReferences', [{ ...historical, amount: 8 }]),
      /different/
    );
    assert.equal(await call('addPurchasedCredits', id, 40, 'in_fixture', 'Credit pack'), 64);
    const purchases = await Promise.all(
      Array.from({ length: 20 }, () =>
        call('addPurchasedCredits', id, 40, 'in_fixture', 'Credit pack')
      )
    );
    assert.ok(purchases.every(balance => balance === 64));
    await assert.rejects(call('addPurchasedCredits', id, 8, 'in_fixture'), /different/);
    await assert.rejects(call('addPurchasedCredits', other, 40, 'in_fixture'), /different/);
    await assert.rejects(call('addPurchasedCredits', id, 2147483647, 'in_overflow'), /constraint/i);
    await assert.rejects(call('addPurchasedCredits', id, 1), /reference/);

    await sink
      .prepare(
        `CREATE TRIGGER fixture_failure BEFORE INSERT ON credit_balance_projection WHEN NEW.seq > 0
      BEGIN SELECT RAISE(ABORT, 'fixture projection unavailable'); END`
      )
      .run();
    await assert.rejects(call('flush'), /fixture projection unavailable/);
    assert.equal(
      await sink.prepare('SELECT count(*) AS count FROM credit_transactions').first('count'),
      0
    );
    await sink.prepare('DROP TRIGGER fixture_failure').run();
    await call('flush');

    const { results } = await sink
      .prepare(
        'SELECT id, user_id, amount, type, reference_id, description FROM credit_transactions ORDER BY amount DESC'
      )
      .all();
    assert.equal(new Set(results.map(result => result.id)).size, 3);
    assert.deepEqual(
      results.map(({ id: _id, ...record }) => record),
      [
        {
          user_id: id,
          amount: 100,
          type: 'subscription',
          reference_id: 'in_fixture',
          description: 'Subscription renewal',
        },
        {
          user_id: id,
          amount: 40,
          type: 'purchase',
          reference_id: 'in_fixture',
          description: 'Credit pack',
        },
        {
          user_id: id,
          amount: 2,
          type: 'subscription',
          reference_id: null,
          description: 'Manual grant',
        },
      ]
    );
    assert.deepEqual(
      await sink
        .prepare('SELECT subscription, purchased FROM credit_balance_projection WHERE user_id = ?')
        .bind(id)
        .first(),
      { subscription: 105, purchased: 64 }
    );
    const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const admissions = await Promise.allSettled(
      Array.from({ length: 20 }, () => call('consumeCredits', id, 110, jobId))
    );
    const accepted = admissions.filter(result => result.status === 'fulfilled');
    assert.equal(accepted.length, 1);
    const { usage_transaction_id: usageId, ...debit } = accepted[0].value;
    assert.deepEqual(debit, {
      new_subscription_balance: 0,
      new_purchased_balance: 59,
      new_total_balance: 59,
      consumed_subscription: 105,
      consumed_purchased: 5,
    });
    assert.ok(
      admissions
        .filter(result => result.status === 'rejected')
        .every(result => /reservation already exists/i.test(result.reason.message))
    );
    await assert.rejects(
      call('consumeCredits', id, 60, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
      /Insufficient credits/
    );
    await assert.rejects(call('refundReservation', other, jobId), /not found/i);
    const refunds = await Promise.all(
      Array.from({ length: 20 }, () => call('refundReservation', id, jobId))
    );
    assert.ok(refunds.every(Boolean));
    await call('flush');
    const settlement = await sink
      .prepare(
        'SELECT type, amount FROM credit_transactions WHERE id = ? OR reference_id = ? ORDER BY amount'
      )
      .bind(usageId, 'reservation_refund_' + jobId)
      .all();
    assert.deepEqual(settlement.results, [
      { type: 'usage', amount: -110 },
      { type: 'refund', amount: 110 },
    ]);
    assert.deepEqual(
      await sink
        .prepare('SELECT subscription, purchased FROM credit_balance_projection WHERE user_id = ?')
        .bind(id)
        .first(),
      { subscription: 105, purchased: 64 }
    );
  } finally {
    await runtime.dispose();
  }
});
