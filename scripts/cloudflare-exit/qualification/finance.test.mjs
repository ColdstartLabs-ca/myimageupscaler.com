import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const { outputFiles } = await build({
  stdin: {
    contents: "export { Finance } from './finance.mjs'; export { default } from './worker.mjs';",
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  external: ['cloudflare:*', 'node:*'],
});

test('financial operations conserve credits and recover the projection after a lost acknowledgement', async () => {
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2026-02-24',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { FINANCE: { className: 'Finance', useSQLite: true } },
    d1Databases: ['QUALIFICATION_DB'],
    bindings: { QUALIFICATION_TOKEN: 'test-token' },
  });
  try {
    const db = await mf.getD1Database('QUALIFICATION_DB');
    const schema = await readFile(new URL('finance.sql', import.meta.url), 'utf8');
    await db.batch(
      schema
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => db.prepare(sql))
    );

    const runId = randomUUID();
    const userId = randomUUID();
    const secondUser = randomUUID();
    const jobId = randomUUID();
    const fingerprint = 'a'.repeat(64);
    const job = { userId, jobId, fingerprint, amount: 7, batchLimit: 1 };
    async function call(path, body, status = 200, token = 'test-token') {
      const response = await mf.dispatchFetch(`http://localhost/finance/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ runId, ...body }),
      });
      assert.equal(response.status, status, await response.clone().text());
      return response.json();
    }

    await call('seed', { userId, subscription: 3, purchased: 2 }, 401, 'wrong');
    assert.equal(
      (await call('seed', { userId, subscription: 3, purchased: 2 })).outcome,
      'imported'
    );
    await call('seed', { userId: secondUser, subscription: 10, purchased: 10 });
    assert.equal((await call('admit', job)).outcome, 'insufficient_credits');

    const grant = { userId, reference: 'pi_test_01', amount: 4, pool: 'purchased' };
    const grants = await Promise.all(Array.from({ length: 8 }, () => call('grant', grant)));
    assert.equal(grants.filter(result => result.outcome === 'granted').length, 1);
    assert.equal((await call('grant', { ...grant, amount: 5 })).outcome, 'conflict');

    assert.equal(
      (await call('admit', { ...job, providerAvailable: false })).outcome,
      'provider_unavailable'
    );
    const admissions = await Promise.all(Array.from({ length: 8 }, () => call('admit', job)));
    assert.equal(admissions.filter(result => result.outcome === 'admitted').length, 1);
    const { attemptId } = admissions[0];
    assert.ok(admissions.every(result => result.jobId === jobId && result.attemptId === attemptId));
    assert.deepEqual(admissions[0].used, { subscription: 3, purchased: 4 });
    assert.equal(
      (await call('admit', { ...job, fingerprint: 'b'.repeat(64) })).outcome,
      'conflict'
    );
    assert.equal((await call('admit', { ...job, userId: secondUser })).outcome, 'not_found');
    assert.equal(
      (await call('admit', { ...job, jobId: randomUUID(), amount: 1 })).outcome,
      'batch_limit'
    );

    const settlement = { userId, jobId, attemptId };
    assert.equal(
      (await call('refund', { ...settlement, attemptId: randomUUID() })).outcome,
      'not_found'
    );
    const refunds = await Promise.all(Array.from({ length: 8 }, () => call('refund', settlement)));
    assert.equal(refunds.filter(result => result.outcome === 'refunded').length, 1);
    assert.equal((await call('complete', settlement)).outcome, 'already_settled');
    const clawbacks = await Promise.all(
      Array.from({ length: 8 }, () =>
        call('clawback', {
          userId,
          reference: grant.reference,
        })
      )
    );
    assert.equal(clawbacks.filter(result => result.outcome === 'clawed_back').length, 1);
    assert.deepEqual(clawbacks[0].used, { subscription: 0, purchased: 4 });
    assert.deepEqual((await call('account', { userId })).account, {
      subscription: 3,
      purchased: 2,
      batchCount: 0,
    });

    await call('flush', { loseAck: true }, 503);
    const afterCommit = await call('audit', { after: 0 });
    assert.deepEqual(afterCommit.projected, afterCommit.authoritative);
    await call('flush', {});
    const audit = await call('audit', { after: 0 });
    assert.deepEqual(audit.authoritative, afterCommit.authoritative);
    assert.deepEqual(audit.projected, audit.authoritative);
    assert.equal(audit.pending, 0);
    const events = audit.authoritative.map(({ payload }) => JSON.parse(payload));
    assert.deepEqual(
      events.map(event => event.operation),
      ['seed', 'seed', 'grant', 'admit', 'refund', 'clawback']
    );
    assert.equal(
      events
        .filter(event => event.userId === userId)
        .reduce((total, event) => total + event.subscriptionDelta + event.purchasedDelta, 0),
      5
    );
    assert.deepEqual((await call('account', { userId })).projected, {
      subscription: 3,
      purchased: 2,
    });

    const competing = await Promise.all(
      Array.from({ length: 8 }, () =>
        call('admit', { ...job, jobId: randomUUID(), amount: 5, batchLimit: 10 })
      )
    );
    assert.equal(competing.filter(result => result.outcome === 'admitted').length, 1);
    assert.equal(competing.filter(result => result.outcome === 'insufficient_credits').length, 7);
    const winner = competing.find(result => result.outcome === 'admitted');
    const terminalJob = { userId, jobId: winner.jobId, attemptId: winner.attemptId };
    const settled = await Promise.all([call('complete', terminalJob), call('refund', terminalJob)]);
    assert.equal(settled.filter(result => result.outcome === 'already_settled').length, 1);
    const refunded = settled.some(result => result.outcome === 'refunded');
    assert.deepEqual(
      (await call('account', { userId })).account,
      refunded
        ? { subscription: 3, purchased: 2, batchCount: 0 }
        : { subscription: 0, purchased: 0, batchCount: 1 }
    );

    // The durable alarm must deliver the last two commits without a manual flush.
    let automatic;
    for (let attempt = 0; attempt < 80; attempt++) {
      automatic = await call('audit', { after: 0 });
      if (automatic.pending === 0) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(automatic.pending, 0);
    assert.deepEqual(automatic.projected, automatic.authoritative);
  } finally {
    await mf.dispose();
  }
});
