import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { applyFinanceBatch } from '../account-snapshot.mjs';
import { importCreditSnapshotPage } from '../credit-snapshot.mjs';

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

test('subscription invoice caps and expiry share one durable credit decision', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
  });
  const owner = '66666666-6666-4666-8666-666666666669';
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
    const db = await runtime.getD1Database('APP_DB');
    const sql = await readFile(
      new URL('../../../d1/migrations/0003_credit_projection.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      sql
        .split(';')
        .map(stmt => stmt.trim())
        .filter(Boolean)
        .map(stmt => db.prepare(stmt))
    );
    await call('importBalances', owner, 90, 5);

    const decisions = await Promise.all(
      Array.from({ length: 8 }, () =>
        call('applySubscriptionInvoice', owner, 'invoice_in_capped', 50, 100, 'never', 'Starter')
      )
    );
    assert.equal(decisions.filter(decision => decision.applied).length, 1);
    assert.ok(decisions.every(decision => decision.creditsAdded === 5));
    assert.deepEqual(
      await call('applySubscriptionInvoice', owner, 'invoice_in_zero', 50, 100, 'never', 'Starter'),
      { applied: true, creditsAdded: 0 }
    );
    assert.deepEqual(
      await call(
        'applySubscriptionInvoice',
        owner,
        'invoice_in_expiring',
        20,
        100,
        'end_of_cycle',
        'Starter'
      ),
      { applied: true, creditsAdded: 20 }
    );
    assert.deepEqual(
      await call('applySubscriptionInvoice', owner, 'invoice_in_zero', 50, 100, 'never', 'Starter'),
      { applied: false, creditsAdded: 0 }
    );
    assert.equal(await call('addSubscriptionCredits', owner, 50, 'invoice_in_zero'), 20);
    // Checkout grants the full first month (legacy add_subscription_credits): an uncapped
    // policy gives Business (maxRollover 0 on renewal) and purchased-credit holders every credit.
    assert.deepEqual(
      await call(
        'applySubscriptionInvoice',
        owner,
        'invoice_in_checkout',
        500,
        Number.MAX_SAFE_INTEGER,
        'never',
        'Business'
      ),
      { applied: true, creditsAdded: 500 }
    );
    await call('flush');
    assert.deepEqual(
      await db.prepare('SELECT subscription,purchased FROM credit_balance_projection').first(),
      { subscription: 520, purchased: 5 }
    );
    assert.deepEqual(
      (await db.prepare('SELECT type,amount FROM credit_transactions ORDER BY amount').all())
        .results,
      [
        { type: 'expiration', amount: -95 },
        { type: 'subscription', amount: 5 },
        { type: 'subscription', amount: 20 },
        { type: 'subscription', amount: 500 },
      ]
    );

    // First invoice and checkout race for invoice_<id>: whichever runs first must grant the full
    // first month, once, to Business and to Starter holders of purchased credits >= the cap.
    const initial = Number.MAX_SAFE_INTEGER;
    const starter = '66666666-6666-4666-8666-66666666666a';
    const business = '66666666-6666-4666-8666-66666666666b';
    await call('importBalances', starter, 0, 400);
    await call('importBalances', business, 0, 0);
    for (const [user, reference, credits] of [
      [starter, 'invoice_in_first_starter', 100],
      [business, 'invoice_in_first_business', 5000],
    ]) {
      assert.deepEqual(
        await call('applySubscriptionInvoice', user, reference, credits, initial, 'never', 'Plan'),
        { applied: true, creditsAdded: credits }
      );
      assert.deepEqual(
        await call('applySubscriptionInvoice', user, reference, credits, initial, 'never', 'Plan'),
        { applied: false, creditsAdded: credits }
      );
    }
    await call('flush');
    assert.deepEqual(
      (
        await db
          .prepare(
            'SELECT user_id,subscription,purchased FROM credit_balance_projection WHERE user_id IN (?,?) ORDER BY user_id'
          )
          .bind(starter, business)
          .all()
      ).results,
      [
        { user_id: starter, subscription: 100, purchased: 400 },
        { user_id: business, subscription: 5000, purchased: 0 },
      ]
    );
  } finally {
    await runtime.dispose();
  }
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
    for (const file of [
      '0003_credit_projection',
      '0004_processing_credit_reservations',
      '0006_async_reservation_context',
      '0007_async_prediction_id',
      '0008_async_observation_state',
      '0009_async_delivery_completion',
      '0010_async_recovery_discovery',
      '0011_async_observation_lease',
      '0035_async_hard_worker_observation',
    ]) {
      const migration = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await sink.batch(
        migration
          .split(';')
          .map(sql => sql.trim())
          .filter(Boolean)
          .map(sql => sink.prepare(sql))
      );
    }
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
    const quota = await Promise.all(
      Array.from({ length: 20 }, () => call('checkAndIncrementBatchLimit', other, 3))
    );
    assert.deepEqual(
      quota
        .filter(result => result.allowed)
        .map(result => result.current_count)
        .sort(),
      [1, 2, 3]
    );
    assert.ok(quota.filter(result => !result.allowed).every(result => result.current_count === 3));
    assert.equal(new Set(quota.map(result => result.reset_at)).size, 1);
    const sourceWindow = Date.parse(quota[0].reset_at) - 3_600_000;
    await call('importBatchUsage', id, sourceWindow, 2);
    await call('importBatchUsage', id, sourceWindow, 2);
    await assert.rejects(call('importBatchUsage', id, sourceWindow, 1), /differs/);
    assert.deepEqual(await call('checkAndIncrementBatchLimit', id, 3), {
      allowed: true,
      current_count: 3,
      batch_limit: 3,
      reset_at: quota[0].reset_at,
    });
    const quotaOwner = randomUUID();
    await call('importBalances', quotaOwner, 0, 8);
    const quotaDelta = (previousPosition, position, count) => ({
      previousPosition,
      position,
      changes: [{ userId: quotaOwner, windowStart: sourceWindow, count }],
    });
    assert.equal(await call('reconcileLegacyBatchUsage', quotaDelta('0/0', '0/1', 3)), 'applied');
    assert.equal(await call('reconcileLegacyBatchUsage', quotaDelta('0/1', '0/2', 2)), 'applied');
    assert.equal(await call('reconcileLegacyBatchUsage', quotaDelta('0/1', '0/2', 2)), 'replayed');
    await assert.rejects(
      call('reconcileLegacyBatchUsage', quotaDelta('0/1', '0/2', 1)),
      /checkpoint/
    );
    assert.equal(
      await call('reconcileLegacyBatchUsage', quotaDelta('0/2', '0/3', null)),
      'applied'
    );
    assert.equal((await call('checkAndIncrementBatchLimit', quotaOwner, 3)).current_count, 1);
    await assert.rejects(call('reconcileLegacyBatchUsage', quotaDelta('0/3', '0/4', 2)), /owns/);
    const provider = 'preview-image-processing';
    await call('recordProviderOutcome', provider, false, 'billing');
    assert.equal(await call('acquireProviderPermit', provider), false);
    await call('recordProviderOutcome', provider, false, 'billing', 5, 0);
    const permits = await Promise.all(
      Array.from({ length: 20 }, () => call('acquireProviderPermit', provider))
    );
    assert.equal(permits.filter(Boolean).length, 1);
    await call('recordProviderOutcome', provider, true);
    assert.equal(await call('acquireProviderPermit', provider), true);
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
    const staleUsageId = results.find(record => record.type === 'purchase').id;
    await sink
      .prepare(
        `INSERT INTO processing_credit_reservations
       (job_id, user_id, usage_transaction_id, amount, consumed_subscription, consumed_purchased,
        status, created_at, updated_at) VALUES (?, ?, ?, 110, 105, 5, 'processing', ?, ?)`
      )
      .bind(jobId, other, staleUsageId, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z')
      .run();
    const refunds = await Promise.all(
      Array.from({ length: 20 }, () => call('refundReservation', id, jobId))
    );
    assert.ok(refunds.every(Boolean));
    await assert.rejects(call('flush'), /constraint/i);
    assert.equal(
      await sink.prepare('SELECT id FROM credit_transactions WHERE id = ?').bind(usageId).first(),
      null
    );
    await sink
      .prepare('DELETE FROM processing_credit_reservations WHERE job_id = ?')
      .bind(jobId)
      .run();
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
    const durableReservation = await sink
      .prepare(
        `SELECT r.status, r.amount, r.consumed_subscription, r.consumed_purchased,
           r.usage_transaction_id, c.type AS refund_type
         FROM processing_credit_reservations r
         JOIN credit_transactions c ON c.id = r.refund_transaction_id
         WHERE r.job_id = ?`
      )
      .bind(jobId)
      .first();
    assert.deepEqual(durableReservation, {
      status: 'refunded',
      amount: 110,
      consumed_subscription: 105,
      consumed_purchased: 5,
      usage_transaction_id: usageId,
      refund_type: 'refund',
    });
    const imported = {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      user_id: id,
      amount: 9,
      type: 'purchase',
      reference_id: 'pi_snapshot',
      description: 'Snapshot fixture',
      created_at: '2026-12-02T03:02:01.123456Z',
    };
    const authority = {
      importPurchaseReferences: values => call('importPurchaseReferences', values),
      importSubscriptionReferences: values => call('importSubscriptionReferences', values),
    };
    await importCreditSnapshotPage(sink, authority, [imported]);
    await importCreditSnapshotPage(sink, authority, [imported]);
    await assert.rejects(
      importCreditSnapshotPage(sink, authority, [{ ...imported, amount: 10 }]),
      /constraint/i
    );
    assert.equal(await call('addPurchasedCredits', id, 9, imported.reference_id), 64);
    await call('flush');
    assert.deepEqual(
      (
        await sink
          .prepare('SELECT * FROM credit_transactions WHERE reference_id = ?')
          .bind(imported.reference_id)
          .all()
      ).results,
      [imported]
    );
    await sink
      .prepare(
        'CREATE TABLE migration_checkpoints (source TEXT PRIMARY KEY, position TEXT, batch_digest TEXT)'
      )
      .run();
    await sink
      .prepare("INSERT INTO migration_checkpoints VALUES ('public.credit_state', '0/0', NULL)")
      .run();
    const latePurchase = { ...imported, id: randomUUID(), reference_id: 'pi_after_snapshot' };
    const lateInvoice = {
      ...imported,
      id: randomUUID(),
      type: 'subscription',
      reference_id: 'invoice_in_after_snapshot',
    };
    const late = {
      previousPosition: '0/0',
      position: '0/1',
      changes: [latePurchase, lateInvoice].map(row => ({
        kind: 'upsert',
        table: 'credit_transactions',
        row,
      })),
    };
    await assert.rejects(
      applyFinanceBatch(sink, late, {
        ...authority,
        importPurchaseReferences: () => Promise.reject(new Error('credit authority unavailable')),
      }),
      /credit authority unavailable/
    );
    // The DO import runs first, so the failed attempt leaves D1 untouched and a resume re-applies the page.
    assert.equal(
      await sink
        .prepare("SELECT position FROM migration_checkpoints WHERE source = 'public.credit_state'")
        .first('position'),
      '0/0'
    );
    assert.equal(await applyFinanceBatch(sink, late, authority), 'applied');
    assert.equal(await applyFinanceBatch(sink, late, authority), 'replayed');
    // A batch from the wrong position is rejected before it reaches the CreditAuthority.
    let touched = false;
    await assert.rejects(
      applyFinanceBatch(
        sink,
        { ...late, previousPosition: '0/5', position: '0/9' },
        new Proxy(authority, { get: (target, key) => ((touched = true), target[key]) })
      ),
      /checkpoint mismatch/
    );
    assert.equal(touched, false);
    assert.equal(await call('addPurchasedCredits', id, 9, latePurchase.reference_id), 64);
    const invoiceRetry = await call(
      'applySubscriptionInvoice',
      id,
      lateInvoice.reference_id,
      9,
      100,
      'never',
      'Fixture'
    );
    assert.equal(invoiceRetry.applied, false);
    assert.equal(
      await sink
        .prepare('SELECT count(*) AS count FROM credit_transactions WHERE reference_id IN (?,?)')
        .bind(latePurchase.reference_id, lateInvoice.reference_id)
        .first('count'),
      2
    );
    const asyncUser = '88888888-8888-4888-8888-888888888888';
    const asyncJob = '99999999-9999-4999-8999-999999999999';
    const token = 'preview-synthetic-delivery-token-00001';
    const input = {
      userId: asyncUser,
      jobId: asyncJob,
      fingerprint: 'a'.repeat(64),
      storagePath: asyncUser + '/synthetic.webp',
      model: 'preview-model',
      tier: 'preview',
      workerRay: 'bound-ray-fixture',
      resultContext: { fixture: true },
      amount: 5,
      batchLimit: 1,
      deliveryToken: token,
      deliveryHash: createHash('sha256').update(token).digest('hex'),
    };
    await call('importBalances', asyncUser, 4, 3);
    await call('recordProviderOutcome', 'image-processing', false, 'billing');
    assert.deepEqual(await call('admitAsyncJob', input), { outcome: 'provider_unavailable' });
    await call('recordProviderOutcome', 'image-processing', true);
    const asyncAdmissions = await Promise.all(
      Array.from({ length: 20 }, () => call('admitAsyncJob', input))
    );
    assert.equal(asyncAdmissions.filter(result => result.outcome === 'admitted').length, 1);
    assert.equal(asyncAdmissions.filter(result => result.outcome === 'replay').length, 19);
    assert.deepEqual(asyncAdmissions[0].balance, { subscription: 0, purchased: 2, total: 2 });
    assert.equal(new Set(asyncAdmissions.map(result => result.reservation.attempt_id)).size, 1);
    assert.deepEqual(await call('admitAsyncJob', { ...input, fingerprint: 'b'.repeat(64) }), {
      outcome: 'conflict',
    });
    assert.deepEqual(await call('admitAsyncJob', { ...input, userId: id }), {
      outcome: 'not_found',
    });
    const nextAsyncJob = 'abababab-abab-4aba-8bab-abababababab';
    assert.equal(
      (await call('admitAsyncJob', { ...input, jobId: nextAsyncJob, amount: 1 })).outcome,
      'batch_limit'
    );
    assert.deepEqual(await call('admitAsyncJob', { ...input, jobId: nextAsyncJob, amount: 3 }), {
      outcome: 'insufficient_credits',
      available: 2,
    });
    await assert.rejects(
      call('admitAsyncJob', { ...input, jobId: nextAsyncJob, deliveryHash: '0'.repeat(64) }),
      /invalid async/i
    );
    await assert.rejects(call('refundReservation', asyncUser, asyncJob), /async/i);
    await call('flush');
    assert.equal(
      await call('observeTail', crypto.randomUUID(), 'exception', 'active_ray:bound-ray-fixture'),
      'legacy'
    );
    assert.equal(
      await call('observeTail', asyncJob, 'exception', 'active_ray:wrong-ray'),
      'handled'
    );
    const hardOutcome = () =>
      sink
        .prepare(
          'SELECT hard_worker_outcome, hard_worker_observed_at, status FROM processing_credit_reservations WHERE job_id = ?'
        )
        .bind(asyncJob)
        .first();
    await call('flush');
    assert.deepEqual(await hardOutcome(), {
      hard_worker_outcome: null,
      hard_worker_observed_at: null,
      status: 'processing',
    });
    for (const result of await Promise.all(
      Array.from({ length: 10 }, () =>
        call('observeTail', asyncJob, 'exceededMemory', 'active_ray:bound-ray-fixture')
      )
    )) {
      assert.equal(result, 'handled');
    }
    await call('flush');
    const observed = await hardOutcome();
    assert.equal(observed.hard_worker_outcome, 'tail_observed_exceededMemory');
    assert.ok(Number.isFinite(Date.parse(observed.hard_worker_observed_at)));
    assert.equal(observed.status, 'processing');
    assert.deepEqual((await call('readAsyncJob', asyncUser, asyncJob)).balance, {
      subscription: 0,
      purchased: 2,
      total: 2,
    });
    assert.equal(
      await call('observeTail', asyncJob, 'exception', 'active_ray:bound-ray-fixture'),
      'handled'
    );
    await call('flush');
    assert.deepEqual(await hardOutcome(), observed);
    const attemptId = asyncAdmissions[0].reservation.attempt_id;
    assert.deepEqual(await call('claimAsyncObservation', other, asyncJob), {
      outcome: 'not_found',
      claimed: false,
    });
    const submitting = await call('claimAsyncObservation', asyncUser, asyncJob);
    assert.equal(submitting.claimed, false);
    assert.equal(submitting.observation_token, null);
    assert.equal(
      await call('recordAsyncPrediction', other, asyncJob, attemptId, 'preview_prediction'),
      false
    );
    assert.equal(
      await call('recordAsyncPrediction', asyncUser, asyncJob, jobId, 'preview_prediction'),
      false
    );
    assert.equal(
      await call('recordAsyncPrediction', asyncUser, asyncJob, attemptId, 'preview_prediction'),
      true
    );
    assert.equal(
      await call('recordAsyncPrediction', asyncUser, asyncJob, attemptId, 'preview_prediction'),
      true
    );
    assert.equal(
      await call('recordAsyncPrediction', asyncUser, asyncJob, attemptId, 'conflicting_prediction'),
      false
    );
    const replay = await call('admitAsyncJob', input);
    assert.equal(replay.reservation.provider_prediction_id, 'preview_prediction');
    assert.equal(replay.reservation.provider_phase, 'processing');
    const observers = await Promise.all(
      Array.from({ length: 20 }, () => call('claimAsyncObservation', asyncUser, asyncJob))
    );
    const winners = observers.filter(result => result.claimed);
    assert.equal(winners.length, 1);
    const [winner] = winners;
    assert.equal(winner.reservation.observation_lease_token, winner.observation_token);
    assert.equal(winner.reservation.attempt_id, attemptId);
    assert.deepEqual(winner.balance, replay.balance);
    assert.equal(
      Date.parse(winner.reservation.observation_lease_expires_at) -
        Date.parse(winner.reservation.next_observation_at),
      5_000
    );
    assert.equal(observers.filter(result => result.observation_token === null).length, 19);
    await sink
      .prepare(
        `CREATE TRIGGER fail_prediction_projection BEFORE UPDATE OF provider_prediction_id
       ON processing_credit_reservations BEGIN SELECT RAISE(ABORT, 'prediction sink unavailable'); END`
      )
      .run();
    await assert.rejects(call('flush'), /prediction sink unavailable/);
    assert.equal(
      await sink
        .prepare(
          'SELECT provider_prediction_id FROM processing_credit_reservations WHERE job_id = ?'
        )
        .bind(asyncJob)
        .first('provider_prediction_id'),
      null
    );
    await sink.prepare('DROP TRIGGER fail_prediction_projection').run();
    const setPrediction = sink.prepare(
      'UPDATE processing_credit_reservations SET provider_prediction_id = ? WHERE job_id = ?'
    );
    await setPrediction.bind('conflicting_destination', asyncJob).run();
    await assert.rejects(call('flush'), /projection conflicts/);
    await setPrediction.bind(null, asyncJob).run();
    await call('flush');
    await call('flush');
    assert.deepEqual(
      await sink
        .prepare(
          'SELECT execution_mode, request_fingerprint, resolved_model, status, provider_prediction_id, provider_phase FROM processing_credit_reservations WHERE job_id = ?'
        )
        .bind(asyncJob)
        .first(),
      {
        execution_mode: 'replicate_async_v1',
        request_fingerprint: input.fingerprint,
        resolved_model: input.model,
        status: 'processing',
        provider_prediction_id: 'preview_prediction',
        provider_phase: 'processing',
      }
    );
    const failure = {
      status: 'failed',
      failureKind: 'billing',
      failureMessage: 'Fixture rejection',
    };
    const apply = (attempt, lease, observation) =>
      call('applyAsyncObservation', asyncUser, asyncJob, attempt, lease, observation);
    assert.equal((await apply(jobId, winner.observation_token, failure)).transitioned, false);
    assert.equal((await apply(attemptId, jobId, failure)).transitioned, false);
    assert.equal((await apply(attemptId, null, failure)).transitioned, false);
    await assert.rejects(
      apply(attemptId, winner.observation_token, { ...failure, failureKind: 'unknown' }),
      /invalid provider failure kind/i
    );
    await sink
      .prepare(
        `CREATE TRIGGER fixture_refund_failure BEFORE UPDATE OF failure_code
       ON processing_credit_reservations BEGIN SELECT RAISE(ABORT, 'fixture refund unavailable'); END`
      )
      .run();
    const observations = await Promise.all(
      Array.from({ length: 20 }, () => apply(attemptId, winner.observation_token, failure))
    );
    assert.equal(observations.filter(result => result.transitioned).length, 1);
    for (const result of observations) {
      assert.deepEqual(result.balance, { subscription: 4, purchased: 3, total: 7 });
      assert.equal(result.reservation.status, 'refunded');
      assert.equal(result.reservation.provider_phase, 'failed');
      assert.equal(result.reservation.failure_code, 'PROCESSING_FAILED');
      assert.equal(result.reservation.failure_reason, failure.failureMessage);
    }
    await assert.rejects(call('flush'), /fixture refund unavailable/);
    const asyncRefunds = sink
      .prepare("SELECT amount FROM credit_transactions WHERE user_id = ? AND type = 'refund'")
      .bind(asyncUser);
    assert.deepEqual((await asyncRefunds.all()).results, []);
    await sink.prepare('DROP TRIGGER fixture_refund_failure').run();
    await call('flush');
    assert.deepEqual((await asyncRefunds.all()).results, [{ amount: 5 }]);
    assert.deepEqual(
      await sink
        .prepare(
          'SELECT status, provider_phase, failure_code, failure_reason, next_observation_at FROM processing_credit_reservations WHERE job_id = ?'
        )
        .bind(asyncJob)
        .first(),
      {
        status: 'refunded',
        provider_phase: 'failed',
        failure_code: 'PROCESSING_FAILED',
        failure_reason: failure.failureMessage,
        next_observation_at: null,
      }
    );
    assert.equal(
      (await call('admitAsyncJob', { ...input, jobId: nextAsyncJob })).outcome,
      'provider_unavailable'
    );
    await call('recordProviderOutcome', 'image-processing', true);
    const retry = await call('admitAsyncJob', { ...input, jobId: nextAsyncJob });
    assert.equal(retry.outcome, 'admitted');
    const prediction = 'preview_next_prediction';
    assert.equal(
      await call(
        'recordAsyncPrediction',
        asyncUser,
        nextAsyncJob,
        retry.reservation.attempt_id,
        prediction
      ),
      true
    );
    const lease = await call('claimAsyncObservation', asyncUser, nextAsyncJob);
    const applyRetry = observation =>
      call(
        'applyAsyncObservation',
        asyncUser,
        nextAsyncJob,
        retry.reservation.attempt_id,
        lease.observation_token,
        observation
      );
    await assert.rejects(
      applyRetry({ status: 'succeeded', outputUrl: 'https://example.test/image.webp' }),
      /invalid provider output/i
    );
    const staged = await applyRetry({
      status: 'succeeded',
      outputUrl: 'https://abc.replicate.delivery/output.webp',
      outputMimeType: 'image/webp',
      providerCompletedAt: new Date().toISOString(),
    });
    assert.equal(staged.transitioned, true);
    assert.equal(staged.reservation.provider_phase, 'succeeded');
    assert.deepEqual(staged.balance, retry.balance);
    assert.equal((await applyRetry(failure)).transitioned, false);
    await call('flush');
    assert.deepEqual(
      await sink
        .prepare(
          'SELECT provider_phase, output_url FROM processing_credit_reservations WHERE job_id = ?'
        )
        .bind(nextAsyncJob)
        .first(),
      { provider_phase: 'succeeded', output_url: staged.reservation.output_url }
    );
    const claimDelivery = (user = asyncUser, hash = input.deliveryHash) =>
      call('claimAsyncDelivery', user, nextAsyncJob, hash);
    assert.deepEqual(await claimDelivery(other), { outcome: 'not_found' });
    assert.deepEqual(await claimDelivery(asyncUser, '0'.repeat(64)), { outcome: 'not_found' });
    const deliveries = await Promise.all(Array.from({ length: 20 }, () => claimDelivery()));
    const [delivery] = deliveries.filter(result => result.outcome === 'available');
    assert.ok(delivery);
    assert.equal(deliveries.filter(result => result.outcome === 'busy').length, 19);
    assert.equal(delivery.output_url, staged.reservation.output_url);
    const release = token =>
      call('releaseAsyncDelivery', asyncUser, nextAsyncJob, input.deliveryHash, token);
    const acknowledge = (token, url = delivery.output_url) =>
      call('acknowledgeAsyncDelivery', asyncUser, nextAsyncJob, input.deliveryHash, token, {
        url,
        mimeType: delivery.output_mime_type,
        expiresAt: delivery.output_expires_at,
      });
    assert.equal(await release(jobId), false);
    assert.equal(await release(delivery.lease_token), true);
    assert.equal(await release(delivery.lease_token), false);
    const replacement = await claimDelivery();
    assert.equal(replacement.outcome, 'available');
    assert.notEqual(replacement.lease_token, delivery.lease_token);
    assert.deepEqual(await acknowledge(delivery.lease_token), { outcome: 'lease_expired' });
    assert.deepEqual(await acknowledge(replacement.lease_token, 'wrong-url'), {
      outcome: 'not_found',
    });

    const acknowledgements = await Promise.all(
      Array.from({ length: 20 }, () => acknowledge(replacement.lease_token))
    );
    assert.equal(acknowledgements.filter(result => result.outcome === 'acknowledged').length, 1);
    assert.equal(
      acknowledgements.filter(result => result.outcome === 'already_acknowledged').length,
      19
    );
    assert.equal((await applyRetry(failure)).transitioned, false);
    assert.equal(await release(replacement.lease_token), false);
    await call('flush');
    const completed = await sink
      .prepare(
        'SELECT status, completed_at, acknowledged_at, delivery_attempted_at, refund_transaction_id FROM processing_credit_reservations WHERE job_id = ?'
      )
      .bind(nextAsyncJob)
      .first();
    assert.equal(completed.status, 'completed');
    assert.equal(completed.completed_at, completed.acknowledged_at);
    assert.ok(completed.acknowledged_at >= completed.delivery_attempted_at);
    assert.equal(completed.refund_transaction_id, null);
    assert.deepEqual((await asyncRefunds.all()).results, [{ amount: 5 }]);
    assert.deepEqual(await call('readAsyncJob', other, nextAsyncJob, input.fingerprint), {
      outcome: 'not_found',
    });
    assert.deepEqual(await call('readAsyncJob', asyncUser, nextAsyncJob, 'c'.repeat(64)), {
      outcome: 'conflict',
    });
    assert.deepEqual(
      await call('readAsyncJob', asyncUser, crypto.randomUUID(), input.fingerprint),
      {
        outcome: 'new',
      }
    );
    assert.equal(
      (await call('readAsyncJob', asyncUser, nextAsyncJob)).reservation.status,
      'completed'
    );
    assert.equal(await call('claimAsyncTerminalEffects', other, nextAsyncJob), false);
    const effects = await Promise.all(
      Array.from({ length: 12 }, () => call('claimAsyncTerminalEffects', asyncUser, nextAsyncJob))
    );
    assert.equal(effects.filter(Boolean).length, 1);

    const recoveryInput = {
      ...input,
      jobId: crypto.randomUUID(),
      model: 'real-esrgan',
      amount: 1,
      batchLimit: 10,
      resultContext: { recovery: { modelId: 'real-esrgan-large' } },
    };
    const original = await call('admitAsyncJob', recoveryInput);
    const originalAttempt = original.reservation.attempt_id;
    await call(
      'recordAsyncPrediction',
      asyncUser,
      recoveryInput.jobId,
      originalAttempt,
      'original_prediction'
    );
    const observer = await call('claimAsyncObservation', asyncUser, recoveryInput.jobId);
    assert.equal(
      (
        await call(
          'prepareAsyncRecovery',
          asyncUser,
          recoveryInput.jobId,
          originalAttempt,
          crypto.randomUUID()
        )
      ).outcome,
      'unchanged'
    );
    const prepared = await call(
      'prepareAsyncRecovery',
      asyncUser,
      recoveryInput.jobId,
      originalAttempt,
      observer.observation_token
    );
    assert.equal(prepared.outcome, 'queued');
    assert.equal(prepared.reservation.resolved_model, 'real-esrgan-large');
    assert.equal(
      prepared.reservation.execution_deadline_at,
      original.reservation.execution_deadline_at
    );
    assert.equal(prepared.reservation.attempt_history[0].predictionId, 'original_prediction');
    assert.deepEqual(prepared.balance, original.balance);
    assert.equal(
      (
        await call(
          'applyAsyncObservation',
          asyncUser,
          recoveryInput.jobId,
          originalAttempt,
          observer.observation_token,
          failure
        )
      ).transitioned,
      false
    );
    const recoveryClaims = await Promise.all(
      Array.from({ length: 20 }, () => call('claimAsyncRecovery', asyncUser, recoveryInput.jobId))
    );
    assert.equal(recoveryClaims.filter(job => job.claimed).length, 1);
    const newAttempt = prepared.reservation.attempt_id;
    assert.notEqual(newAttempt, originalAttempt);
    assert.equal(
      await call('recordAsyncPrediction', asyncUser, recoveryInput.jobId, originalAttempt, 'stale'),
      false
    );
    assert.equal(
      await call(
        'recordAsyncPrediction',
        asyncUser,
        recoveryInput.jobId,
        newAttempt,
        'recovery_prediction'
      ),
      true
    );
    await call('flush');
    assert.deepEqual(
      await sink
        .prepare(
          'SELECT attempt_id, provider_prediction_id, recovery_count, provider_phase FROM processing_credit_reservations WHERE job_id = ?'
        )
        .bind(recoveryInput.jobId)
        .first(),
      {
        attempt_id: newAttempt,
        provider_prediction_id: 'recovery_prediction',
        recovery_count: 1,
        provider_phase: 'processing',
      }
    );
    const recoveryObserver = await call('claimAsyncObservation', asyncUser, recoveryInput.jobId);
    assert.equal(
      (
        await call(
          'prepareAsyncRecovery',
          asyncUser,
          recoveryInput.jobId,
          newAttempt,
          recoveryObserver.observation_token
        )
      ).outcome,
      'unchanged'
    );
    await call('flush');
    const projectedLease = await sink
      .prepare(
        'SELECT observation_lease_expires_at FROM processing_credit_reservations WHERE job_id = ?'
      )
      .bind(recoveryInput.jobId)
      .first('observation_lease_expires_at');
    assert.equal(projectedLease, recoveryObserver.reservation.observation_lease_expires_at);

    const policy = {
      windowMinutes: 15,
      minimumAttempts: 20,
      warningRatio: 0.05,
      criticalRatio: 0.1,
      criticalBaselineMultiplier: 3,
      alertCooldownMinutes: 30,
    };
    const alertProvider = 'fixture-health-alert';
    const empty = await call('claimProviderHealthAlert', alertProvider, policy);
    assert.equal(empty.attempts, 0);
    assert.equal(empty.should_alert, false);
    assert.equal(empty.baseline_ratio, null);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const failureType = attempt === 18 ? 'timeout' : 'billing';
      await call(
        'recordProviderOutcome',
        alertProvider,
        attempt < 18,
        attempt < 18 ? null : failureType
      );
    }
    const alerts = await Promise.all(
      Array.from({ length: 20 }, () => call('claimProviderHealthAlert', alertProvider, policy))
    );
    assert.equal(alerts.filter(alert => alert.should_alert).length, 1);
    assert.equal(alerts.find(alert => alert.should_alert).severity, 'critical');
    assert.ok(
      alerts.every(
        alert =>
          alert.attempts === 20 &&
          alert.failures === 2 &&
          alert.failure_ratio === 0.1 &&
          alert.billing_failures === 1 &&
          alert.circuit_status === 'open'
      )
    );
    await call('releaseProviderHealthAlert', alertProvider);
    assert.equal(
      (await call('claimProviderHealthAlert', alertProvider, policy)).should_alert,
      true
    );
    {
      const adjustedUser = '68686868-6868-4868-8868-686868686868';
      await call('importBalances', adjustedUser, 5, 7);
      const competing = await Promise.all(
        [20, 25].map(total => call('setAdminCreditBalance', adjustedUser, id, total, 12, 'Fixture'))
      );
      assert.deepEqual(competing.map(result => result.outcome).sort(), ['stale', 'updated']);
      const updatedTotal = competing[0].outcome === 'updated' ? 20 : 25;
      const replay = await call(
        'setAdminCreditBalance',
        adjustedUser,
        id,
        updatedTotal,
        12,
        'Fixture'
      );
      assert.deepEqual(replay, { outcome: 'updated', purchased: updatedTotal - 5 });
      assert.deepEqual(
        await call('setAdminCreditBalance', adjustedUser, id, 4, updatedTotal, null),
        {
          outcome: 'pool_limit',
        }
      );
      assert.deepEqual(
        await call('setAdminCreditBalance', adjustedUser, id, 12, updatedTotal, null),
        {
          outcome: 'updated',
          purchased: 7,
        }
      );
      await call('flush');
      const { results: adjustments } = await sink
        .prepare(
          'SELECT amount, type, reference_id, description FROM credit_transactions WHERE user_id = ? ORDER BY amount DESC'
        )
        .bind(adjustedUser)
        .all();
      assert.deepEqual(
        adjustments.map(row => [row.amount, row.type]),
        [
          [updatedTotal - 12, 'bonus'],
          [12 - updatedTotal, 'clawback'],
        ]
      );
      assert.ok(
        adjustments.every(
          row =>
            row.reference_id.startsWith('admin_' + id + '_') &&
            row.description.includes('[Admin: ' + id + ']')
        )
      );
      assert.match(adjustments[0].description, /Fixture/);
      assert.deepEqual(
        await sink
          .prepare(
            'SELECT subscription, purchased FROM credit_balance_projection WHERE user_id = ?'
          )
          .bind(adjustedUser)
          .first(),
        { subscription: 5, purchased: 7 }
      );
    }
    const refundOwner = '79555555-5555-4555-8555-555555555555';
    const sourceReference = 'auto_top_up:pi_credit_clawback_fixture';
    await call('importBalances', refundOwner, 10, 0);
    await call('addPurchasedCredits', refundOwner, 30, sourceReference, 'Fixture automatic top-up');
    await call('consumeCredits', refundOwner, 20, '79555555-5555-4555-8555-555555555556');
    assert.deepEqual(await call('clawbackCreditGrant', other, sourceReference, 'Wrong account'), {
      outcome: 'missing',
    });
    const corrections = await Promise.all(
      Array.from({ length: 8 }, () =>
        call('clawbackCreditGrant', refundOwner, sourceReference, 'Fixture payment refund')
      )
    );
    assert.equal(corrections.filter(result => result.outcome === 'clawed_back').length, 1);
    assert.equal(corrections.filter(result => result.outcome === 'replayed').length, 7);
    await call('flush');
    assert.deepEqual(
      await sink
        .prepare(
          "SELECT type, amount, reference_id FROM credit_transactions WHERE user_id = ? AND type = 'clawback'"
        )
        .bind(refundOwner)
        .first(),
      { type: 'clawback', amount: -20, reference_id: sourceReference + '_clawback' }
    );
    assert.deepEqual(
      await sink
        .prepare('SELECT subscription, purchased FROM credit_balance_projection WHERE user_id = ?')
        .bind(refundOwner)
        .first(),
      { subscription: 0, purchased: 0 }
    );
    {
      const migratedOwner = randomUUID();
      const migratedJob = randomUUID();
      const migratedDebit = randomUUID();
      const migratedAttempt = randomUUID();
      const migratedLease = randomUUID();
      const now = new Date().toISOString();
      const expires = new Date(Date.now() + 600_000).toISOString();
      const leaseExpires = new Date(Date.now() + 120_000).toISOString();
      const batchStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
      const token = randomUUID();
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const fingerprint = 'a'.repeat(64);
      const output = {
        url: 'https://replicate.delivery/fixture.webp',
        mimeType: 'image/webp',
        expiresAt: expires,
      };
      await call('importBalances', migratedOwner, 3, 2);
      await call('importBatchUsage', migratedOwner, batchStart, 1);
      await sink.batch([
        sink
          .prepare(
            `INSERT INTO credit_transactions(id,user_id,amount,type,reference_id,created_at)
         VALUES(?,?,-3,'usage',?,?)`
          )
          .bind(migratedDebit, migratedOwner, migratedJob, now),
        sink
          .prepare(
            `INSERT INTO processing_credit_reservations (
          job_id,user_id,usage_transaction_id,amount,consumed_subscription,consumed_purchased,
          status,created_at,updated_at,execution_mode,request_fingerprint,input_storage_path,
          resolved_provider,resolved_model,quality_tier,result_context,attempt_id,attempt_started_at,
          provider_phase,provider_prediction_id,next_observation_at,execution_deadline_at,batch_window_start,
          async_delivery_token,delivery_token_hash,output_url,output_mime_type,output_expires_at,
          delivery_deadline_at,delivery_attempted_at
        ) VALUES (?,?,?,3,2,1,'processing',?,?,'replicate_async_v1',?,?,'replicate','real-esrgan','quick',
                  '{}',?,?,'succeeded','legacy-prediction',?,?,?,?,?,?,?,?,?,?)`
          )
          .bind(
            migratedJob,
            migratedOwner,
            migratedDebit,
            now,
            now,
            fingerprint,
            migratedOwner + '/legacy.webp',
            migratedAttempt,
            now,
            expires,
            expires,
            new Date(batchStart).toISOString(),
            token,
            tokenHash,
            output.url,
            output.mimeType,
            expires,
            expires,
            now
          ),
      ]);
      const lease = {
        observationToken: null,
        deliveryToken: migratedLease,
        deliveryExpiresAt: leaseExpires,
      };
      assert.equal(await call('importLegacyAsyncJob', migratedJob, lease), 'imported');
      assert.equal(await call('importLegacyAsyncJob', migratedJob, lease), 'replayed');
      await assert.rejects(
        call('importLegacyAsyncJob', migratedJob, { ...lease, deliveryToken: randomUUID() })
      );
      assert.deepEqual(await call('readAsyncJob', other, migratedJob, fingerprint), {
        outcome: 'not_found',
      });
      const migrated = await call('readAsyncJob', migratedOwner, migratedJob, fingerprint);
      assert.equal(migrated.reservation.attempt_id, migratedAttempt);
      assert.equal(migrated.reservation.provider_prediction_id, 'legacy-prediction');
      assert.deepEqual(await call('claimAsyncDelivery', migratedOwner, migratedJob, tokenHash), {
        outcome: 'busy',
        retry_at: leaseExpires,
      });
      const acknowledgements = await Promise.all(
        Array.from({ length: 8 }, () =>
          call(
            'acknowledgeAsyncDelivery',
            migratedOwner,
            migratedJob,
            tokenHash,
            migratedLease,
            output
          )
        )
      );
      assert.equal(acknowledgements.filter(result => result.outcome === 'acknowledged').length, 1);
      assert.equal(
        acknowledgements.filter(result => result.outcome === 'already_acknowledged').length,
        7
      );
      await call('flush');
      assert.deepEqual(await call('readBalancePools', migratedOwner), {
        subscription: 3,
        purchased: 2,
      });
      assert.deepEqual(
        await sink
          .prepare(
            'SELECT status,usage_transaction_id,refund_transaction_id FROM processing_credit_reservations WHERE job_id=?'
          )
          .bind(migratedJob)
          .first(),
        {
          status: 'completed',
          usage_transaction_id: migratedDebit,
          refund_transaction_id: null,
        }
      );
      assert.equal(
        await sink
          .prepare('SELECT count(*) AS total FROM credit_transactions WHERE user_id=?')
          .bind(migratedOwner)
          .first('total'),
        1
      );
    }
    {
      // A job still submitting (no prediction yet) with a pruned quota row is adopted and the
      // deadline path refunds it.
      const owner = randomUUID();
      const job = randomUUID();
      const debit = randomUUID();
      const attempt = randomUUID();
      const token = randomUUID();
      const now = new Date().toISOString();
      const past = new Date(Date.now() - 3_600_000).toISOString();
      const batchStart = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 48 * 3_600_000;
      const fingerprint = 'b'.repeat(64);
      await call('importBalances', owner, 3, 2);
      await sink.batch([
        sink
          .prepare(
            `INSERT INTO credit_transactions(id,user_id,amount,type,reference_id,created_at)
         VALUES(?,?,-3,'usage',?,?)`
          )
          .bind(debit, owner, job, now),
        sink
          .prepare(
            `INSERT INTO processing_credit_reservations (
          job_id,user_id,usage_transaction_id,amount,consumed_subscription,consumed_purchased,
          status,created_at,updated_at,execution_mode,request_fingerprint,input_storage_path,
          resolved_provider,resolved_model,quality_tier,result_context,attempt_id,attempt_started_at,
          provider_phase,provider_prediction_id,next_observation_at,execution_deadline_at,batch_window_start,
          async_delivery_token,delivery_token_hash
        ) VALUES (?,?,?,3,2,1,'processing',?,?,'replicate_async_v1',?,?,'replicate','real-esrgan','quick',
                  '{}',?,?,'submitting',NULL,?,?,?,?,?)`
          )
          .bind(
            job,
            owner,
            debit,
            now,
            now,
            fingerprint,
            owner + '/legacy.webp',
            attempt,
            now,
            past,
            past,
            new Date(batchStart).toISOString(),
            token,
            createHash('sha256').update(token).digest('hex')
          ),
      ]);
      const lease = { observationToken: null, deliveryToken: null, deliveryExpiresAt: null };
      assert.equal(await call('importLegacyAsyncJob', job, lease), 'imported');
      const claim = await call('claimAsyncObservation', owner, job);
      assert.equal(claim.claimed, true);
      await call('applyAsyncObservation', owner, job, attempt, claim.observation_token, {});
      await call('flush');
      assert.deepEqual(await call('readBalancePools', owner), { subscription: 5, purchased: 3 });
      assert.equal(
        (await call('readAsyncJob', owner, job, fingerprint)).reservation.status,
        'refunded'
      );
    }
  } finally {
    await runtime.dispose();
  }
});

