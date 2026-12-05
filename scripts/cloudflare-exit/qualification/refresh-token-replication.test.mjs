import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  applyRefreshTokenBatch,
  decodeRefreshTokenTransaction,
} from '../refresh-token-replication.mjs';

const hash = token => createHash('sha256').update(token).digest('hex');

test('refresh token WAL changes rotate, revoke and delete hashes once per checkpoint', async () => {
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
    const userId = randomUUID();
    const sessionId = randomUUID();
    const row = (id, token, revoked) => ({
      schema: 'auth',
      table: 'refresh_tokens',
      kind: 'insert',
      columnnames: ['id', 'token', 'user_id', 'session_id', 'revoked'],
      columnvalues: [id, token, userId, sessionId, revoked],
    });
    const changes = decodeRefreshTokenTransaction({
      change: [
        row(1, 'first-token-value', false),
        { ...row(1, 'first-token-value', true), kind: 'update' },
        row(2, 'second-token-value', false),
        row(3, 'third-token-value', false),
        {
          schema: 'auth',
          table: 'refresh_tokens',
          kind: 'delete',
          oldkeys: { keynames: ['id'], keyvalues: [3] },
        },
      ],
    });
    assert.equal(JSON.stringify(changes).includes('token-value'), false);
    assert.deepEqual(changes[0], {
      id: 1,
      tokenHash: hash('first-token-value'),
      userId,
      sessionId,
      revoked: false,
    });

    const batch = { previousPosition: '0/0', position: '0/9', changes };
    assert.deepEqual(
      (
        await Promise.all([applyRefreshTokenBatch(db, batch), applyRefreshTokenBatch(db, batch)])
      ).sort(),
      ['applied', 'replayed']
    );
    const state = async () =>
      Object.fromEntries(
        (await db.prepare('SELECT source_id, revoked FROM legacy_refresh_token').all()).results.map(
          item => [item.source_id, item.revoked]
        )
      );
    // Rotation revoked 1, the live token 2 stays usable, and the deleted token 3 is revoked.
    assert.deepEqual(await state(), { 1: 1, 2: 0, 3: 1 });

    // A later update of the same live token never reopens a token the Worker already spent.
    await db.prepare('UPDATE legacy_refresh_token SET revoked = 1 WHERE source_id = 2').run();
    await applyRefreshTokenBatch(db, {
      previousPosition: '0/9',
      position: '0/A',
      changes: decodeRefreshTokenTransaction({ change: [row(2, 'second-token-value', false)] }),
    });
    assert.deepEqual(await state(), { 1: 1, 2: 1, 3: 1 });

    await assert.rejects(
      applyRefreshTokenBatch(db, { ...batch, changes: [] }),
      /checkpoint must advance|checkpoint mismatch/
    );
    assert.throws(() =>
      decodeRefreshTokenTransaction({
        change: [{ schema: 'auth', table: 'users', kind: 'insert' }],
      })
    );
  } finally {
    await runtime.dispose();
  }
});
