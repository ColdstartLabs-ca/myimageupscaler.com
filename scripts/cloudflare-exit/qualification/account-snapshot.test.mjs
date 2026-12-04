import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  applyAccountBatch,
  decodeAccountTransaction,
  importAccountSnapshotPage,
  readAccountSnapshotPage,
} from '../account-snapshot.mjs';

test('account snapshot preserves roles and scheduled subscription changes and rejects drift atomically', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const migration of [
      '0005_account_reads',
      '0018_free_credit_grant_decisions',
      '0019_processing_jobs',
      '0021_gallery_reads',
    ]) {
      const schema = await readFile(
        new URL('../../../d1/migrations/' + migration + '.sql', import.meta.url),
        'utf8'
      );
      await db.batch(
        schema
          .split(';')
          .map(sql => sql.trim())
          .filter(Boolean)
          .map(sql => db.prepare(sql))
      );
    }
    const id = randomUUID();
    const at = '2026-12-04T03:00:00.012345+01:00';
    const expected = '2026-12-04T02:00:00.012345Z';
    const profile = {
      id,
      stripe_customer_id: 'cus_snapshot',
      subscription_status: 'active',
      subscription_tier: 'pro',
      role: 'admin',
      created_at: at,
      updated_at: at,
      signup_country: 'CA',
      region_tier: 'standard',
      is_flagged_freeloader: false,
      engagement_discount_offered_at: null,
      engagement_discount_expires_at: null,
    };
    const subscription = {
      id: 'sub_snapshot',
      user_id: id,
      status: 'active',
      price_id: 'price_before',
      current_period_start: at,
      current_period_end: at,
      cancel_at_period_end: true,
      canceled_at: null,
      created_at: at,
      updated_at: at,
      trial_end: null,
      cancellation_reason: null,
      scheduled_price_id: 'price_after',
      scheduled_change_date: at,
      retention_claim_id: randomUUID(),
      retention_claimed_at: at,
    };
    await assert.rejects(importAccountSnapshotPage(db, 'subscriptions', [subscription]));
    await importAccountSnapshotPage(db, 'profiles', [profile]);
    await importAccountSnapshotPage(db, 'subscriptions', [subscription]);
    const grant = {
      id: randomUUID(),
      user_id: id,
      identity_hash: 'a'.repeat(64),
      network_hash: 'b'.repeat(64),
      created_at: at,
      granted_credits: 0,
      decision_reason: 'network_limit',
      policy_version: 'v1',
    };
    const job = {
      id: randomUUID(),
      user_id: id,
      status: 'completed',
      input_image_path: 'inline://redacted',
      output_image_path: null,
      credits_used: 1,
      processing_mode: 'standard',
      settings: { attempts: [{ modelId: 'real-esrgan' }] },
      error_message: null,
      created_at: at,
      updated_at: at,
      completed_at: at,
      model_id: 'real-esrgan',
      quality_tier: 'quick',
      scale: 2,
      effective_resolution: null,
      provider_cost_usd: 0.0017,
      credits_charged: 1,
    };
    await importAccountSnapshotPage(db, 'processing_jobs', [job]);
    await importAccountSnapshotPage(db, 'processing_jobs', [job]);
    assert.deepEqual(await db.prepare('SELECT * FROM processing_jobs').first(), {
      ...job,
      settings: JSON.stringify(job.settings),
      created_at: expected,
      updated_at: expected,
      completed_at: expected,
    });
    await importAccountSnapshotPage(db, 'free_credit_grants', [grant]);
    await importAccountSnapshotPage(db, 'free_credit_grants', [grant]);
    assert.deepEqual(await db.prepare('SELECT * FROM free_credit_grants').first(), {
      ...grant,
      created_at: expected,
    });
    await assert.rejects(
      importAccountSnapshotPage(db, 'free_credit_grants', [
        { ...grant, id: randomUUID(), granted_credits: 5 },
      ])
    );
    await importAccountSnapshotPage(db, 'profiles', [profile]);
    await importAccountSnapshotPage(db, 'subscriptions', [subscription]);
    await assert.rejects(
      importAccountSnapshotPage(db, 'subscriptions', [
        { ...subscription, id: 'sub_should_rollback' },
        { ...subscription, scheduled_price_id: 'price_drift' },
      ])
    );
    const { results: profiles } = await db.prepare('SELECT * FROM profiles').all();
    const { results: subscriptions } = await db.prepare('SELECT * FROM subscriptions').all();
    assert.deepEqual(profiles, [
      { ...profile, is_flagged_freeloader: 0, created_at: expected, updated_at: expected },
    ]);
    assert.deepEqual(subscriptions, [
      {
        ...subscription,
        cancel_at_period_end: 1,
        created_at: expected,
        updated_at: expected,
        current_period_start: expected,
        current_period_end: expected,
        scheduled_change_date: expected,
        retention_claimed_at: expected,
      },
    ]);

    const image = {
      id: randomUUID(),
      user_id: id,
      storage_path: id + '/fixture.webp',
      storage_backend: 'r2',
      original_filename: 'fixture.webp',
      file_size_bytes: 83214,
      width: 1200,
      height: 810,
      model_used: 'real-esrgan',
      processing_mode: 'upscale',
      created_at: at,
    };
    const sha = 'a'.repeat(64);
    const backup = {
      image_id: image.id,
      user_id: id,
      storage_path: image.storage_path,
      saved_row: image,
      sha256: sha,
      size_bytes: image.file_size_bytes,
      source_etag: '"source"',
      archive_key: `archive/gallery/${image.id}/${sha}`,
      archive_etag: '"archive"',
      backup_run_id: 'synthetic',
      manifest_sha256: 'b'.repeat(64),
      local_verified_at: at,
      remote_verified_at: at,
      registered_at: at,
      state: 'ready',
      attempt_id: null,
      started_at: null,
      completed_at: null,
    };
    const reader = {
      async query(sql, values) {
        assert.match(sql, /OR image_id > \$1/);
        assert.match(sql, /ORDER BY image_id LIMIT/);
        assert.deepEqual(values, [image.id]);
        return { rows: [] };
      },
    };
    assert.deepEqual(await readAccountSnapshotPage(reader, 'gallery_expiry_backups', image.id), []);
    await importAccountSnapshotPage(db, 'saved_images', [image]);
    await importAccountSnapshotPage(db, 'gallery_expiry_backups', [backup]);
    await importAccountSnapshotPage(db, 'gallery_expiry_backups', [backup]);
    assert.equal(
      await db.prepare('SELECT archive_key FROM gallery_expiry_backups').first('archive_key'),
      backup.archive_key
    );
    await assert.rejects(
      importAccountSnapshotPage(db, 'gallery_expiry_backups', [
        { ...backup, archive_key: 'archive/gallery/incorrect' },
      ])
    );

    await db
      .prepare(
        'CREATE TABLE migration_checkpoints (source TEXT PRIMARY KEY, position TEXT, batch_digest TEXT)'
      )
      .run();
    await db
      .prepare("INSERT INTO migration_checkpoints VALUES ('public.account_state', '0/0', NULL)")
      .run();
    const changes = decodeAccountTransaction({
      change: [
        {
          schema: 'public',
          table: 'profiles',
          kind: 'update',
          columnnames: [...Object.keys(profile), 'signup_ip'],
          columnvalues: [
            ...Object.values({
              ...profile,
              role: 'user',
              updated_at: '2026-12-04 02:00:00.123456+00',
            }),
            'ignored',
          ],
          columntypes: Object.keys(profile).map(column =>
            column.endsWith('_at') ? 'timestamp with time zone' : 'text'
          ),
          oldkeys: { keynames: ['id'], keyvalues: [id] },
        },
        {
          schema: 'public',
          table: 'processing_jobs',
          kind: 'update',
          columnnames: Object.keys(job),
          columnvalues: Object.values({ ...job, settings: '{"source":"postgres"}' }),
          columntypes: Object.keys(job).map(column => (column === 'settings' ? 'jsonb' : 'text')),
          oldkeys: { keynames: ['id'], keyvalues: [job.id] },
        },
        {
          schema: 'public',
          table: 'subscriptions',
          kind: 'delete',
          oldkeys: { keynames: ['id'], keyvalues: [subscription.id] },
        },
      ],
    });
    changes.push(
      ...decodeAccountTransaction({
        change: [
          {
            schema: 'public',
            table: 'saved_images',
            kind: 'delete',
            oldkeys: { keynames: ['id'], keyvalues: [image.id] },
          },
          {
            schema: 'public',
            table: 'gallery_expiry_backups',
            kind: 'update',
            columnnames: Object.keys(backup),
            columnvalues: Object.values({
              ...backup,
              saved_row: JSON.stringify(image),
              state: 'completed',
            }),
            columntypes: Object.keys(backup).map(key => (key === 'saved_row' ? 'jsonb' : 'text')),
            oldkeys: { keynames: ['image_id'], keyvalues: [image.id] },
          },
        ],
      })
    );
    assert.equal(Object.hasOwn(changes[0].row, 'signup_ip'), false);
    const batch = { previousPosition: '0/0', position: '0/C0', changes };
    assert.equal(await applyAccountBatch(db, batch), 'applied');
    assert.equal(await applyAccountBatch(db, batch), 'replayed');
    assert.equal(await db.prepare('SELECT role FROM profiles').first('role'), 'user');
    assert.equal(
      await db.prepare('SELECT updated_at FROM profiles').first('updated_at'),
      '2026-12-04T02:00:00.123456Z'
    );
    assert.equal(await db.prepare('SELECT count(*) AS n FROM subscriptions').first('n'), 0);
    assert.equal(await db.prepare('SELECT count(*) AS n FROM saved_images').first('n'), 0);
    assert.equal(
      await db.prepare('SELECT state FROM gallery_expiry_backups').first('state'),
      'completed'
    );
    assert.equal(
      await db
        .prepare("SELECT json_extract(settings, '$.source') AS source FROM processing_jobs")
        .first('source'),
      'postgres'
    );
  } finally {
    await runtime.dispose();
  }
});
