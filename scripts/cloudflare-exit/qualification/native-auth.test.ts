import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { hash } from 'bcryptjs';
import { Miniflare } from 'miniflare';
import { createNativeAuth } from '../../../server/cloudflare/native-auth';
import { readNativeSessionUser } from '../../../server/cloudflare/native-session';

test('Better Auth upgrades a migrated credential and preserves the UUID in its D1 session', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null); } }',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    const schema = await readFile(
      new URL('../../../d1/migrations/0012_native_auth.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      schema
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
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

    const bridged = await auth.api.bridgeLegacySession({
      asResponse: true,
      body: { userId, email },
      headers: new Headers(),
    });
    assert.equal(bridged.status, 204);
    const bridgeCookie = bridged.headers.getSetCookie()[0]?.split(';')[0];
    assert.ok(bridgeCookie);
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
      body: { userId, email },
      headers: bridgeHeaders,
    });
    assert.equal(replay.status, 204);
    assert.deepEqual(replay.headers.getSetCookie(), []);
    const mismatched = await auth.api.bridgeLegacySession({
      asResponse: true,
      body: { userId, email: 'different@example.test' },
      headers: new Headers(),
    });
    assert.equal(mismatched.status, 409);
    await db
      .prepare('UPDATE session SET expiresAt = ? WHERE id = ?')
      .bind('2020-01-01T00:00:00.000Z', bridgeSession?.session.id)
      .run();
    assert.equal(await readNativeSessionUser(db, bridgeHeaders, origin, secret), null);
  } finally {
    await runtime.dispose();
  }
});