test('free signup choices survive projection failures, concurrency and historical imports', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    bindings: { FREE_CREDIT_GRANT_SALT: 'qualification-only' },
    d1Databases: ['APP_DB'],
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
  });
  const owners = [1, 2, 3].map(id => '66666666-6666-4666-8666-66666666666' + id);
  const [historical, fresh, zero] = owners;
  const ip = '192.0.2.1';
  const network = createHash('sha256')
    .update('qualification-only:' + ip)
    .digest('hex');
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
    const db = await runtime.getD1Database('APP_DB');
    await db.prepare('CREATE TABLE profiles (id TEXT PRIMARY KEY)').run();
    for (const file of ['0003_credit_projection', '0018_free_credit_grant_decisions']) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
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
    await db.batch(owners.map(id => db.prepare('INSERT INTO profiles (id) VALUES (?)').bind(id)));
    await db
      .prepare(
        'INSERT INTO free_credit_grants (id, user_id, identity_hash, network_hash, granted_credits, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .bind(crypto.randomUUID(), historical, 'f'.repeat(64), network, 2, new Date().toISOString())
      .run();
    for (const id of owners) await call('importBalances', id, 0, 2);

    assert.deepEqual(await call('claimFreeCreditGrant', historical, ip, 'Fixture UA', 5), {
      grantedCredits: 2,
      existingGrant: true,
      matchedAccountCount: 0,
      newTotalBalance: 2,
    });
    await db
      .prepare(
        `CREATE TRIGGER unavailable_grant_projection BEFORE INSERT ON free_credit_grants
       BEGIN SELECT RAISE(ABORT, 'grant projection unavailable'); END`
      )
      .run();
    const grants = await Promise.all(
      Array.from({ length: 12 }, () => call('claimFreeCreditGrant', fresh, ip, 'Fixture UA', 5))
    );
    assert.deepEqual(
      grants.filter(row => !row.existingGrant),
      [{ grantedCredits: 5, existingGrant: false, matchedAccountCount: 1, newTotalBalance: 7 }]
    );
    assert.ok(grants.every(row => row.grantedCredits === 5 && row.newTotalBalance === 7));
    await assert.rejects(call('flush'), /grant projection unavailable/);
    assert.equal(await db.prepare('SELECT count(*) AS n FROM credit_transactions').first('n'), 0);
    await db.prepare('DROP TRIGGER unavailable_grant_projection').run();
    await call('flush');
    assert.deepEqual(await call('claimFreeCreditGrant', zero, ip, 'Fixture UA', 0), {
      grantedCredits: 0,
      existingGrant: false,
      matchedAccountCount: 2,
      newTotalBalance: 2,
    });
    assert.equal((await call('claimFreeCreditGrant', zero, ip, 'Fixture UA', 5)).grantedCredits, 0);
    await call('flush');
    const { results } = await db
      .prepare('SELECT user_id, amount, type, reference_id FROM credit_transactions')
      .all();
    assert.deepEqual(results, [
      { user_id: fresh, amount: 5, type: 'bonus', reference_id: 'free_grant:' + fresh },
    ]);
    assert.equal(
      await db
        .prepare('SELECT subscription FROM credit_balance_projection WHERE user_id = ?')
        .bind(fresh)
        .first('subscription'),
      5
    );
    assert.equal(
      await db
        .prepare('SELECT granted_credits FROM free_credit_grants WHERE user_id = ?')
        .bind(zero)
        .first('granted_credits'),
      0
    );
  } finally {
    await runtime.dispose();
  }
});

