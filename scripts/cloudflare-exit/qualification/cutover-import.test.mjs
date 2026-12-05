import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const { outputFiles } = await build({
  stdin: {
    contents: `export { CreditAuthority } from '../../../server/cloudflare/credit-authority.mjs';
      import { handleCutoverImport } from '../../../server/cloudflare/cutover-import.mjs';
      export default { fetch: (request, env) => handleCutoverImport(request, env) };`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  external: ['cloudflare:*', 'node:*'],
});

const token = 'operator-secret-for-tests';
const url = 'http://localhost/__operator/import';

async function migrate(db, file) {
  const sql = await readFile(
    new URL('../../../d1/migrations/' + file + '.sql', import.meta.url),
    'utf8'
  );
  const statements = /^(0014|0017|0032)/.test(file) ? sql.trim().split('\n\n') : sql.split(';');
  await db.batch(
    statements
      .map(value => value.trim())
      .filter(Boolean)
      .map(value => db.prepare(value))
  );
}

const asyncJobMigrations = [
  '0004_processing_credit_reservations',
  '0005_account_reads',
  '0006_async_reservation_context',
  '0007_async_prediction_id',
  '0008_async_observation_state',
  '0009_async_delivery_completion',
  '0010_async_recovery_discovery',
  '0011_async_observation_lease',
  '0035_async_hard_worker_observation',
];

async function runtime({ configured = true, asyncJobs = false } = {}) {
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    compatibilityFlags: ['nodejs_compat'],
    bindings: configured
      ? { CUTOVER_OPERATOR_TOKEN: token, CUTOVER_IMPORT_AUTHORITY_NAME: 'production-test' }
      : {},
    d1Databases: ['APP_DB'],
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
  });
  const db = await mf.getD1Database('APP_DB');
  for (const file of [
    '0001_webhook_events',
    '0002_migration_checkpoints',
    '0003_credit_projection',
    ...(asyncJobs ? asyncJobMigrations : []),
    '0012_native_auth',
    '0032_gallery_auth_activity',
    '0016_account_replication_checkpoint',
    '0017_legacy_identity_blocks',
    '0050_credit_replication_checkpoint',
    '0051_legacy_balance_checkpoint',
    '0057_legacy_refresh_tokens',
  ])
    await migrate(db, file);
  // The other sources only need their checkpoint rows for an empty batch.
  await db.batch(
    ['auth.sessions.revocations', 'auth.users.blocks'].map(source =>
      db
        .prepare("INSERT OR IGNORE INTO migration_checkpoints (source, position) VALUES (?, '0/0')")
        .bind(source)
    )
  );
  const send = (method, body, headers = { authorization: 'Bearer ' + token }, query = '') =>
    mf.dispatchFetch(url + query, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { mf, db, send };
}

const receipt = {
  id: randomUUID(),
  event_id: 'evt_import',
  event_type: 'invoice.paid',
  processed_at: '2026-12-04T04:00:00.000Z',
  status: 'processing',
  created_at: '2026-12-04T04:00:00.000Z',
  updated_at: '2026-12-04T04:02:00.000Z',
  payload: { id: 'evt_import' },
  error_message: null,
  completed_at: null,
  retry_count: null,
  last_retry_at: null,
  recoverable: true,
};

test('the import endpoint is hidden without a secret and rejects wrong or missing tokens', async () => {
  const hidden = await runtime({ configured: false });
  const open = await runtime();
  try {
    assert.equal(
      (await hidden.send('GET', undefined, {}, '?source=public.account_state')).status,
      404
    );
    assert.equal((await hidden.send('POST', {}, { authorization: 'Bearer ' + token })).status, 404);
    assert.equal((await open.send('POST', {}, {})).status, 401);
    assert.equal((await open.send('POST', {}, { authorization: 'Bearer wrong' })).status, 401);
    assert.equal(
      (await open.send('GET', undefined, {}, '?source=public.account_state')).status,
      401
    );
  } finally {
    await hidden.mf.dispose();
    await open.mf.dispose();
  }
});

