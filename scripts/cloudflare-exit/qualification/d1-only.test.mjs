import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { createD1Finance, installD1Finance } from './d1-only.mjs';

test('D1-only transactions serialize competing jobs, payment retries and terminal updates', async t => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null, { status: 404 }); } };',
    d1Databases: ['QUALIFICATION_DB'],
  });
  try {
    const db = await mf.getD1Database('QUALIFICATION_DB');
    await installD1Finance(db);
    const runId = randomUUID();
    const userId = randomUUID();
    const secondUser = randomUUID();
    const jobId = randomUUID();
    const call = createD1Finance(db, runId);
    const job = { userId, jobId, fingerprint: 'a'.repeat(64), amount: 7, batchLimit: 1 };
    const grant = { userId, reference: 'pi_test_01', amount: 4, pool: 'purchased' };
    const race = (operation, input) =>
      Promise.all(Array.from({ length: 8 }, () => call(operation, input)));
    const exactlyOne = (results, outcome) => {
      const matching = results.filter(result => result.outcome === outcome);
      assert.equal(matching.length, 1);
      return matching[0];
    };

    assert.equal(
      (await call('seed', { userId, subscription: 3, purchased: 2 })).outcome,
      'imported'
    );
    await call('seed', { userId: secondUser, subscription: 10, purchased: 10 });
    assert.equal((await call('admit', job)).outcome, 'insufficient_credits');

    exactlyOne(await race('grant', grant), 'granted');
    assert.equal((await call('grant', { ...grant, amount: 5 })).outcome, 'conflict');
    assert.equal((await call('grant', { ...grant, userId: secondUser })).outcome, 'not_found');
    assert.equal(
      (await call('admit', { ...job, providerAvailable: false })).outcome,
      'provider_unavailable'
    );

    await db
      .prepare(
        "CREATE TRIGGER d1_only_injected_abort AFTER INSERT ON d1_only_batch BEGIN SELECT RAISE(ABORT, 'fixture abort'); END"
      )
      .run();
    await assert.rejects(call('admit', job), /fixture abort/);
    await db.prepare('DROP TRIGGER d1_only_injected_abort').run();
    assert.deepEqual(await call('account', { userId }), {
      subscription: 3,
      purchased: 6,
      batchCount: 0,
    });

    // Discard the first successful response and make a fresh adapter read the committed result.
    const attempted = await race('admit', job);
    const admitted = exactlyOne(attempted, 'admitted');
    assert.deepEqual(admitted.used, { subscription: 3, purchased: 4 });
    const afterLostResponse = await createD1Finance(db, runId)('admit', job);
    assert.equal(afterLostResponse.outcome, 'replay');
    assert.equal(afterLostResponse.attemptId, admitted.attemptId);
    assert.ok(
      attempted.every(result => result.jobId === jobId && result.attemptId === admitted.attemptId)
    );
    assert.equal(
      (await call('admit', { ...job, fingerprint: 'b'.repeat(64) })).outcome,
      'conflict'
    );
    assert.equal((await call('admit', { ...job, userId: secondUser })).outcome, 'not_found');
    assert.equal(
      (await call('admit', { ...job, jobId: randomUUID(), amount: 1 })).outcome,
      'batch_limit'
    );

    const refund = { userId, jobId, attemptId: admitted.attemptId };
    assert.equal(
      (await call('refund', { ...refund, attemptId: randomUUID() })).outcome,
      'not_found'
    );
    exactlyOne(await race('refund', refund), 'refunded');
    assert.equal((await call('complete', refund)).outcome, 'already_settled');
    const clawed = exactlyOne(
      await race('clawback', { userId, reference: grant.reference }),
      'clawed_back'
    );
    assert.deepEqual(clawed.used, { subscription: 0, purchased: 4 });
    assert.deepEqual(await call('account', { userId }), {
      subscription: 3,
      purchased: 2,
      batchCount: 0,
    });

    const contenders = await Promise.all(
      Array.from({ length: 8 }, () =>
        call('admit', { ...job, jobId: randomUUID(), amount: 5, batchLimit: 10 })
      )
    );
    const winner = exactlyOne(contenders, 'admitted');
    assert.equal(contenders.filter(result => result.outcome === 'insufficient_credits').length, 7);
    const settlement = { userId, jobId: winner.jobId, attemptId: winner.attemptId };
    const settled = await Promise.all([call('complete', settlement), call('refund', settlement)]);
    exactlyOne(settled, 'already_settled');
    const refunded = settled.some(result => result.outcome === 'refunded');
    assert.deepEqual(
      await call('account', { userId }),
      refunded
        ? { subscription: 3, purchased: 2, batchCount: 0 }
        : { subscription: 0, purchased: 0, batchCount: 1 }
    );

    const { results: ledger, meta } = await db
      .prepare(
        'SELECT operation, status, ref, user_id, subscription, purchased FROM d1_only_ledger WHERE run_id = ? ORDER BY seq'
      )
      .bind(runId)
      .all();
    assert.deepEqual(
      ledger.map(row => row.status ?? row.operation),
      [
        'seed',
        'seed',
        'grant',
        'admit',
        'refunded',
        'clawback',
        'admit',
        refunded ? 'refunded' : 'completed',
      ]
    );
    const totals = ledger
      .filter(row => row.user_id === userId)
      .reduce((sum, row) => [sum[0] + row.subscription, sum[1] + row.purchased], [0, 0]);
    assert.deepEqual(totals, refunded ? [3, 2] : [0, 0]);
    t.diagnostic(`small fixture D1 allocated bytes: ${meta.size_after}`);
  } finally {
    await mf.dispose();
  }
});

