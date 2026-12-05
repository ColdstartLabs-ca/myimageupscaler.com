import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  readLifecycleEligibility,
  selectLifecycleProfiles,
} from '../../../server/cloudflare/lifecycle-eligibility';

test('eligibility rotates older profiles and loads recent signals only for the selected owners', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const database = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0003_credit_projection',
      '0005_account_reads',
      '0012_native_auth',
      '0019_processing_jobs',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await database.batch(
        sql
          .split(';')
          .map(statement => statement.trim())
          .filter(Boolean)
          .map(statement => database.prepare(statement))
      );
    }
    const now = new Date('2026-12-04T09:00:00Z');
    const timestamp = now.toISOString();
    for (let i = 0; i < 4; i++) {
      const user = 'owner' + i;
      const created = new Date(now.getTime() - 3600_000 * (4 - i)).toISOString();
      await database.batch([
        database
          .prepare('INSERT INTO profiles (id, created_at, updated_at) VALUES (?, ?, ?)')
          .bind(user, created, created),
        database
          .prepare(
            'INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(user, user, user + '@example.test', i === 1 ? 0 : 1, created, created),
        database
          .prepare(
            'INSERT INTO credit_balance_projection(user_id,seq,subscription,purchased) VALUES (?,0,3,8)'
          )
          .bind(user),
      ]);
    }
    const seen = new Set();
    for (let i = 0; i < 3; i++) {
      const round = await selectLifecycleProfiles(
        database,
        2,
        new Date(now.getTime() + 3600_000 * i)
      );
      assert.equal(round.length, 2);
      assert.equal(round[0].id, 'owner3');
      assert.equal(round[0].purchased_credits_balance, 8);
      seen.add(round[1].id);
    }
    assert.deepEqual([...seen].sort(), ['owner0', 'owner1', 'owner2']);

    await database.batch([
      database
        .prepare(
          `INSERT INTO credit_transactions(id,user_id,amount,type,created_at) VALUES ('paid','owner0',5,'purchase',?)`
        )
        .bind(timestamp),
      database
        .prepare(
          `INSERT INTO processing_jobs (id,user_id,status,input_image_path,credits_used,processing_mode,created_at,updated_at,completed_at)
        VALUES ('job','owner0','completed','fixture.webp',1,'portrait',?,?,?), ('failed','owner1','failed','fixture.webp',0,'product',?,?,NULL)`
        )
        .bind(timestamp, timestamp, timestamp, timestamp, timestamp),
      database
        .prepare(
          `INSERT INTO subscriptions (id,user_id,status,price_id,current_period_start,current_period_end,cancel_at_period_end,created_at,updated_at)
        VALUES ('s','owner0','active','preview',?, ?,1,?,?)`
        )
        .bind(timestamp, timestamp, timestamp, timestamp),
    ]);
    const signals = await readLifecycleEligibility(database, ['owner0', 'owner1']);
    assert.deepEqual(signals.get('owner0'), {
      email: 'owner0@example.test',
      hasCompletedJob: true,
      hasPurchase: true,
      cancelingSubscription: { id: 's', periodEnd: now },
      lastJob: { completedAt: now, processingMode: 'portrait' },
    });
    assert.deepEqual(signals.get('owner1'), {
      email: null,
      hasCompletedJob: false,
      hasPurchase: false,
      cancelingSubscription: null,
      lastJob: null,
    });
    assert.equal(signals.has('owner2'), false);
  } finally {
    await runtime.dispose();
  }
});
