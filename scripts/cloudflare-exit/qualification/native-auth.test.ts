import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { hash } from 'bcryptjs';
import { Miniflare } from 'miniflare';
import { readVerifiedLegacySessionId } from '../../../server/cloudflare/legacy-auth';
import { createNativeAuth } from '../../../server/cloudflare/native-auth';
import { readNativeSessionUser } from '../../../server/cloudflare/native-session';
import {
  applyIdentityBlockBatch,
  decodeIdentityBlockTransaction,
} from '../identity-block-replication.mjs';

test('Better Auth upgrades a migrated credential and preserves the UUID in its D1 session', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null); } }',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    const schema = await Promise.all(
      ['0012_native_auth.sql', '0013_legacy_session_link.sql'].map(file =>
        readFile(new URL('../../../d1/migrations/' + file, import.meta.url), 'utf8')
      )
    );
    await db.batch(
      schema
        .join('\n')
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => db.prepare(sql))
    );

    const revocations = await readFile(
      new URL('../../../d1/migrations/0014_legacy_session_revocations.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      revocations
        .trim()
        .split('\n\n')
        .map(sql => db.prepare(sql))
    );
    await db
      .prepare(
        'CREATE TABLE migration_checkpoints (source TEXT PRIMARY KEY, position TEXT, batch_digest TEXT)'
      )
      .run();
    const identityBlocks = await readFile(
      new URL('../../../d1/migrations/0017_legacy_identity_blocks.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      identityBlocks
        .trim()
        .split('\n\n')
        .map(sql => db.prepare(sql))
    );
    const userId = crypto.randomUUID();
    const email = 'migrated@example.test';
    const password = 'fixture-password';
    const legacy = await hash(password, 10);
    const now = new Date().toISOString();
    await db.batch([
      db
        .prepare(
          'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
        )
        .bind(userId, 'Migrated fixture', email, now, now),
      db
        .prepare(
          "INSERT INTO account (id, userId, accountId, providerId, password, createdAt, updatedAt) VALUES (?, ?, ?, 'credential', ?, ?, ?)"
        )
        .bind(crypto.randomUUID(), userId, userId, legacy, now, now),
    ]);
    const storedHash = () =>
      db
        .prepare('SELECT password FROM account WHERE userId = ?')
        .bind(userId)
        .first<string>('password');
    const origin = 'https://preview.example.test';
    const secret = crypto.randomUUID().repeat(2);
    const auth = createNativeAuth(db, origin, secret);
    const login = (value: string, source = origin, ip = '192.0.2.1') =>
      auth.handler(
        new Request(origin + '/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin: source, 'content-type': 'application/json', 'cf-connecting-ip': ip },
          body: JSON.stringify({ email, password: value }),
        })
      );

    assert.equal((await login(password, 'https://another.example.test', '192.0.2.2')).status, 403);
    assert.equal((await login('wrong-password')).status, 401);
    assert.equal(await storedHash(), legacy);
    const signedIn = await Promise.all([login(password), login(password)]);
    for (const response of signedIn) {
      assert.equal(response.status, 200, await response.clone().text());
      const cookies = response.headers.getSetCookie();
      assert.ok(cookies.some(cookie => /HttpOnly/i.test(cookie) && /Secure/i.test(cookie)));
      const cookie = cookies.map(value => value.split(';')[0]).join('; ');
      const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
      assert.equal(session?.user.id, userId);
    }
    const upgraded = await storedHash();
    assert.match(upgraded ?? '', /^[0-9a-f]{32}:[0-9a-f]{128}$/);
    assert.equal((await login(password, origin, '192.0.2.3')).status, 200);
    assert.equal(await storedHash(), upgraded);

    const legacySessionId = crypto.randomUUID();
    const source = { userId, email, legacySessionId };
    const mint = () =>
      auth.api.bridgeLegacySession({
        asResponse: true,
        body: source,
        headers: new Headers(),
      });
    const [bridged, concurrent] = await Promise.all([mint(), mint()]);
    assert.equal(bridged.status, 204);
    assert.equal(concurrent.status, 204);
    const bridgeCookie = bridged.headers.getSetCookie()[0]?.split(';')[0];
    assert.ok(bridgeCookie);
    assert.equal(concurrent.headers.getSetCookie()[0]?.split(';')[0], bridgeCookie);
    const bridgeHeaders = new Headers({ cookie: bridgeCookie });
    const bridgeSession = await auth.api.getSession({ headers: bridgeHeaders });
    assert.equal(bridgeSession?.user.id, userId);
    assert.deepEqual(await readNativeSessionUser(db, bridgeHeaders, origin, secret), {
      id: userId,
      email,
    });
    assert.equal(
      await readNativeSessionUser(db, bridgeHeaders, origin, crypto.randomUUID().repeat(2)),
      null
    );
    const replay = await auth.api.bridgeLegacySession({
      asResponse: true,
      body: source,
      headers: bridgeHeaders,
    });
    assert.equal(replay.status, 204);
    assert.deepEqual(replay.headers.getSetCookie(), []);
    const mismatched = await auth.api.bridgeLegacySession({
      asResponse: true,
      body: { ...source, email: 'different@example.test' },
      headers: new Headers(),
    });
    assert.equal(mismatched.status, 409);
    await db
      .prepare('UPDATE session SET expiresAt = ? WHERE id = ?')
      .bind('2020-01-01T00:00:00.000Z', bridgeSession?.session.id)
      .run();
    assert.equal(await readNativeSessionUser(db, bridgeHeaders, origin, secret), null);
    const renewed = await mint();
    assert.equal(renewed.status, 204);
    assert.notEqual(renewed.headers.getSetCookie()[0]?.split(';')[0], bridgeCookie);
    assert.equal(
      await db
        .prepare('SELECT count(*) AS n FROM session WHERE legacySessionId = ?')
        .bind(legacySessionId)
        .first('n'),
      1
    );
    const linkedCookie = renewed.headers.getSetCookie()[0]?.split(';')[0];
    assert.ok(linkedCookie);
    await db
      .prepare('INSERT INTO legacy_session_revocations (session_id, revoked_at) VALUES (?, ?)')
      .bind(legacySessionId, new Date().toISOString())
      .run();
    assert.equal(
      await readNativeSessionUser(db, new Headers({ cookie: linkedCookie }), origin, secret),
      null
    );
    await assert.rejects(
      auth.api.bridgeLegacySession({ body: source, headers: new Headers() }),
      /Legacy session revoked/
    );

    const ban = decodeIdentityBlockTransaction({
      change: [
        {
          schema: 'auth',
          table: 'users',
          kind: 'update',
          columnnames: ['id', 'banned_until', 'deleted_at', 'encrypted_password'],
          columnvalues: [
            userId,
            '2099-01-02 09:07:00+00',
            null,
            'excluded from the application stream',
          ],
        },
      ],
    });
    assert.deepEqual(ban, [{ userId, bannedUntil: '2099-01-02T09:07:00.000Z', deleted: false }]);
    const batch = { previousPosition: '0/0', position: '0/AA', changes: ban };
    assert.equal(await applyIdentityBlockBatch(db, batch), 'applied');
    assert.equal(await applyIdentityBlockBatch(db, batch), 'replayed');
    assert.equal(await db.prepare('SELECT count(*) AS n FROM session').first('n'), 0);
    assert.equal((await login(password, origin, '192.0.2.5')).status, 401);
    const newSource = { ...source, legacySessionId: crypto.randomUUID() };
    assert.equal(
      (
        await auth.api.bridgeLegacySession({
          body: newSource,
          asResponse: true,
          headers: new Headers(),
        })
      ).status,
      401
    );
    await applyIdentityBlockBatch(db, {
      previousPosition: '0/AA',
      position: '0/BB',
      changes: [{ userId, bannedUntil: null, deleted: false }],
    });
    assert.equal((await login(password, origin, '192.0.2.6')).status, 200);
    await applyIdentityBlockBatch(db, {
      previousPosition: '0/BB',
      position: '0/CC',
      changes: [{ userId, bannedUntil: null, deleted: true }],
    });
    assert.equal(await db.prepare('SELECT count(*) AS n FROM session').first('n'), 0);
    assert.equal((await login(password, origin, '192.0.2.7')).status, 401);
  } finally {
    await runtime.dispose();
  }
});

test('migration requires a source session on the already verified legacy identity', () => {
  const sub = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const bearer = (claims: Record<string, string>) =>
    'Bearer header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature';
  assert.equal(readVerifiedLegacySessionId(bearer({ sub, session_id: sessionId }), sub), sessionId);
  assert.equal(
    readVerifiedLegacySessionId(bearer({ sub, session_id: sessionId }), crypto.randomUUID()),
    null
  );
  assert.equal(readVerifiedLegacySessionId(bearer({ sub }), sub), null);
  assert.equal(
    readVerifiedLegacySessionId(
      bearer({ sub, session_id: '00000000-0000-0000-0000-000000000000' }),
      sub
    ),
    null
  );
});
