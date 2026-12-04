import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { applyAccountBatch, importAccountSnapshotPage } from '../account-snapshot.mjs';
import {
  assignD1Experiment,
  recordD1ExperimentReward,
  recordD1PricingConversion,
  recordD1PricingImpression,
} from '../../../server/cloudflare/bandits.mjs';

test('D1 bandits count concurrent assignments and paid purchases once', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    const migration = await readFile(
      new URL('../../../d1/migrations/0039_bandits.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      migration
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => db.prepare(sql))
    );
    await db.batch([
      db.prepare(
        "INSERT INTO experiment_arms (id, experiment_key, context_key, arm_key) VALUES (1,'fixture','global','a'), (2,'fixture','global','b')"
      ),
      db.prepare(
        "INSERT INTO pricing_bandit_arms (id, region, discount_percent) VALUES (1,'latam',45)"
      ),
    ]);
    await db.batch([
      db.prepare(
        'CREATE TABLE migration_checkpoints (source TEXT PRIMARY KEY, position TEXT, batch_digest TEXT)'
      ),
      db.prepare("INSERT INTO migration_checkpoints VALUES ('public.account_state', '0/0', NULL)"),
    ]);
    await assert.rejects(
      applyAccountBatch(db, {
        previousPosition: '0/0',
        position: '0/14',
        changes: [
          {
            table: 'experiment_arms',
            kind: 'patch',
            row: {
              id: 88,
              experiment_key: 'should-not-insert',
              context_key: 'global',
              arm_key: 'a',
              arm_config: {},
              impressions: 1,
              rewards: 1,
              revenue_cents: 5,
              guardrail_failures: 0,
              is_active: true,
              created_at: '2026-12-04T11:00:00Z',
              updated_at: '2026-12-04T11:00:00Z',
            },
          },
        ],
      })
    );
    assert.equal(
      await db.prepare('SELECT count(*) AS total FROM experiment_arms').first('total'),
      2
    );
    assert.equal(
      await db.prepare('SELECT position FROM migration_checkpoints').first('position'),
      '0/0'
    );
    const historic = {
      id: 45,
      experiment_key: 'historic',
      context_key: 'global',
      arm_key: 'a',
      arm_config: {},
      impressions: 19,
      rewards: 8,
      revenue_cents: 200,
      guardrail_failures: 1,
      is_active: false,
      created_at: '2026-12-04T11:00:00Z',
      updated_at: '2026-12-04T11:00:00Z',
    };
    await importAccountSnapshotPage(db, 'experiment_arms', [historic]);
    await importAccountSnapshotPage(db, 'experiment_arms', [historic]);
    await importAccountSnapshotPage(db, 'experiment_rewards', [
      {
        id: 80,
        experiment_key: 'historic',
        context_key: 'global',
        arm_id: 45,
        assignment_key: 'old-session',
        purchase_id: 'old-purchase',
        source_event: 'old-purchase',
        reward_type: 'purchase_confirmed',
        reward_value: 1,
        revenue_cents: 200,
        metadata: {},
        rewarded_at: '2026-12-04T11:00:00Z',
      },
    ]);
    assert.deepEqual(
      await db.prepare('SELECT rewards, revenue_cents FROM experiment_arms WHERE id = 45').first(),
      { rewards: 8, revenue_cents: 200 }
    );

    const assignment = {
      experimentKey: 'fixture',
      contextKey: 'global',
      assignmentKey: 'session-fixture',
      assignmentScope: 'session',
      surface: 'dashboard',
    };
    const assignments = await Promise.all(
      Array.from({ length: 12 }, (_, index) => assignD1Experiment(db, assignment, 1 + (index % 2)))
    );
    const armId = assignments[0].id;
    assert.ok(assignments.every(arm => arm.id === armId));
    assert.equal(
      await db
        .prepare('SELECT sum(impressions) AS impressions FROM experiment_arms WHERE id IN (1, 2)')
        .first('impressions'),
      1
    );
    const reward = {
      ...assignment,
      armId,
      purchaseId: 'cs_fixture',
      rewardType: 'purchase_confirmed',
      rewardValue: 1,
      revenueCents: 410,
      metadata: { fixture: 'reward' },
    };
    assert.equal(
      await recordD1ExperimentReward(db, { ...reward, assignmentKey: 'absent' }),
      'missing_assignment'
    );
    assert.equal(
      await recordD1ExperimentReward(db, { ...reward, armId: armId === 1 ? 2 : 1 }),
      'invalid_arm'
    );
    const rewards = await Promise.all(
      Array.from({ length: 12 }, () => recordD1ExperimentReward(db, reward))
    );
    assert.equal(rewards.filter(outcome => outcome === 'recorded').length, 1);
    assert.equal(rewards.filter(outcome => outcome === 'duplicate').length, 11);
    assert.deepEqual(
      await db
        .prepare(
          'SELECT sum(rewards) AS rewards, sum(revenue_cents) AS revenue FROM experiment_arms WHERE id IN (1, 2)'
        )
        .first(),
      { rewards: 1, revenue: 410 }
    );

    await Promise.all(Array.from({ length: 12 }, () => recordD1PricingImpression(db, 1)));
    await Promise.all(
      Array.from({ length: 12 }, () => recordD1PricingConversion(db, 1, 410, 'cs_fixture'))
    );
    await assert.rejects(recordD1PricingConversion(db, 1, 411, 'cs_fixture'), /differs/);
    assert.deepEqual(
      await db
        .prepare('SELECT impressions, conversions, revenue_cents FROM pricing_bandit_arms')
        .first(),
      {
        impressions: 12,
        conversions: 1,
        revenue_cents: 410,
      }
    );
  } finally {
    await runtime.dispose();
  }
});
