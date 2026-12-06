import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  applySessionRevocationBatch,
  decodeSessionRevocationTransaction,
} from '../session-revocation-replication.mjs';

test('source session deletes revoke linked native sessions exactly once per checkpoint', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null); } }',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0002_migration_checkpoints',
      '0012_native_auth',
      '0013_legacy_session_link',
      '0014_legacy_session_revocations',
      '0015_legacy_session_replication_checkpoint',
      '0032_gallery_auth_activity',
    ]) {
      const sql = await readFile(
        new URL('../../../d1/migrations/' + file + '.sql', import.meta.url),
        'utf8'
      );
      const statements = /^(0014|0032)/.test(file) ? sql.trim().split('\n\n') : sql.split(';');
      await db.batch(
        statements
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => db.prepare(value))
      );
    }
    const userId = randomUUID();
    const legacySessionId = randomUUID();
    const otherSessionId = randomUUID();
    const now = '2026-12-04T03:04:19.381Z';
    const expires = '2026-12-18T03:04:19.381Z';
    await db.batch([
      db
        .prepare('INSERT INTO "user" VALUES (?, ?, ?, 1, NULL, ?, ?)')
        .bind(userId, 'Fixture', 'fixture@example.test', now, now),
      ...[legacySessionId, otherSessionId].map(id =>
        db
          .prepare(
            'INSERT INTO session (id, userId, token, expiresAt, createdAt, updatedAt, legacySessionId) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(randomUUID(), userId, randomUUID(), expires, now, now, id)
      ),
    ]);

    const changes = decodeSessionRevocationTransaction({
      timestamp: '2026-12-04 03:04:19.381000+00',
      change: [
        {
          schema: 'auth',
          table: 'sessions',
          kind: 'update',
          columnnames: ['user_id', 'created_at', 'updated_at', 'refreshed_at'],
          columnvalues: [userId, now, now, '2026-12-04 04:00:00.123456'],
        },
        {
          schema: 'auth',
          table: 'sessions',
          kind: 'delete',
          oldkeys: { keynames: ['id'], keyvalues: [legacySessionId] },
        },
      ],
    });
    assert.deepEqual(changes, [
      { userId, observedAt: '2026-12-04T04:00:00.123456Z' },
      { sessionId: legacySessionId, revokedAt: now },
    ]);
    const batch = { previousPosition: '0/0', position: '0/3', changes };
    assert.deepEqual(
      (
        await Promise.all([
          applySessionRevocationBatch(db, batch),
          applySessionRevocationBatch(db, batch),
        ])
      ).sort(),
      ['applied', 'replayed']
    );
    const sessions = await db.prepare('SELECT legacySessionId FROM session').all();
    assert.deepEqual(sessions.results, [{ legacySessionId: otherSessionId }]);
    await db
      .prepare('UPDATE session SET updatedAt = ? WHERE legacySessionId = ?')
      .bind('2026-12-04T04:00:00.123Z', otherSessionId)
      .run();
    await db.prepare('DELETE FROM session').run();
    assert.equal(
      await db
        .prepare('SELECT observed_at FROM gallery_auth_activity WHERE user_id = ?')
        .bind(userId)
        .first('observed_at'),
      '2026-12-04T04:00:00.123456Z'
    );
    await assert.rejects(
      applySessionRevocationBatch(db, {
        ...batch,
        changes: [{ sessionId: otherSessionId, revokedAt: now }],
      }),
      /checkpoint mismatch/
    );
    assert.deepEqual(
      (await db.prepare('SELECT session_id FROM legacy_session_revocations').all()).results,
      [{ session_id: legacySessionId }]
    );
  } finally {
    await runtime.dispose();
  }
});
