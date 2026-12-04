import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readAccountSnapshotPage } from '../account-snapshot.mjs';
import * as postgres from './postgres-control.ts';

const [archive, operatorTokenFile] = process.argv.slice(2);
const operator = (await readFile(operatorTokenFile, 'utf8')).trim();
const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const run = promisify(execFile);
const wrangler = fileURLToPath(new URL('../../../node_modules/.bin/wrangler', import.meta.url));
const config = fileURLToPath(new URL('../preview/wrangler.json', import.meta.url));

const send = (endpoint, body, authorized = true) =>
  fetch(origin + '/__preview/' + endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorized && { authorization: 'Bearer ' + operator }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
const authority = async (method, ...args) => {
  const response = await send('credit-authority', { method, args });
  const body = await response.json();
  assert.equal(response.status, 200, body?.error ?? method);
  return body;
};
const readTarget = async sql => {
  const { stdout } = await run(wrangler, [
    'd1',
    'execute',
    'APP_DB',
    '--remote',
    '--config',
    config,
    '--command',
    sql,
    '--json',
  ]);
  const [result] = JSON.parse(stdout);
  assert.equal(result.success, true);
  return result.results;
};

const { startPostgresControl } = postgres.default ?? postgres;
const legacy = await startPostgresControl(archive);
const { database } = legacy;
const userId = randomUUID();
const jobId = randomUUID();
const fingerprint = 'd'.repeat(64);
const prediction = 'pred_during_migration';
const outputUrl = 'https://miu-supabase-exit-preview.replicate.delivery/synthetic.webp';
try {
  await legacy.invoke('seed', { userId, subscription: 5, purchased: 2 });
  const admitted = await legacy.invoke('admit', {
    userId,
    jobId,
    fingerprint,
    amount: 6,
    batchLimit: 3,
  });
  assert.equal(admitted.outcome, 'admitted');
  assert.deepEqual(admitted.used, { subscription: 5, purchased: 1 });
  const query = async (statement, values) =>
    (await database.query(statement, values)).rows[0].result;
  assert.equal(
    await query('SELECT public.record_async_upscale_prediction($1,$2,$3,$4) AS result', [
      userId,
      jobId,
      admitted.attemptId,
      prediction,
    ]),
    true
  );
  const observed = await query('SELECT public.claim_async_upscale_observation($1,$2) AS result', [
    userId,
    jobId,
  ]);
  assert.equal(observed.claimed, true);
  const staged = await query(
    "SELECT public.apply_async_upscale_observation($1,$2,$3,$4,'succeeded',$5,'image/webp',now(),now()+interval '40 minutes') AS result",
    [userId, jobId, admitted.attemptId, observed.observation_token, outputUrl]
  );
  assert.equal(staged.reservation.provider_phase, 'succeeded');
  const [row] = await readAccountSnapshotPage(database, 'processing_credit_reservations');
  const claim = await query('SELECT public.claim_async_upscale_delivery($1,$2,$3) AS result', [
    userId,
    jobId,
    row.delivery_token_hash,
  ]);
  assert.equal(claim.outcome, 'available');

  for (const table of ['credit_transactions', 'processing_credit_reservations']) {
    const rows = await readAccountSnapshotPage(database, table);
    assert.equal(rows.length, 1, table);
    const snapshot = await send('account-snapshot', { table, rows });
    assert.equal(snapshot.status, 204, await snapshot.text());
  }
  const {
    rows: [quota],
  } = await database.query('SELECT window_start,count FROM public.batch_usage WHERE user_id=$1', [
    userId,
  ]);
  await authority('importBalances', userId, 0, 1);
  const lease = {
    observationToken: null,
    deliveryToken: claim.lease_token,
    deliveryExpiresAt: new Date(claim.lease_expires_at).toISOString(),
  };
  assert.equal(
    (
      await send(
        'credit-authority',
        { method: 'importLegacyAsyncJob', args: [jobId, lease] },
        false
      )
    ).status,
    401
  );
  const rejected = await send('credit-authority', {
    method: 'importLegacyAsyncJob',
    args: [jobId, lease],
  });
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /quota is missing/);
  await authority('importBatchUsage', userId, quota.window_start.getTime(), quota.count);
  assert.equal(await authority('importLegacyAsyncJob', jobId, lease), 'imported');
  assert.equal(await authority('importLegacyAsyncJob', jobId, lease), 'replayed');
  assert.deepEqual(await authority('readAsyncJob', randomUUID(), jobId, fingerprint), {
    outcome: 'not_found',
  });
  const busy = await authority('claimAsyncDelivery', userId, jobId, row.delivery_token_hash);
  assert.equal(busy.outcome, 'busy');
  assert.equal(Date.parse(busy.retry_at), Date.parse(claim.lease_expires_at));

  const output = {
    url: claim.output_url,
    mimeType: claim.output_mime_type,
    expiresAt: claim.output_expires_at,
  };
  const sourceAck = await query(
    'SELECT public.acknowledge_async_upscale_delivery($1,$2,$3,$4,$5,$6,$7) AS result',
    [
      userId,
      jobId,
      row.delivery_token_hash,
      claim.lease_token,
      output.url,
      output.mimeType,
      output.expiresAt,
    ]
  );
  assert.equal(sourceAck.outcome, 'acknowledged');
  const attempts = await Promise.all(
    Array.from({ length: 8 }, () =>
      authority(
        'acknowledgeAsyncDelivery',
        userId,
        jobId,
        row.delivery_token_hash,
        claim.lease_token,
        output
      )
    )
  );
  assert.equal(attempts.filter(result => result.outcome === 'acknowledged').length, 1);
  assert.equal(attempts.filter(result => result.outcome === 'already_acknowledged').length, 7);
  await authority('flush');
  const [replica] = await readTarget(
    "SELECT status,usage_transaction_id,refund_transaction_id,provider_prediction_id FROM processing_credit_reservations WHERE job_id='" +
      jobId +
      "'"
  );
  assert.deepEqual(replica, {
    status: 'completed',
    usage_transaction_id: row.usage_transaction_id,
    refund_transaction_id: null,
    provider_prediction_id: prediction,
  });
  assert.deepEqual(
    await readTarget("SELECT type,amount FROM credit_transactions WHERE user_id='" + userId + "'"),
    [{ type: 'usage', amount: -6 }]
  );
  assert.deepEqual((await authority('readAsyncJob', userId, jobId)).balance, {
    subscription: 0,
    purchased: 1,
    total: 1,
  });
  console.log(
    JSON.stringify({
      userId,
      jobId,
      prediction,
      legacyAcks: 1,
      destinationAcks: 1,
      replays: 7,
      debit: -6,
      refunds: 0,
    })
  );
} finally {
  await legacy.close();
}
