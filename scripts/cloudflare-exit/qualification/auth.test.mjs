import { strict as assert } from 'node:assert';
import { Buffer } from 'node:buffer';
import { scryptSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const fixturePassword = 'qualification-fixture-only';
const firstUserId = 'bcb6b91e-8e0d-45e2-aafc-44755d3eda79';
const secondUserId = 'd724bf5a-3620-4a31-8eff-f36035ca238d';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('./worker.mjs', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  external: ['cloudflare:*', 'node:*'],
});

async function startWorker(t) {
  const worker = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2026-02-24',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { FINANCE: { className: 'Finance', useSQLite: true } },
    d1Databases: ['QUALIFICATION_DB'],
    bindings: { QUALIFICATION_TOKEN: 'auth-test-token' },
  });
  t.after(() => worker.dispose());
  const db = await worker.getD1Database('QUALIFICATION_DB');
  const sql = await readFile(new URL('./auth-schema.sql', import.meta.url), 'utf8');
  await db.batch(
    sql
      .split(';')
      .filter(statement => statement.trim())
      .map(statement => db.prepare(statement))
  );
  return {
    db,
    post(path, payload, token = 'auth-test-token') {
      return worker.dispatchFetch(`https://qualification.example.test/auth/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    },
  };
}

function credential(db, userId) {
  return db
    .prepare('SELECT accountId, userId, password FROM account WHERE userId = ? AND providerId = ?')
    .bind(userId, 'credential')
    .first();
}

test('legacy cost-10 bcrypt upgrades once and the next login verifies the same UUID in workerd', async t => {
  const { db, post } = await startWorker(t);
  assert.equal((await post('seed', { userId: firstUserId }, 'denied')).status, 401);
  const seeded = await post('seed', { userId: firstUserId });
  assert.equal(seeded.status, 200);
  const { email, userId } = await seeded.json();
  assert.equal(userId, firstUserId);
  const original = await credential(db, userId);
  assert.equal(original.accountId, userId);
  assert.match(original.password, /^\$2a\$10\$/);

  assert.equal((await post('login', { email, password: 'wrong-password' })).status, 401);
  assert.equal((await post('login', { email, password: `${fixturePassword}\0` })).status, 400);
  assert.deepEqual(await credential(db, userId), original);

  const login = await post('login', { email, password: fixturePassword });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { userId, algorithm: 'bcrypt', upgraded: true });
  const upgraded = await credential(db, userId);
  assert.equal(upgraded.userId, original.userId);
  assert.equal(upgraded.accountId, original.accountId);
  assert.match(upgraded.password, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  const [salt, key] = upgraded.password.split(':');
  assert.deepEqual(
    Buffer.from(key, 'hex'),
    scryptSync(fixturePassword.normalize('NFKC'), salt, 64, {
      N: 16_384,
      r: 16,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    })
  );

  assert.equal((await post('seed', { userId })).status, 200);
  const nextLogin = await post('login', { email, password: fixturePassword });
  assert.equal(nextLogin.status, 200);
  assert.deepEqual(await nextLogin.json(), { userId, algorithm: 'scrypt', upgraded: false });
  assert.equal((await post('login', { email, password: 'wrong-password' })).status, 401);
  assert.deepEqual(await credential(db, userId), upgraded);
});

test('concurrent first logins keep one upgrade and preserve the imported UUID', async t => {
  const { db, post } = await startWorker(t);
  assert.equal((await post('seed', { userId: 'bad-id' })).status, 400);
  const seeded = await post('seed', { userId: secondUserId });
  const { email } = await seeded.json();
  const responses = await Promise.all([
    post('login', { email, password: fixturePassword }),
    post('login', { email, password: fixturePassword }),
  ]);
  assert.deepEqual(
    responses.map(response => response.status),
    [200, 200]
  );
  const logins = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(
    logins.map(login => login.userId),
    [secondUserId, secondUserId]
  );
  assert.equal(logins.filter(login => login.upgraded).length, 1);
  assert.match((await credential(db, secondUserId)).password, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.equal(
    (
      await post('login', {
        email: `${firstUserId}@example.test`,
        password: fixturePassword,
      })
    ).status,
    401
  );
});

test('a concurrent password change wins over the bcrypt upgrade', async t => {
  const { qualifyLogin } = await import('./auth.mjs');
  const { db, post } = await startWorker(t);
  const seeded = await post('seed', { userId: firstUserId });
  const { email } = await seeded.json();
  const replacementPassword = 'qualification-replacement-only';
  const salt = '00112233445566778899aabbccddeeff';
  const key = scryptSync(replacementPassword, salt, 64, {
    N: 16_384,
    r: 16,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  const replacementHash = `${salt}:${key.toString('hex')}`;
  const racedDb = {
    prepare(sql) {
      const statement = db.prepare(sql);
      if (!sql.trimStart().startsWith('UPDATE account')) return statement;
      return {
        bind(...bindings) {
          return {
            async run() {
              await db
                .prepare('UPDATE account SET password = ? WHERE userId = ?')
                .bind(replacementHash, firstUserId)
                .run();
              return statement.bind(...bindings).run();
            },
          };
        },
      };
    },
  };
  const response = await qualifyLogin(
    racedDb,
    new Request('https://qualification.example.test/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: fixturePassword }),
    })
  );
  assert.equal(response.status, 401);
  assert.equal((await credential(db, firstUserId)).password, replacementHash);
  const login = await post('login', { email, password: replacementPassword });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), {
    userId: firstUserId,
    algorithm: 'scrypt',
    upgraded: false,
  });
});
