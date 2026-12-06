import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { hash } from 'bcryptjs';
import { Miniflare } from 'miniflare';
import {
  assertRefreshTokenParity,
  countSourceRefreshTokens,
  hashRefreshToken,
  importAuthSnapshotPage,
  importRefreshTokenPage,
  readRefreshTokenSnapshotPage,
} from '../auth-snapshot.mjs';

test('Auth snapshot preserves the credential and Google subject and fails atomically on drift', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null); } }',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    const sql = await readFile(
      new URL('../../../d1/migrations/0012_native_auth.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      sql
        .split(';')
        .map(value => value.trim())
        .filter(Boolean)
        .map(value => db.prepare(value))
    );
    const activityMigration = await readFile(
      new URL('../../../d1/migrations/0032_gallery_auth_activity.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      activityMigration
        .trim()
        .split('\n\n')
        .map(value => db.prepare(value))
    );
    const now = '2026-12-04T02:45:32.000Z';
    const id = randomUUID();
    const emailId = randomUUID();
    const googleId = randomUUID();
    const legacy = await hash('synthetic-snapshot', 10);
    const user = {
      id,
      email: 'Migrated@Example.test',
      email_confirmed_at: now,
      encrypted_password: legacy,
      banned_until: null,
      deleted_at: null,
      created_at: now,
      updated_at: now,
      name: 'Synthetic user',
      auth_activity_at: '2026-12-04T04:00:00.123456+01:00',
      identities: [
        { id: emailId, provider: 'email', provider_id: id, created_at: now, updated_at: now },
        {
          id: googleId,
          provider: 'google',
          provider_id: '000105632123456789011',
          created_at: now,
          updated_at: now,
        },
      ],
    };
    await importAuthSnapshotPage(db, [user]);
    await importAuthSnapshotPage(db, [user]);
    assert.equal(
      await db
        .prepare('SELECT observed_at FROM gallery_auth_activity WHERE user_id = ?')
        .bind(id)
        .first('observed_at'),
      '2026-12-04T03:00:00.123456Z'
    );
    const record = await db.prepare('SELECT id, email, emailVerified FROM "user"').first();
    assert.deepEqual(record, { id, email: 'migrated@example.test', emailVerified: 1 });
    const { results: accounts } = await db
      .prepare(
        'SELECT id, userId, providerId, accountId, password FROM account ORDER BY providerId'
      )
      .all();
    assert.deepEqual(accounts, [
      { id: emailId, userId: id, providerId: 'credential', accountId: id, password: legacy },
      {
        id: googleId,
        userId: id,
        providerId: 'google',
        accountId: '000105632123456789011',
        password: null,
      },
    ]);
    const other = {
      ...user,
      id: randomUUID(),
      email: 'other@example.test',
      encrypted_password: null,
      identities: [],
    };
    await assert.rejects(importAuthSnapshotPage(db, [other, { ...user, name: 'Drift' }]));
    assert.equal(await db.prepare('SELECT count(*) AS n FROM "user"').first('n'), 1);
    // Banned and deleted users import like any other. The identity-block replication source carries
    // the ban or deletion, so one such account cannot abort the whole cutover import.
    await importAuthSnapshotPage(db, [
      {
        ...other,
        banned_until: '2099-01-01T00:00:00.000Z',
        deleted_at: '2026-12-01T00:00:00.000Z',
      },
    ]);
    assert.equal(
      await db.prepare('SELECT count(*) AS n FROM "user" WHERE id = ?').bind(other.id).first('n'),
      1
    );
    await assert.rejects(
      importAuthSnapshotPage(db, [
        { ...other, identities: [{ ...user.identities[1], provider: 'azure' }] },
      ]),
      /unsupported source identity/
    );
  } finally {
    await runtime.dispose();
  }
});

test('Refresh token snapshot stores only hashes, resumes by cursor and proves count parity', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null); } }',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of ['0002_migration_checkpoints', '0057_legacy_refresh_tokens']) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => db.prepare(value))
      );
    }
    const source = Array.from({ length: 5 }, (_, index) => ({
      id: String(index + 10),
      token: `synthetic-refresh-${index}`,
      session_id: randomUUID(),
      user_id: randomUUID(),
    }));
    // A connection that answers the keyset query the way PostgreSQL would.
    const connection = {
      async query(sql, [after, size] = []) {
        if (/count\(\*\)/.test(sql)) return { rows: [{ n: source.length }] };
        return {
          rows: source.filter(row => Number(row.id) > after).slice(0, size),
        };
      },
    };
    let after = 0;
    while (true) {
      const page = await readRefreshTokenSnapshotPage(connection, after, 2);
      if (!page.length) break;
      await importRefreshTokenPage(db, page);
      after = page.at(-1).id;
    }
    // Replaying the snapshot is idempotent.
    await importRefreshTokenPage(db, await readRefreshTokenSnapshotPage(connection, 0, 2));
    await assertRefreshTokenParity(db, await countSourceRefreshTokens(connection));

    const { results } = await db
      .prepare(
        'SELECT token_hash, source_id, user_id, session_id, revoked FROM legacy_refresh_token'
      )
      .all();
    assert.equal(results.length, 5);
    assert.deepEqual(
      results.map(row => row.token_hash).sort(),
      await Promise.all(source.map(row => hashRefreshToken(row.token))).then(hashes =>
        hashes.sort()
      )
    );
    assert.ok(results.every(row => /^[0-9a-f]{64}$/.test(row.token_hash) && row.revoked === 0));
    assert.equal(JSON.stringify(results).includes('synthetic-refresh'), false);

    // Drift, a missing row and a malformed page all fail loudly.
    await assert.rejects(
      importRefreshTokenPage(db, [
        {
          id: 10,
          token_hash: await hashRefreshToken('synthetic-refresh-0'),
          user_id: randomUUID(),
          session_id: source[0].session_id,
        },
      ])
    );
    await assert.rejects(assertRefreshTokenParity(db, 6), /parity failed/);
    await assert.rejects(
      importRefreshTokenPage(db, [{ id: 1, token_hash: 'raw-token' }]),
      /Invalid/
    );
  } finally {
    await runtime.dispose();
  }
});