test('bad bodies are 400 and a missing or unknown source is rejected', async () => {
  const { mf, send } = await runtime();
  try {
    assert.equal((await send('POST', { source: 'nope', batch: {} })).status, 400);
    assert.equal((await send('POST', { source: 'public.account_state' })).status, 400);
    assert.equal(
      (
        await send('POST', {
          source: 'public.account_state',
          batch: { position: '0/1', changes: [] },
        })
      ).status,
      400
    );
    assert.equal((await send('GET', undefined, undefined, '?source=nope')).status, 400);
    assert.equal((await send('PUT', {})).status, 404);
  } finally {
    await mf.dispose();
  }
});

test('every checkpointed source applies, replays and reports its position', async () => {
  const { mf, send } = await runtime();
  try {
    const sources = {
      'public.account_state': [],
      'public.credit_state': [],
      'public.credit_balances': [],
      'public.webhook_events': [{ kind: 'upsert', row: receipt }],
      'auth.sessions.revocations': [],
      'auth.refresh_tokens': [],
      'auth.users.blocks': [],
    };
    for (const [source, changes] of Object.entries(sources)) {
      const batch = { previousPosition: '0/0', position: '0/10', changes, chunk: 0, chunks: 1 };
      const read = async () =>
        (await send('GET', undefined, undefined, '?source=' + source)).json();
      assert.deepEqual(await read(), { position: '0/0' }, source);
      const first = await send('POST', { source, batch });
      assert.equal(first.status, 200, source + ' ' + JSON.stringify(await first.clone().json()));
      assert.deepEqual(await first.json(), { result: 'applied' }, source);
      assert.deepEqual(
        await (await send('POST', { source, batch })).json(),
        { result: 'replayed' },
        source
      );
      assert.deepEqual(await read(), { position: '0/10' }, source);
      // A wrong previousPosition is a conflict and changes nothing.
      const stale = await send('POST', {
        source,
        batch: { ...batch, previousPosition: '0/5', position: '0/20' },
      });
      assert.equal(stale.status, 409, source);
      assert.match((await stale.json()).error, /mismatch/i, source);
      assert.deepEqual(await read(), { position: '0/10' }, source);
    }
  } finally {
    await mf.dispose();
  }
});

test('auth.snapshot imports users once and replays safely', async () => {
  const { mf, db, send } = await runtime();
  try {
    const now = '2026-12-04T02:45:32.000Z';
    const id = randomUUID();
    const rows = [
      {
        id,
        email: 'Imported@Example.test',
        email_confirmed_at: now,
        encrypted_password: null,
        banned_until: null,
        deleted_at: null,
        created_at: now,
        updated_at: now,
        name: 'Imported',
        identities: [
          {
            id: randomUUID(),
            provider: 'google',
            provider_id: '1',
            created_at: now,
            updated_at: now,
          },
        ],
      },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await send('POST', { source: 'auth.snapshot', batch: { rows } });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { result: 'applied' });
    }
    assert.equal(
      await db.prepare('SELECT email FROM "user"').first('email'),
      'imported@example.test'
    );
    assert.equal(
      (await send('POST', { source: 'auth.snapshot', batch: { rows: [{ id: 'bad' }] } })).status,
      409
    );
    assert.equal((await send('POST', { source: 'auth.snapshot', batch: {} })).status, 400);
    assert.deepEqual(
      await (await send('GET', undefined, undefined, '?source=auth.snapshot')).json(),
      {
        position: null,
      }
    );
  } finally {
    await mf.dispose();
  }
});

