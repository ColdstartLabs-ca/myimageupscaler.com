import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { startPostgresControl } from './postgres-control';

const archive = process.argv[2];
assert(archive, 'Pass the verified compressed PostgreSQL archive path');

test('staging preserves identifiers, serializes credit mutations and replays duplicates', async () => {
  const control = await startPostgresControl(archive);
  try {
    const userId = randomUUID();
    const otherUserId = randomUUID();
    const jobId = randomUUID();
    const reference = 'pi_test_staging_fixture';
    const balance = { subscription: 3, purchased: 24 };
    const job = { userId, jobId, fingerprint: 'a'.repeat(64), amount: 7, batchLimit: 1 };
    const purchase = { userId, reference, amount: 8, pool: 'purchased' };
    const repeat = (
      operation: string,
      body:
        | typeof purchase
        | typeof job
        | {
            userId: string;
            jobId: string;
            attemptId: string;
          }
    ) => Promise.all(Array.from({ length: 8 }, () => control.invoke(operation, body)));
    await control.invoke('seed', { userId, ...balance });
    await control.invoke('seed', { userId: otherUserId, ...balance });

    const grants = await repeat('grant', purchase);
    assert.equal(grants.filter(result => result.outcome === 'granted').length, 1);
    assert.equal(grants.filter(result => result.outcome === 'replay').length, 7);
    assert.equal((await control.invoke('grant', { ...purchase, amount: 9 })).outcome, 'conflict');
    assert.equal(
      (await control.invoke('grant', { ...purchase, userId: otherUserId })).outcome,
      'not_found'
    );
    const admissions = await repeat('admit', job);
    const accepted = admissions.find(result => result.outcome === 'admitted');
    assert(accepted && 'attemptId' in accepted && accepted.attemptId);
    assert(
      admissions.every(result => 'attemptId' in result && result.attemptId === accepted.attemptId)
    );
    assert.equal(admissions.filter(result => result.outcome === 'replay').length, 7);
    assert.deepEqual(accepted.used, { subscription: 3, purchased: 4 });
    assert.equal(
      (await control.invoke('admit', { ...job, jobId: randomUUID() })).outcome,
      'batch_limit'
    );
    assert.equal(
      (await control.invoke('admit', { ...job, userId: otherUserId })).outcome,
      'not_found'
    );
    const refunds = await repeat('refund', { userId, jobId, attemptId: accepted.attemptId });
    assert.equal(refunds.filter(result => result.outcome === 'refunded').length, 1);
    assert.equal(refunds.filter(result => result.outcome === 'already_settled').length, 7);

    const clawbacks = await repeat('clawback', purchase);
    const winner = clawbacks.find(result => result.outcome === 'clawed_back');
    assert.deepEqual(winner && 'used' in winner && winner.used, { subscription: 0, purchased: 8 });
    assert.equal(clawbacks.filter(result => result.outcome === 'replay').length, 7);
    assert.deepEqual(await control.invoke('audit', { userIds: [userId, otherUserId] }), {
      accounts: 2,
      ledger: { grant: 1, admit: 1, refund: 1, clawback: 1 },
      claims: { grant: 1, clawback: 1 },
      reservations: { total: 1, refunded: 1, attempts: 1 },
    });
    assert.deepEqual(await control.invoke('account', { userId }), {
      account: { ...balance, batchCount: 0 },
      projected: null,
    });
  } finally {
    await control.close();
  }
});
