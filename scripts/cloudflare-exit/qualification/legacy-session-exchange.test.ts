import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  claimRefreshToken,
  hashRefreshToken,
  releaseRefreshToken,
} from '../../../server/cloudflare/legacy-session-exchange';
import {
  applyRefreshTokenBatch,
  decodeRefreshTokenTransaction,
} from '../refresh-token-replication.mjs';
import { createNativeAuth } from '../../../server/cloudflare/native-auth';
import { readNativeSessionUser } from '../../../server/cloudflare/native-session';

const blankLineSplit = ['0014_legacy_session_revocations', '0017_legacy_identity_blocks'];

test('an imported refresh token mints one native session exactly once', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0002_migration_checkpoints',
      '0012_native_auth',
      '0013_legacy_session_link',
      '0014_legacy_session_revocations',
      '0017_legacy_identity_blocks',
      '0023_native_password_authority',
      '0057_legacy_refresh_tokens',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(blankLineSplit.includes(file) ? '\n\n' : ';')
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => db.prepare(value))
      );
    }
    const origin = 'https://preview.example.test';
    const secret = crypto.randomUUID().repeat(2);
    const auth = createNativeAuth(db, origin, secret, { send: async () => {} });
    const userId = crypto.randomUUID();
    const email = 'continuity@example.test';
    const now = new Date().toISOString();
    await db
      .prepare(
        'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
      )
      .bind(userId, 'Continuity fixture', email, now, now)
      .run();
    let sourceId = 0;
    const issue = async (sessionId = crypto.randomUUID(), revoked = 0) => {
      const token = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
      await db
        .prepare(
          'INSERT INTO legacy_refresh_token (token_hash, source_id, user_id, session_id, revoked) VALUES (?, ?, ?, ?, ?)'
        )
        .bind(await hashRefreshToken(token), ++sourceId, userId, sessionId, revoked)
        .run();
      return { token, sessionId };
    };
    const exchange = (refreshToken: string) =>
      auth.api.exchangeLegacyRefresh({
        asResponse: true,
        body: { refreshToken },
        headers: new Headers(),
      });
    const spent = async (token: string) =>
      db
        .prepare('SELECT revoked FROM legacy_refresh_token WHERE token_hash = ?')
        .bind(await hashRefreshToken(token))
        .first<number>('revoked');

    // One exchange mints a cookie for the original UUID and links the source session.
    const first = await issue();
    const minted = await exchange(first.token);
    assert.equal(minted.status, 204);
    const cookie = minted.headers.getSetCookie()[0]?.split(';')[0];
    assert.ok(cookie);
    assert.deepEqual(await readNativeSessionUser(db, new Headers({ cookie }), origin, secret), {
      id: userId,
      email,
    });
    assert.equal(
      await db
        .prepare('SELECT count(*) AS n FROM session WHERE legacySessionId = ?')
        .bind(first.sessionId)
        .first('n'),
      1
    );
    assert.equal(await spent(first.token), 1);

    // A replay of the spent token, an unknown token and an already revoked token all fail.
    assert.equal((await exchange(first.token)).status, 401);
    assert.equal((await exchange('unknown-token')).status, 401);
    const revoked = await issue(undefined, 1);
    assert.equal((await exchange(revoked.token)).status, 401);

    // Two concurrent exchanges of one token: exactly one wins.
    const raced = await issue();
    const statuses = (await Promise.all([exchange(raced.token), exchange(raced.token)]))
      .map(response => response.status)
      .sort();
    assert.deepEqual(statuses, [204, 401]);
    assert.equal(
      await db
        .prepare('SELECT count(*) AS n FROM session WHERE legacySessionId = ?')
        .bind(raced.sessionId)
        .first('n'),
      1
    );

    // A revoked source session denies the exchange and keeps the token unspent.
    const gone = await issue();
    await db
      .prepare('INSERT INTO legacy_session_revocations (session_id, revoked_at) VALUES (?, ?)')
      .bind(gone.sessionId, now)
      .run();
    assert.equal((await exchange(gone.token)).status, 401);
    assert.equal(await spent(gone.token), 0);

    // A blocked identity is denied, and the token is given back once the block lifts.
    const blocked = await issue();
    await db
      .prepare(
        'INSERT INTO legacy_identity_blocks (user_id, banned_until, deleted) VALUES (?, ?, 0)'
      )
      .bind(userId, '2099-01-01T00:00:00.000Z')
      .run();
    assert.equal((await exchange(blocked.token)).status, 401);
    assert.equal(await spent(blocked.token), 0);
    await db.prepare('DELETE FROM legacy_identity_blocks').run();
    assert.equal((await exchange(blocked.token)).status, 204);

    // A native password authority fences every legacy credential.
    const moved = await issue();
    await db
      .prepare('INSERT INTO native_password_authority (user_id, switched_at) VALUES (?, ?)')
      .bind(userId, now)
      .run();
    assert.equal((await exchange(moved.token)).status, 401);
    assert.equal(await spent(moved.token), 0);
  } finally {
    await runtime.dispose();
  }
});

test('a source revocation during an in-flight claim survives the release', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0002_migration_checkpoints',
      '0012_native_auth',
      '0013_legacy_session_link',
      '0014_legacy_session_revocations',
      '0057_legacy_refresh_tokens',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(file.startsWith('0014') ? '\n\n' : ';')
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => db.prepare(value))
      );
    }
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const token = 'in-flight-token-1';
    await db
      .prepare(
        'INSERT INTO legacy_refresh_token (token_hash, source_id, user_id, session_id, revoked) VALUES (?, 7, ?, ?, 0)'
      )
      .bind(await hashRefreshToken(token), userId, sessionId)
      .run();
    const state = async () =>
      db
        .prepare('SELECT revoked FROM legacy_refresh_token WHERE source_id = 7')
        .first<number>('revoked');
    const revoke = (previousPosition: string, position: string) =>
      applyRefreshTokenBatch(db, {
        previousPosition,
        position,
        changes: decodeRefreshTokenTransaction({
          change: [
            {
              schema: 'auth',
              table: 'refresh_tokens',
              kind: 'update',
              columnnames: ['id', 'token', 'user_id', 'session_id', 'revoked'],
              columnvalues: [7, token, userId, sessionId, true],
            },
          ],
        }),
      });

    assert.deepEqual(await claimRefreshToken(db, token), { userId, sessionId });
    assert.equal(await state(), 2);
    assert.equal(await claimRefreshToken(db, token), null);
    await revoke('0/0', '0/5');
    assert.equal(await state(), 1);
    await releaseRefreshToken(db, token);
    assert.equal(await state(), 1);
    assert.equal(await claimRefreshToken(db, token), null);

    // A crash between claim and finish leaves the claim closed, never open.
    const crashed = 'in-flight-token-2';
    await db
      .prepare(
        'INSERT INTO legacy_refresh_token (token_hash, source_id, user_id, session_id, revoked) VALUES (?, 8, ?, ?, 0)'
      )
      .bind(await hashRefreshToken(crashed), userId, sessionId)
      .run();
    await claimRefreshToken(db, crashed);
    assert.equal(await claimRefreshToken(db, crashed), null);
  } finally {
    await runtime.dispose();
  }
});
