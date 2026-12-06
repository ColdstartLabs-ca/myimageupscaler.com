import assert from 'node:assert/strict';

function exactlyOne(attempts, completed, replay) {
  assert.deepEqual(attempts.map(result => result.outcome).sort(), [completed, replay].sort());
  return attempts.find(result => result.outcome === completed);
}

export async function exerciseFinanceCycle(call, { userId, reference, jobId }) {
  const grant = { userId, reference, amount: 8, pool: 'purchased' };
  const admit = { userId, jobId, fingerprint: 'a'.repeat(64), amount: 7, batchLimit: 1_000_000 };
  const [grantAttempts, admits] = await Promise.all([
    Promise.all([call('grant', grant), call('grant', grant)]),
    Promise.all([call('admit', admit), call('admit', admit)]),
  ]);
  assert.equal(exactlyOne(grantAttempts, 'granted', 'replay').reference, reference);
  const { attemptId, used } = exactlyOne(admits, 'admitted', 'replay');
  assert(used.subscription + used.purchased === 7);
  for (const admission of admits) {
    assert.equal(admission.jobId, jobId);
    assert.equal(admission.attemptId, attemptId);
    assert.deepEqual(admission.used, used);
  }
  const refund = { userId, jobId, attemptId };
  const clawback = { userId, reference };
  const [refunds, clawbacks] = await Promise.all([
    Promise.all([call('refund', refund), call('refund', refund)]),
    Promise.all([call('clawback', clawback), call('clawback', clawback)]),
  ]);
  const refunded = exactlyOne(refunds, 'refunded', 'already_settled');
  assert.equal(refunded.attemptId, attemptId);
  assert.equal(refunded.jobId, jobId);
  const clawed = exactlyOne(clawbacks, 'clawed_back', 'replay');
  assert.equal(clawed.reference, reference);
  assert.deepEqual(clawed.used, { subscription: 0, purchased: 8 });
  const expected = new Map();
  expected.set(`grant:${reference}`, { userId, subscriptionDelta: 0, purchasedDelta: 8 });
  expected.set(`admit:${jobId}`, {
    userId,
    attemptId,
    subscriptionDelta: -used.subscription,
    purchasedDelta: -used.purchased,
  });
  expected.set(`refund:${jobId}`, {
    userId,
    attemptId,
    subscriptionDelta: used.subscription,
    purchasedDelta: used.purchased,
  });
  expected.set(`clawback:${reference}`, { userId, subscriptionDelta: 0, purchasedDelta: -8 });
  return expected;
}
