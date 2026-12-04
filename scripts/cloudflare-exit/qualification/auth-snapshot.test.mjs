import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { hash } from 'bcryptjs';
import { Miniflare } from 'miniflare';
import { importAuthSnapshotPage } from '../auth-snapshot.mjs';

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
