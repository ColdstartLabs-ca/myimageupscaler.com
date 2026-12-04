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

test('native email accounts support recovery and confirmed registration', async testContext => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    await db
      .prepare(
        'CREATE TABLE migration_checkpoints (source TEXT PRIMARY KEY, position TEXT, batch_digest TEXT)'
      )
      .run();
    for (const file of [
      '0012_native_auth',
      '0013_legacy_session_link',
      '0017_legacy_identity_blocks',
      '0023_native_password_authority',
      '0024_fence_legacy_password_sessions',
    ]) {
      const migration = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      const statements = migration.split(
        ['0017_legacy_identity_blocks', '0024_fence_legacy_password_sessions'].includes(file)
          ? '\n\n'
          : ';'
      );
      await db.batch(
        statements
          .map(sql => sql.trim())
          .filter(Boolean)
          .map(sql => db.prepare(sql))
      );
    }

    const origin = 'https://preview.example.test';
    const secret = crypto.randomUUID().repeat(2);
    const sent: string[] = [];
    const auth = createNativeAuth(db, origin, secret, {
      send: async (_user, url) => {
        sent.push(url);
      },
    });
    const userId = crypto.randomUUID();
    const email = 'native-reset@example.test';
    const original = 'previous-fixture-password';
    const replacement = 'new-fixture-password';
    const now = new Date().toISOString();
    await db.batch([
      db
        .prepare('INSERT INTO "user" VALUES (?, ?, ?, 1, NULL, ?, ?)')
        .bind(userId, 'Preview reset', email, now, now),
      db
        .prepare(
          "INSERT INTO account (id, userId, accountId, providerId, password, createdAt, updatedAt) VALUES (?, ?, ?, 'credential', ?, ?, ?)"
        )
        .bind(crypto.randomUUID(), userId, userId, await hash(original, 10), now, now),
    ]);

    const post = (path: string, body: Record<string, string>, ip: string, requestOrigin = origin) =>
      auth.handler(
        new Request(origin + '/api/auth/' + path, {
          method: 'POST',
          headers: {
            origin: requestOrigin,
            'content-type': 'application/json',
            'cf-connecting-ip': ip,
          },
          body: JSON.stringify(body),
        })
      );
    const oldSession = await post('sign-in/email', { email, password: original }, '192.0.2.1');
    assert.equal(oldSession.status, 200);
    const oldCookie = oldSession.headers.getSetCookie()[0]?.split(';')[0];
    assert.ok(oldCookie);
    const unknown = await post(
      'request-password-reset',
      { email: 'unknown@example.test' },
      '192.0.2.2'
    );
    const known = await post('request-password-reset', { email }, '192.0.2.3');
    assert.equal(known.status, 200);
    assert.deepEqual(await unknown.json(), await known.json());
    assert.equal(sent.length, 1);
    const link = new URL(sent[0]);
    assert.equal(link.origin, origin);
    assert.equal(link.pathname, '/auth/reset-password');
    assert.equal(link.search, '');
    const token = new URLSearchParams(link.hash.slice(1)).get('token');
    assert.ok(token);
    assert.equal(
      (
        await post(
          'reset-password',
          { token, newPassword: replacement },
          '192.0.2.4',
          'https://foreign.example.test'
        )
      ).status,
      403
    );
    assert.equal(
      (await post('reset-password', { token, newPassword: replacement }, '192.0.2.5')).status,
      200
    );
    assert.equal(
      (await post('reset-password', { token, newPassword: replacement }, '192.0.2.6')).status,
      400
    );
    assert.equal(await auth.api.getSession({ headers: new Headers({ cookie: oldCookie }) }), null);
    assert.equal(
      (await post('sign-in/email', { email, password: original }, '192.0.2.7')).status,
      401
    );
    const signedIn = await post('sign-in/email', { email, password: replacement }, '192.0.2.8');
    assert.equal(signedIn.status, 200);
    assert.equal((await signedIn.json()).user.id, userId);
    await assert.rejects(
      db
        .prepare(
          'INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt, legacySessionId) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(crypto.randomUUID(), crypto.randomUUID(), userId, now, now, now, crypto.randomUUID())
        .run(),
      /Native sign-in required/
    );
    const oldLegacy = await auth.api.bridgeLegacySession({
      asResponse: true,
      body: { userId, email, legacySessionId: crypto.randomUUID() },
      headers: new Headers(),
    });
    assert.equal(oldLegacy.status, 401);

    await testContext.test(
      'password change upgrades a bridged credential and preserves only its active cookie',
      async () => {
        const owner = crypto.randomUUID();
        const bridgeEmail = 'native-change@example.test';
        const account = crypto.randomUUID();
        const legacyHash = await hash(original, 10);
        await db.batch([
          db
            .prepare('INSERT INTO "user" VALUES (?, ?, ?, 1, NULL, ?, ?)')
            .bind(owner, 'Preview change', bridgeEmail, now, now),
          db
            .prepare(
              "INSERT INTO account (id, userId, accountId, providerId, password, createdAt, updatedAt) VALUES (?, ?, ?, 'credential', ?, ?, ?)"
            )
            .bind(account, owner, owner, legacyHash, now, now),
        ]);
        const bridge = (legacySessionId: string) =>
          auth.api.bridgeLegacySession({
            asResponse: true,
            body: { userId: owner, email: bridgeEmail, legacySessionId },
            headers: new Headers(),
          });
        const [first, second] = await Promise.all([
          bridge(crypto.randomUUID()),
          bridge(crypto.randomUUID()),
        ]);
        assert.equal(first.status, 204);
        assert.equal(second.status, 204);
        const current = first.headers.getSetCookie()[0]?.split(';')[0];
        const other = second.headers.getSetCookie()[0]?.split(';')[0];
        assert.ok(current && other && current !== other);
        const change = (
          cookie: string,
          ip: string,
          currentPassword: string,
          newPassword: string,
          source = origin
        ) =>
          auth.handler(
            new Request(origin + '/api/auth/password/change', {
              method: 'POST',
              headers: {
                origin: source,
                cookie,
                'content-type': 'application/json',
                'cf-connecting-ip': ip,
              },
              body: JSON.stringify({ currentPassword, newPassword }),
            })
          );
        assert.equal((await change('', '192.0.2.20', original, replacement)).status, 401);
        assert.equal(
          (
            await change(
              current,
              '192.0.2.21',
              original,
              replacement,
              'https://foreign.example.test'
            )
          ).status,
          403
        );
        assert.equal(
          (await change(current, '192.0.2.22', 'bad-password', replacement)).status,
          401
        );
        assert.equal(
          await db
            .prepare('SELECT password FROM account WHERE id=?')
            .bind(account)
            .first('password'),
          legacyHash
        );

        const candidates = [replacement, replacement + '-other'];
        const changes = await Promise.all(
          candidates.map((password, index) =>
            change(current, '192.0.2.' + (23 + index), original, password)
          )
        );
        const winner = changes.findIndex(response => response.ok);
        assert.notEqual(winner, -1);
        assert.equal(changes.filter(response => response.ok).length, 1);
        assert.deepEqual(await changes[winner].json(), { success: true });
        assert.equal(
          (await auth.api.getSession({ headers: new Headers({ cookie: current }) }))?.user.id,
          owner
        );
        assert.equal(await auth.api.getSession({ headers: new Headers({ cookie: other }) }), null);
        assert.equal((await bridge(crypto.randomUUID())).status, 401);
        assert.equal(
          (await post('sign-in/email', { email: bridgeEmail, password: original }, '192.0.2.26'))
            .status,
          401
        );
        assert.equal(
          (
            await post(
              'sign-in/email',
              { email: bridgeEmail, password: candidates[winner] },
              '192.0.2.27'
            )
          ).status,
          200
        );
      }
    );

    await testContext.test(
      'native email change requires both inboxes and consumes the approval',
      async () => {
        const mail: { to: string; link: string; stage: string }[] = [];
        const authWithEmailChange = createNativeAuth(
          db,
          origin,
          secret,
          { send: async () => {} },
          {
            send: async () => {},
            provision: async () => {},
            sendEmailChange: async (user, link, stage) => {
              mail.push({ to: user.email, link, stage });
            },
          }
        );
        const newEmail = 'native-email-updated@example.test';
        let request = 50;
        const send = (path: string, body: Record<string, string>, cookie = '') =>
          authWithEmailChange.handler(
            new Request(origin + '/api/auth/' + path, {
              method: 'POST',
              headers: {
                origin,
                'content-type': 'application/json',
                cookie,
                'cf-connecting-ip': '192.0.2.' + ++request,
              },
              body: JSON.stringify(body),
            })
          );
        const signIn = await send('sign-in/email', { email, password: replacement });
        assert.equal(signIn.status, 200);
        const cookie = signIn.headers.getSetCookie()[0]?.split(';')[0];
        assert.ok(cookie);
        const getToken = ({ link }: { link: string }) => {
          const token = new URLSearchParams(new URL(link).hash.slice(1)).get('change-email');
          assert.ok(token);
          return token;
        };
        const lookup = () =>
          db.prepare('SELECT email FROM "user" WHERE id=?').bind(userId).first('email');
        assert.equal((await send('email/change', { newEmail })).status, 401);
        assert.equal(
          (await send('email/confirm-change', { token: 'invalid.token.value' })).status,
          400
        );
        assert.equal(
          (await send('email/change', { newEmail: 'native-change@example.test' }, cookie)).status,
          200
        );
        assert.deepEqual(mail, []);
        assert.equal(
          (await send('email/change', { newEmail: 'stale-address@example.test' }, cookie)).status,
          200
        );
        const stale = getToken(mail.shift()!);
        assert.equal((await send('email/change', { newEmail }, cookie)).status, 200);
        assert.equal(mail.length, 1);
        assert.deepEqual({ to: mail[0].to, stage: mail[0].stage }, { to: email, stage: 'current' });
        assert.equal(await lookup(), email);
        const firstToken = getToken(mail[0]);
        assert.equal((await send('email/confirm-change', { token: stale })).status, 400);
        assert.equal(mail.length, 1);
        assert.deepEqual(await (await send('email/confirm-change', { token: firstToken })).json(), {
          stage: 'new',
        });
        assert.equal(mail.length, 2);
        assert.deepEqual({ to: mail[1].to, stage: mail[1].stage }, { to: newEmail, stage: 'new' });
        assert.equal(await lookup(), email);
        const finalToken = getToken(mail[1]);
        const foreignId = crypto.randomUUID();
        const foreignEmail = 'foreign-email-change@example.test';
        await db
          .prepare('INSERT INTO "user" VALUES (?, ?, ?, 1, NULL, ?, ?)')
          .bind(foreignId, 'Foreign user', foreignEmail, now, now)
          .run();
        const bridge = await authWithEmailChange.api.bridgeLegacySession({
          asResponse: true,
          body: { userId: foreignId, email: foreignEmail, legacySessionId: crypto.randomUUID() },
          headers: new Headers(),
        });
        assert.equal(bridge.status, 204);
        const foreignCookie = bridge.headers.getSetCookie()[0]?.split(';')[0];
        assert.ok(foreignCookie);
        assert.equal(
          (await send('email/confirm-change', { token: finalToken }, foreignCookie)).status,
          403
        );
        const approvals = await Promise.all([
          send('email/confirm-change', { token: finalToken }, cookie),
          send('email/confirm-change', { token: finalToken }, cookie),
        ]);
        assert.deepEqual(approvals.map(response => response.status).sort(), [200, 400]);
        assert.equal(await lookup(), newEmail);
        assert.equal(
          (await authWithEmailChange.api.getSession({ headers: new Headers({ cookie }) }))?.user
            .email,
          newEmail
        );
        assert.equal((await send('sign-in/email', { email, password: replacement })).status, 401);
        const login = await send('sign-in/email', { email: newEmail, password: replacement });
        assert.equal(login.status, 200);
        assert.equal((await login.json()).user.id, userId);
      }
    );

    await testContext.test('registration cannot sign in before verified provisioning', async () => {
      const confirmations: string[] = [];
      const provisioned: string[] = [];
      let provisioningAvailable = false;
      const authWithRegistration = createNativeAuth(db, origin, secret, undefined, {
        send: async (_user, link) => {
          confirmations.push(link);
        },
        provision: async user => {
          if (!provisioningAvailable) throw new Error('Fixture credit projection unavailable');
          provisioned.push(user.id);
        },
      });
      const newEmail = 'native-registration@example.test';
      const body = { name: 'Native registration', email: newEmail, password: replacement };
      const submit = (path: string, payload: object, ip: string) =>
        authWithRegistration.handler(
          new Request(origin + '/api/auth/' + path, {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': ip },
            body: JSON.stringify(payload),
          })
        );
      const signup = await submit('sign-up/email', body, '192.0.2.10');
      assert.equal(signup.status, 200);
      assert.equal(signup.headers.get('set-cookie'), null);
      const { user } = await signup.json();
      assert.equal(user.emailVerified, false);
      assert.equal(confirmations.length, 1);
      assert.equal((await submit('sign-in/email', body, '192.0.2.11')).status, 403);
      const link = new URL(confirmations[0]);
      assert.equal(link.pathname, '/auth/confirm');
      assert.equal(link.search, '');
      const token = new URLSearchParams(link.hash.slice(1)).get('native');
      assert.ok(token);
      assert.deepEqual(provisioned, []);
      await assert.rejects(
        authWithRegistration.api.verifyEmail({ query: { token }, asResponse: true }),
        /Fixture credit projection unavailable/
      );
      assert.equal(
        await db
          .prepare('SELECT emailVerified FROM "user" WHERE id = ?')
          .bind(user.id)
          .first('emailVerified'),
        0
      );
      provisioningAvailable = true;
      assert.equal(
        (await authWithRegistration.api.verifyEmail({ query: { token }, asResponse: true })).status,
        200
      );
      assert.deepEqual(provisioned, [user.id]);
      const signedIn = await submit('sign-in/email', body, '192.0.2.12');
      assert.equal(signedIn.status, 200);
      assert.equal((await signedIn.json()).user.id, user.id);
    });
  } finally {
    await runtime.dispose();
  }
});