test('auth.snapshot refresh overwrites a user that changed after the first snapshot', async () => {
  const { mf, db, send } = await runtime();
  try {
    const now = '2026-12-04T02:45:32.000Z';
    const later = '2026-12-04T09:00:00.000Z';
    const hashOne = '$2a$10$' + 'a'.repeat(53);
    const hashTwo = '$2a$10$' + 'b'.repeat(53);
    const id = randomUUID();
    const user = (email, password, updated_at) => ({
      id,
      email,
      email_confirmed_at: now,
      encrypted_password: password,
      banned_until: null,
      deleted_at: null,
      created_at: now,
      updated_at,
      name: 'Changed',
      identities: [],
    });
    const post = (rows, refresh) =>
      send('POST', { source: 'auth.snapshot', batch: { rows, ...(refresh && { refresh }) } });
    const first = await post([user('a@example.test', hashOne, now)]);
    assert.equal(first.status, 200, await first.text());
    const changed = [user('b@example.test', hashTwo, later)];
    assert.equal((await post(changed)).status, 409, 'a plain rerun rejects the changed user');
    assert.equal((await post(changed, true)).status, 200);
    assert.equal((await post(changed, true)).status, 200, 'refresh replays');
    assert.equal(await db.prepare('SELECT email FROM "user"').first('email'), 'b@example.test');
    assert.equal(
      await db
        .prepare("SELECT password FROM account WHERE providerId = 'credential'")
        .first('password'),
      hashTwo
    );
  } finally {
    await mf.dispose();
  }
});

test('auth.snapshot refresh drops a stale user that holds the email or identity of a re-created one', async () => {
  const { mf, db, send } = await runtime();
  try {
    const now = '2026-12-04T02:45:32.000Z';
    const user = (id, identities = []) => ({
      id,
      email: 'same@example.test',
      email_confirmed_at: now,
      encrypted_password: null,
      banned_until: null,
      deleted_at: null,
      created_at: now,
      updated_at: now,
      name: 'Same',
      identities,
    });
    const google = id => ({
      id,
      provider: 'google',
      provider_id: 'google-subject-1',
      created_at: now,
      updated_at: now,
    });
    const [oldId, newId] = [randomUUID(), randomUUID()];
    const post = (rows, refresh) =>
      send('POST', { source: 'auth.snapshot', batch: { rows, ...(refresh && { refresh }) } });
    assert.equal((await post([user(oldId, [google(randomUUID())])])).status, 200);
    // The old user was deleted and the person signed up again: new id, same email, same Google subject.
    const again = [user(newId, [google(randomUUID())])];
    assert.equal((await post(again)).status, 409, 'a plain rerun collides');
    assert.equal((await post(again, true)).status, 200);
    assert.deepEqual((await db.prepare('SELECT id FROM "user"').all()).results, [{ id: newId }]);
    assert.equal(await db.prepare('SELECT count(*) AS n FROM account').first('n'), 1);
  } finally {
    await mf.dispose();
  }
});

test('a hard delete in auth.users.blocks removes the native user and frees its email', async () => {
  const { mf, db, send } = await runtime();
  try {
    const now = '2026-12-04T02:45:32.000Z';
    const id = randomUUID();
    await send('POST', {
      source: 'auth.snapshot',
      batch: {
        rows: [
          {
            id,
            email: 'gone@example.test',
            email_confirmed_at: now,
            encrypted_password: null,
            banned_until: null,
            deleted_at: null,
            created_at: now,
            updated_at: now,
            name: 'Gone',
            identities: [],
          },
        ],
      },
    });
    const response = await send('POST', {
      source: 'auth.users.blocks',
      batch: {
        previousPosition: '0/0',
        position: '0/10',
        changes: [{ userId: id, bannedUntil: null, deleted: true }],
        chunk: 0,
        chunks: 1,
      },
    });
    assert.equal(response.status, 200, await response.text());
    assert.equal(await db.prepare('SELECT count(*) AS n FROM "user"').first('n'), 0);
    assert.equal(
      await db.prepare('SELECT deleted FROM legacy_identity_blocks').first('deleted'),
      1
    );
  } finally {
    await mf.dispose();
  }
});