test('provider import preserves a live half-open probe and alert cooldown without replacing native state', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
  });
  async function call(method, ...args) {
    const response = await runtime.dispatchFetch('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ method, args }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }
  try {
    const updatedAt = Date.now() - 1000;
    const provider = 'legacy-image-processing';
    const state = {
      provider,
      status: 'half_open',
      consecutiveFailures: 5,
      openedUntil: updatedAt - 1,
      halfOpenSince: updatedAt,
      lastFailureAt: updatedAt - 2000,
      lastSuccessAt: null,
      lastAlertedAt: updatedAt,
      updatedAt,
    };
    const events = [
      { success: 0, failureKind: 'billing', createdAt: updatedAt },
      { success: 1, failureKind: null, createdAt: updatedAt + 1 },
    ];
    assert.equal(await call('importLegacyProviderState', state, events), 'applied');
    assert.equal(await call('importLegacyProviderState', state, events), 'replayed');
    assert.equal(await call('acquireProviderPermit', provider), false);
    assert.deepEqual(await call('getProviderAvailability', provider), {
      available: false,
      status: 'half_open',
      retryAt: new Date(updatedAt + 180_000).toISOString(),
    });
    const alert = await call('claimProviderHealthAlert', provider, {
      windowMinutes: 10,
      minimumAttempts: 2,
      warningRatio: 0.2,
      criticalRatio: 0.4,
      criticalBaselineMultiplier: 2,
      alertCooldownMinutes: 30,
    });
    assert.equal(alert.should_alert, false);
    assert.equal(alert.attempts, 2);
    assert.equal(alert.billing_failures, 1);
    await call('recordProviderOutcome', provider, true);
    assert.equal(await call('importLegacyProviderState', state, events), 'replayed');
    assert.equal((await call('getProviderAvailability', provider)).status, 'closed');
    await assert.rejects(
      call('importLegacyProviderState', { ...state, status: 'open' }, events),
      /differs from the applied snapshot/
    );
    await call('recordProviderOutcome', 'existing', true);
    await assert.rejects(
      call('importLegacyProviderState', { ...state, provider: 'existing' }, events),
      /already owns the provider/
    );
  } finally {
    await runtime.dispose();
  }
});