test('compare both options on the same local replay-heavy workload', async t => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `
        import worker from './worker.mjs';
        import { createD1Finance } from './d1-only.mjs';
        export { Finance } from './finance.mjs';
        export default {
          async fetch(request, env) {
            const path = new URL(request.url).pathname;
            if (!path.startsWith('/option-b/')) return worker.fetch(request, env);
            const body = await request.json();
            let d1Usage;
            const call = createD1Finance(env.COMPARATOR_DB, body.runId, usage => { d1Usage = usage; });
            return Response.json({ ...(await call(path.split('/').at(-1), body)), d1Usage });
          },
        };
      `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'esm',
    external: ['cloudflare:*', 'node:*'],
  });
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2026-02-24',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { FINANCE: { className: 'Finance', useSQLite: true } },
    d1Databases: ['QUALIFICATION_DB', 'COMPARATOR_DB'],
    bindings: { QUALIFICATION_TOKEN: 'test-token' },
  });
  try {
    const doProjection = await mf.getD1Database('QUALIFICATION_DB');
    const d1Only = await mf.getD1Database('COMPARATOR_DB');
    const schema = await readFile(new URL('finance.sql', import.meta.url), 'utf8');
    await doProjection.batch(
      schema
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => doProjection.prepare(sql))
    );
    await installD1Finance(d1Only);
    const users = Array.from({ length: 8 }, () => randomUUID());
    const cycles = Array.from({ length: 32 }, (_, index) => ({
      userId: users[index % users.length],
      jobId: randomUUID(),
      reference: `pi_test_${index}`,
    }));

    for (const path of ['finance', 'option-b']) {
      const runId = randomUUID();
      const timings = {};
      const callsUsage = { reads: 0, writes: 0 };
      async function call(operation, body, timed = false) {
        const start = performance.now();
        const response = await mf.dispatchFetch(`http://localhost/${path}/${operation}`, {
          method: 'POST',
          headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
          body: JSON.stringify({ runId, ...body }),
        });
        assert.equal(response.status, 200, await response.clone().text());
        const result = await response.json();
        if (timed) {
          (timings[operation] ??= []).push(performance.now() - start);
          const usage = result.d1Usage ?? result.doUsage;
          callsUsage.reads += usage.rowsRead;
          callsUsage.writes += usage.rowsWritten;
        }
        return result;
      }
      async function drain() {
        while ((await call('flush', {})).delivered) {}
        return call('audit', { after: 0 });
      }
      for (const userId of users) await call('seed', { userId, subscription: 3, purchased: 24 });
      const projected = path === 'finance';
      const start = projected
        ? await drain()
        : (await d1Only.prepare('SELECT 1').all()).meta.size_after;
      const metricsStart = performance.now();
      for (let offset = 0; offset < cycles.length; offset += users.length) {
        await Promise.all(
          cycles.slice(offset, offset + users.length).map(async ({ userId, jobId, reference }) => {
            const grant = { userId, reference, amount: 8, pool: 'purchased' };
            const job = { userId, jobId, fingerprint: 'a'.repeat(64), amount: 7, batchLimit: 10 };
            const pair = (action, input) =>
              Promise.all([call(action, input, true), call(action, input, true)]);
            const [grants, admits] = await Promise.all([pair('grant', grant), pair('admit', job)]);
            assert.deepEqual(grants.map(result => result.outcome).sort(), ['granted', 'replay']);
            assert.deepEqual(admits.map(result => result.outcome).sort(), ['admitted', 'replay']);
            assert(
              admits.every(
                result => result.jobId === jobId && result.attemptId === admits[0].attemptId
              )
            );
            const [refunds, clawbacks] = await Promise.all([
              pair('refund', { userId, jobId, attemptId: admits[0].attemptId }),
              pair('clawback', { userId, reference }),
            ]);
            assert.deepEqual(refunds.map(result => result.outcome).sort(), [
              'already_settled',
              'refunded',
            ]);
            assert.deepEqual(clawbacks.map(result => result.outcome).sort(), [
              'clawed_back',
              'replay',
            ]);
          })
        );
      }
      const elapsedMs = performance.now() - metricsStart;
      const final = projected
        ? await drain()
        : await d1Only
            .prepare(
              'SELECT count(*) AS count, sum(subscription) AS subscription, sum(purchased) AS purchased FROM d1_only_ledger'
            )
            .all();
      if (projected) {
        assert.equal(final.pending, 0);
        const last = await call('audit', { after: final.authoritative.at(-1).seq });
        assert.deepEqual(
          [...final.projected, ...last.projected],
          [...final.authoritative, ...last.authoritative]
        );
        assert.equal(final.authoritative.length + last.authoritative.length, 136);
      } else {
        assert.deepEqual(final.results[0], { count: 136, subscription: 24, purchased: 192 });
      }
      for (const userId of users) {
        const account = await call('account', { userId });
        assert.deepEqual(projected ? account.account : account, {
          subscription: 3,
          purchased: 24,
          batchCount: 0,
        });
      }

      function p95(values) {
        values.sort((a, b) => a - b);
        return Number(values[Math.ceil(values.length * 0.95) - 1].toFixed(2));
      }
      t.diagnostic(
        JSON.stringify({
          option: projected ? 'A (DO + D1)' : 'B (D1 only)',
          workload: '256 calls, 32 cycles, 8 users',
          elapsedMs: Number(elapsedMs.toFixed(2)),
          localP95Ms: Object.fromEntries(
            Object.entries(timings).map(([operation, values]) => [operation, p95(values)])
          ),
          authoritativeRows: callsUsage,
          d1ProjectionRows: projected
            ? {
                reads: final.d1Usage.rows_read - start.d1Usage.rows_read,
                writes: final.d1Usage.rows_written - start.d1Usage.rows_written,
              }
            : null,
          doBytes: projected ? final.doBytes : null,
          d1Bytes: projected ? final.d1Usage.size_bytes : final.meta.size_after,
          d1GrowthBytes: projected
            ? final.d1Usage.size_bytes - start.d1Usage.size_bytes
            : final.meta.size_after - start,
        })
      );
    }
  } finally {
    await mf.dispose();
  }
});