test('the import endpoint caps every batch and resolves sources by own property only', async () => {
  const { mf, send } = await runtime();
  try {
    const changes = size => Array.from({ length: size }, () => ({}));
    const checkpointed = [
      'public.account_state',
      'public.credit_state',
      'public.webhook_events',
      'auth.sessions.revocations',
      'auth.refresh_tokens',
      'auth.users.blocks',
    ];
    for (const source of checkpointed)
      assert.equal(
        (
          await send('POST', {
            source,
            batch: { previousPosition: '0/0', position: '0/1', changes: changes(65) },
          })
        ).status,
        400,
        source
      );
    for (const [source, size] of [
      ['auth.snapshot', 65],
      ['async.jobs', 65],
      ['auth.refresh_tokens.snapshot', 257],
    ])
      assert.equal(
        (await send('POST', { source, batch: { rows: changes(size) } })).status,
        400,
        source
      );
    for (const source of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      assert.equal((await send('POST', { source, batch: { rows: [] } })).status, 400, source);
      assert.equal((await send('GET', undefined, undefined, '?source=' + source)).status, 400);
    }
  } finally {
    await mf.dispose();
  }
});

test('auth.refresh_tokens.snapshot imports hashed tokens once and reports the live count', async () => {
  const { mf, send } = await runtime();
  try {
    const rows = [
      { id: 1, token_hash: 'a'.repeat(64), user_id: randomUUID(), session_id: randomUUID() },
      { id: 2, token_hash: 'b'.repeat(64), user_id: randomUUID(), session_id: randomUUID() },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await send('POST', {
        source: 'auth.refresh_tokens.snapshot',
        batch: { rows },
      });
      assert.deepEqual(await response.json(), { result: 'applied' });
    }
    assert.deepEqual(
      await (
        await send('GET', undefined, undefined, '?source=auth.refresh_tokens.snapshot')
      ).json(),
      { position: null, liveTokens: 2 }
    );
  } finally {
    await mf.dispose();
  }
});

test('async.jobs hands an in-flight job to the CreditAuthority, replays safely, and rejects an unknown job', async () => {
  const { mf, db, send } = await runtime({ asyncJobs: true });
  try {
    const authority = (await mf.getDurableObjectNamespace('CREDIT_AUTHORITY')).getByName(
      'production-test'
    );
    const [userId, jobId, debitId, attemptId, deliveryToken] = Array.from(
      { length: 5 },
      randomUUID
    );
    const now = new Date().toISOString();
    const expires = new Date(Date.now() + 600_000).toISOString();
    const leaseExpires = new Date(Date.now() + 120_000).toISOString();
    const batchStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const asyncToken = randomUUID();
    const fingerprint = 'a'.repeat(64);
    await authority.importBalances(userId, 3, 2);
    await authority.flush();
    await db.batch([
      db
        .prepare(
          `INSERT INTO credit_transactions(id,user_id,amount,type,reference_id,created_at)
           VALUES(?,?,-3,'usage',?,?)`
        )
        .bind(debitId, userId, jobId, now),
      db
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
          jobId,
          userId,
          debitId,
          now,
          now,
          fingerprint,
          userId + '/legacy.webp',
          attemptId,
          now,
          expires,
          expires,
          new Date(batchStart).toISOString(),
          asyncToken,
          createHash('sha256').update(asyncToken).digest('hex'),
          'https://replicate.delivery/fixture.webp',
          'image/webp',
          expires,
          expires,
          now
        ),
    ]);
    const job = {
      job_id: jobId,
      user_id: userId,
      request_fingerprint: fingerprint,
      batch_window_start: batchStart,
      batch_count: 1,
      observationToken: null,
      deliveryToken,
      deliveryExpiresAt: leaseExpires,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await send('POST', { source: 'async.jobs', batch: { rows: [job] } });
      assert.deepEqual(await response.json(), { result: 'applied' });
    }
    assert.equal((await authority.readAsyncJob(userId, jobId, fingerprint)).outcome, 'found');
    const missing = await send('POST', {
      source: 'async.jobs',
      batch: { rows: [{ ...job, job_id: randomUUID() }] },
    });
    assert.equal(missing.status, 409);
    assert.equal((await send('POST', { source: 'async.jobs', batch: {} })).status, 400);
  } finally {
    await mf.dispose();
  }
});
