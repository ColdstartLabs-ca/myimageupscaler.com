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

test('email snapshot imports preferences, recovery intent, queue lineage, and revokes consent through WAL', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const name of [
      '0005_account_reads',
      '0002_migration_checkpoints',
      '0016_account_replication_checkpoint',
      '0025_email_lifecycle',
      '0026_email_delivery_attempt',
      '0027_revenue_recovery_intents',
      '0030_email_provider_usage',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${name}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(statement => statement.trim())
          .filter(Boolean)
          .map(statement => db.prepare(statement))
      );
    }
    const user = randomUUID();
    const campaign = randomUUID();
    const queue = randomUUID();
    const now = '2026-12-04T11:00:00.012345+01:00';
    const created = '2026-12-04T10:00:00.012345Z';
    await db
      .prepare('INSERT INTO profiles (id, created_at, updated_at) VALUES (?, ?, ?)')
      .bind(user, created, created)
      .run();
    const preferences = {
      user_id: user,
      marketing_emails: true,
      product_updates: false,
      low_credit_alerts: true,
      created_at: now,
      updated_at: now,
    };
    await importAccountSnapshotPage(db, 'email_preferences', [preferences]);
    await importAccountSnapshotPage(db, 'email_lifecycle_campaigns', [
      {
        id: campaign,
        key: 'campaign',
        name: 'Campaign',
        category: 'fixture',
        template_name: 'welcome',
        email_type: 'marketing',
        preference_key: 'marketing_emails',
        enabled: true,
        cooldown_days: 7,
        sort_priority: 0,
        priority: 'education',
        created_at: now,
        updated_at: now,
      },
    ]);
    const run = randomUUID();
    await importAccountSnapshotPage(db, 'email_queue_pruning_runs', [
      {
        id: run,
        policy_version: 'v1',
        mode: 'applied',
        queue_snapshot_at: now,
        candidate_count: 1,
        candidate_checksum: 'synthetic',
        summary_by_decision: { keep_high: 1 },
        summary_by_reason: {},
        summary_by_campaign: { campaign: 1 },
        summary_by_country: {},
        summary_by_band: { high: 1 },
        created_at: now,
        applied_at: now,
        rolled_back_at: null,
      },
    ]);
    const queued = {
      id: queue,
      campaign_key: 'campaign',
      user_id: user,
      recipient_email: 'fixture@example.test',
      scheduled_for: now,
      status: 'pending',
      reason: null,
      template_data: { firstName: 'Fixture' },
      metadata: {},
      sent_at: null,
      created_at: now,
      updated_at: now,
      subscription_id: null,
      processing_claim_id: null,
      processing_claimed_at: null,
      recipient_value_score: 25,
      recipient_value_band: 'high',
      recipient_value_decision: 'keep_high',
      recipient_value_reasons: ['fixture'],
      recipient_value_policy_version: 'v1',
      recipient_value_classified_at: now,
      recipient_value_run_id: run,
      recipient_value_holdout_released_at: null,
    };
    await importAccountSnapshotPage(db, 'email_lifecycle_queue', [queued]);
    await importAccountSnapshotPage(db, 'email_lifecycle_queue', [queued]);
    assert.equal(
      await db.prepare('SELECT scheduled_for FROM email_lifecycle_queue').first('scheduled_for'),
      created
    );
    const event = randomUUID();
    await importAccountSnapshotPage(db, 'email_lifecycle_events', [
      {
        id: event,
        queue_id: queue,
        user_id: user,
        event_type: 'queued',
        campaign_key: 'campaign',
        metadata: { from: 'fixture' },
        occurred_at: now,
      },
    ]);
    await importAccountSnapshotPage(db, 'email_logs', [
      {
        id: randomUUID(),
        user_id: user,
        email_type: 'marketing',
        template_name: 'welcome',
        recipient_email: 'fixture@example.test',
        status: 'failed',
        provider_response: { classification: 'invalid_recipient' },
        sent_at: now,
      },
    ]);
    await importAccountSnapshotPage(db, 'email_queue_pruning_run_items', [
      {
        id: randomUUID(),
        run_id: run,
        queue_id: queue,
        queue_updated_at: now,
        recipient_value_score: 25,
        recipient_value_band: 'high',
        recipient_value_decision: 'keep_high',
        recipient_value_reasons: ['fixture'],
        recipient_value_policy_version: 'v1',
        created_at: now,
      },
    ]);
    assert.equal(
      await db
        .prepare('SELECT queue_id FROM email_lifecycle_events WHERE id = ?')
        .bind(event)
        .first('queue_id'),
      queue
    );
    assert.equal(
      await db
        .prepare(
          "SELECT json_extract(provider_response, '$.classification') AS value FROM email_logs"
        )
        .first('value'),
      'invalid_recipient'
    );
    assert.equal(
      await db.prepare('SELECT run_id FROM email_queue_pruning_run_items').first('run_id'),
      run
    );
    const intent = {
      id: randomUUID(),
      user_id: user,
      audience_key: 'checkout_abandoner',
      source: 'checkout_session',
      source_id: 'cs_test_snapshot',
      price_id: null,
      purchase_type: 'credit_pack',
      selected_key: 'small',
      trigger: null,
      pricing_region: null,
      credits_remaining: 0,
      free_usage_count: 2,
      context: { context_source: 'fixture' },
      status: 'active',
      first_seen_at: now,
      last_seen_at: now,
      queued_at: null,
      converted_at: null,
      created_at: now,
      updated_at: now,
      identity_verified_at: now,
      consent_basis: 'email_preferences.marketing_emails',
      source_surface: 'checkout_session',
      expires_at: '2026-12-11T11:00:00.012345+01:00',
    };
    await importAccountSnapshotPage(db, 'revenue_recovery_intents', [intent]);
    assert.deepEqual(
      await db
        .prepare(
          `SELECT user_id, status, identity_verified_at, expires_at, consent_basis,
                         json_extract(context, '$.context_source') AS source
                  FROM revenue_recovery_intents WHERE id = ?`
        )
        .bind(intent.id)
        .first(),
      {
        user_id: user,
        status: 'active',
        identity_verified_at: created,
        expires_at: '2026-12-11T10:00:00.012345Z',
        consent_basis: 'email_preferences.marketing_emails',
        source: 'fixture',
      }
    );
    const providerUsage = {
      id: randomUUID(),
      provider: 'brevo',
      date: '2026-12-04',
      month: '2026-12',
      daily_requests: 12,
      monthly_credits: 70,
      last_daily_reset: now,
      last_monthly_reset: null,
      created_at: now,
      updated_at: now,
    };
    await importAccountSnapshotPage(db, 'email_provider_usage', [providerUsage]);
    await importAccountSnapshotPage(db, 'email_provider_usage', [providerUsage]);
    await assert.rejects(
      importAccountSnapshotPage(db, 'email_provider_usage', [
        { ...providerUsage, monthly_credits: 71 },
      ])
    );
    const optOut = { ...preferences, marketing_emails: false };
    const changes = decodeAccountTransaction({
      change: [
        {
          schema: 'public',
          table: 'email_preferences',
          kind: 'update',
          columnnames: Object.keys(optOut),
          columnvalues: Object.values(optOut),
          columntypes: [
            'uuid',
            'boolean',
            'boolean',
            'boolean',
            'timestamp with time zone',
            'timestamp with time zone',
          ],
          oldkeys: { keynames: ['user_id'], keyvalues: [user] },
        },
      ],
    });
    const updatedUsage = { ...providerUsage, daily_requests: 13, monthly_credits: 71 };
    changes.push(
      ...decodeAccountTransaction({
        change: [
          {
            schema: 'public',
            table: 'email_provider_usage',
            kind: 'update',
            columnnames: Object.keys(updatedUsage),
            columnvalues: Object.values(updatedUsage),
            columntypes: [
              'uuid',
              'text',
              'date',
              'text',
              'integer',
              'integer',
              'timestamp with time zone',
              'timestamp with time zone',
              'timestamp with time zone',
              'timestamp with time zone',
            ],
            oldkeys: { keynames: ['id'], keyvalues: [providerUsage.id] },
          },
        ],
      })
    );
    const input = { previousPosition: '0/0', position: '0/11', changes };
    assert.equal(await applyAccountBatch(db, input), 'applied');
    assert.equal(await applyAccountBatch(db, input), 'replayed');
    assert.equal(
      await db.prepare('SELECT marketing_emails FROM email_preferences').first('marketing_emails'),
      0
    );
    assert.deepEqual(
      await db
        .prepare(
          'SELECT month, daily_requests, monthly_credits, last_daily_reset FROM email_provider_usage'
        )
        .first(),
      { month: '2026-12', daily_requests: 13, monthly_credits: 71, last_daily_reset: created }
    );
  } finally {
    await runtime.dispose();
  }
});
