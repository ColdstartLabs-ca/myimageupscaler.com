import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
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
      '0020_cron_job_health',
      '0021_gallery_reads',
      '0044_subscription_retention_measurement',
      '0046_subscription_retention_rollout',
      '0053_billing_analytics_events',
      '0054_browser_fingerprints',
      '0056_provider_health_source',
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
    const retention = {
      id: randomUUID(),
      event_key: 'cancellation:' + subscription.id,
      subscription_id: subscription.id,
      user_id: id,
      event_type: 'cancellation_scheduled',
      variant: 'treatment',
      reason: 'Budget changed',
      current_price_id: 'price_before',
      target_price_id: null,
      current_monthly_cents: 1900,
      target_monthly_cents: null,
      amount_cents: null,
      metadata: { source: 'fixture' },
      occurred_at: at,
    };
    const rollout = { id: true, enabled: true, treatment_percent: 11, updated_at: at };
    const cron = {
      job_key: 'fixture-cron',
      last_success_at: at,
      counts: { processed: 4 },
      updated_at: at,
    };
    for (const [table, row] of [
      ['subscription_retention_events', retention],
      ['subscription_retention_rollout', rollout],
      ['cron_job_health', cron],
    ]) {
      await importAccountSnapshotPage(db, table, [row]);
      await importAccountSnapshotPage(db, table, [row]);
    }
    assert.deepEqual(await db.prepare('SELECT * FROM subscription_retention_events').first(), {
      ...retention,
      metadata: JSON.stringify(retention.metadata),
      occurred_at: expected,
    });
    assert.deepEqual(await db.prepare('SELECT * FROM subscription_retention_rollout').first(), {
      ...rollout,
      id: 1,
      enabled: 1,
      updated_at: expected,
    });
    assert.deepEqual(await db.prepare('SELECT * FROM cron_job_health').first(), {
      ...cron,
      counts: JSON.stringify(cron.counts),
      last_success_at: expected,
      updated_at: expected,
    });
    const provider = {
      provider: 'preview-provider-snapshot',
      status: 'half_open',
      consecutive_failures: 5,
      opened_until: at,
      half_open_since: at,
      last_failure_at: at,
      last_success_at: null,
      last_alerted_at: at,
      updated_at: at,
    };
    const providerEvent = {
      id: 1,
      provider: provider.provider,
      success: false,
      failure_kind: 'billing',
      created_at: at,
    };
    await importAccountSnapshotPage(db, 'provider_health_state', [provider]);
    await importAccountSnapshotPage(db, 'provider_health_events', [providerEvent]);
    await importAccountSnapshotPage(db, 'provider_health_events', [providerEvent]);
    assert.deepEqual(await db.prepare('SELECT * FROM provider_health_state').first(), {
      ...provider,
      opened_until: expected,
      half_open_since: expected,
      last_failure_at: expected,
      last_alerted_at: expected,
      updated_at: expected,
    });
    assert.deepEqual(await db.prepare('SELECT * FROM provider_health_events').first(), {
      ...providerEvent,
      success: 0,
      created_at: expected,
    });

    const fingerprint = { id: randomUUID(), fingerprint_hash: 'synthetic-hash', user_id: id };
    await importAccountSnapshotPage(db, 'browser_fingerprints', [
      { ...fingerprint, created_at: at },
    ]);
    await importAccountSnapshotPage(db, 'browser_fingerprints', [
      { ...fingerprint, created_at: at },
    ]);
    assert.deepEqual(await db.prepare('SELECT * FROM browser_fingerprints').first(), {
      ...fingerprint,
      created_at: expected,
    });

    const billing = {
      event_key: 'purchase_confirmed:pi_fixture:purchase_initial',
      event_name: 'purchase_confirmed',
      source_object_id: 'pi_fixture',
      lifecycle_action: 'purchase_initial',
      user_id: id,
      created_at: at,
    };
    await importAccountSnapshotPage(db, 'billing_analytics_events', [billing]);
    await importAccountSnapshotPage(db, 'billing_analytics_events', [billing]);
    await assert.rejects(
      importAccountSnapshotPage(db, 'billing_analytics_events', [
        { ...billing, event_key: 'another' },
      ])
    );
    assert.deepEqual(await db.prepare('SELECT * FROM billing_analytics_events').first(), {
      ...billing,
      created_at: expected,
    });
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
    const providerDelta = decodeAccountTransaction({
      change: [
        {
          schema: 'public',
          table: 'provider_health_state',
          kind: 'update',
          columnnames: Object.keys(provider),
          columntypes: Object.keys(provider).map(key =>
            key.endsWith('_at') ? 'timestamp with time zone' : 'text'
          ),
          columnvalues: Object.values({
            ...provider,
            status: 'closed',
            half_open_since: null,
            last_success_at: at,
          }),
          oldkeys: { keynames: ['provider'], keyvalues: [provider.provider] },
        },
        {
          schema: 'public',
          table: 'provider_health_events',
          kind: 'delete',
          oldkeys: { keynames: ['id'], keyvalues: [providerEvent.id] },
        },
      ],
    });
    const position = await db
      .prepare("SELECT position FROM migration_checkpoints WHERE source='public.account_state'")
      .first('position');
    const providerBatch = {
      previousPosition: position,
      position: '0/1000',
      changes: providerDelta,
    };
    assert.equal(await applyAccountBatch(db, providerBatch), 'applied');
    assert.equal(await applyAccountBatch(db, providerBatch), 'replayed');
    assert.deepEqual(
      await db
        .prepare('SELECT status,half_open_since,last_success_at FROM provider_health_state')
        .first(),
      {
        status: 'closed',
        half_open_since: null,
        last_success_at: expected,
      }
    );
    assert.equal(await db.prepare('SELECT * FROM provider_health_events').first(), null);

    await db.prepare('DELETE FROM profiles WHERE id = ?').bind(id).run();
    assert.equal(
      await db.prepare('SELECT COUNT(*) AS count FROM browser_fingerprints').first('count'),
      0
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

test('editorial WAL updates preserve omitted TOAST values and require a prior row', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const migration of [
      '0001_webhook_events',
      '0002_migration_checkpoints',
      '0016_account_replication_checkpoint',
      '0025_email_lifecycle',
      '0036_database_retention',
      '0037_three_kings_sitemap',
      '0038_blog_posts',
      '0052_blog_images',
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
    const run = randomUUID();
    const entry = randomUUID();
    const at = '2026-12-04T10:00:00.000000Z';
    const post = {
      id,
      slug: 'fixture-article',
      title: 'Legacy article',
      description: 'Fixture',
      content: 'Long article content\n'.repeat(1800),
      author: 'Editorial',
      category: 'guides',
      tags: ['legacy'],
      featured_image_url: null,
      featured_image_alt: null,
      status: 'published',
      published_at: at,
      reading_time: null,
      seo_title: null,
      seo_description: null,
      created_at: at,
      updated_at: at,
      created_by: 'editor@example.test',
    };
    await importAccountSnapshotPage(db, 'blog_posts', [post]);
    await importAccountSnapshotPage(db, 'blog_posts', [post]);
    await importAccountSnapshotPage(db, 'sync_runs', [
      {
        id: run,
        job_type: 'three_kings_sitemap_refresh',
        started_at: at,
        completed_at: at,
        status: 'completed',
        records_processed: 2,
        records_fixed: 0,
        discrepancies_found: 0,
        error_message: null,
        metadata: { source: 'fixture' },
        created_at: at,
      },
    ]);
    await importAccountSnapshotPage(db, 'three_kings_sitemap_entries', [
      {
        id: entry,
        refresh_run_id: run,
        url: 'https://example.test/fixture-article',
        slug: post.slug,
        title: post.title,
        position: 6.5,
        impressions: 300,
        clicks: 5,
        ctr: 0.017,
        opportunity_score: 52.1,
        position_score: 18,
        impression_score: 10,
        ctr_gap_score: 18,
        query_intent_score: 6.1,
        top_query: null,
        source_property: 'fixture',
        source_range_start: '2026-10-01',
        source_range_end: '2026-11-01',
        source_lag_days: 3,
        last_refreshed_at: at,
        created_at: at,
      },
    ]);

    const image = {
      id: randomUUID(),
      url: 'https://assets.example.test/legacy-image.webp',
      storage_path: '2026/11/legacy-image.webp',
      alt_text: 'Original caption',
      tags: ['legacy', 'comma,inside'],
      description: 'Imported image',
      image_type: 'inline',
      width: 100,
      height: 80,
      prompt: null,
      used_in_posts: [post.slug],
      created_at: at,
    };
    await importAccountSnapshotPage(db, 'blog_images', [image]);
    await importAccountSnapshotPage(db, 'blog_images', [image]);

    const update = (table, id, columns, types, values) => ({
      schema: 'public',
      table,
      kind: 'update',
      columnnames: ['id', ...columns],
      columntypes: ['uuid', ...types],
      columnvalues: [id, ...values],
      oldkeys: { keynames: ['id'], keyvalues: [id] },
    });
    const updatedPost = update(
      'blog_posts',
      id,
      ['title', 'tags'],
      ['text', 'text[]'],
      ['Updated article', String.raw`{tag,"commas,a","quotes\"a","path\\a","NULL",""}`]
    );
    const updatedRun = update('sync_runs', run, ['metadata'], ['jsonb'], ['{"source":"new"}']);
    const updatedEntry = update(
      'three_kings_sitemap_entries',
      entry,
      ['position'],
      ['real'],
      [7.5]
    );
    const updatedImage = update(
      'blog_images',
      image.id,
      ['alt_text', 'used_in_posts'],
      ['text', 'text[]'],
      ['Updated caption', '{fixture-article,second-article}']
    );
    const missing = {
      ...updatedPost,
      columnvalues: [randomUUID(), ...updatedPost.columnvalues.slice(1)],
      oldkeys: undefined,
    };
    const changes = decodeAccountTransaction({
      change: [updatedPost, updatedRun, updatedEntry, updatedImage],
    });
    const batch = { previousPosition: '0/0', position: '0/21', changes };
    await assert.rejects(
      applyAccountBatch(db, {
        ...batch,
        changes: [...changes, ...decodeAccountTransaction({ change: [missing] })],
      })
    );
    assert.equal(await db.prepare('SELECT title FROM blog_posts').first('title'), post.title);
    assert.equal(await applyAccountBatch(db, batch), 'applied');
    assert.equal(await applyAccountBatch(db, batch), 'replayed');
    const stored = await db
      .prepare('SELECT title, content, tags, published_at FROM blog_posts')
      .first();
    assert.deepEqual(stored, {
      title: 'Updated article',
      content: post.content,
      published_at: at,
      tags: JSON.stringify(['tag', 'commas,a', 'quotes"a', 'path\\a', 'NULL', '']),
    });
    assert.equal(
      await db.prepare('SELECT metadata FROM sync_runs').first('metadata'),
      '{"source":"new"}'
    );
    assert.equal(
      await db.prepare('SELECT position FROM three_kings_sitemap_entries').first('position'),
      7.5
    );
    assert.deepEqual(await db.prepare('SELECT * FROM blog_images').first(), {
      ...image,
      alt_text: 'Updated caption',
      tags: JSON.stringify(image.tags),
      used_in_posts: '["fixture-article","second-article"]',
    });
    assert.throws(() =>
      decodeAccountTransaction({
        change: [
          {
            ...updatedPost,
            columnvalues: [id, 'ignored', '{tag,NULL}'],
          },
        ],
      })
    );
  } finally {
    await runtime.dispose();
  }
});

test('replicates updates and deletions using a boolean rollout key', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const migration of [
      '0002_migration_checkpoints',
      '0005_account_reads',
      '0016_account_replication_checkpoint',
      '0040_checkout_auto_top_up',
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
    const at = '2026-12-04T10:00:00.000000Z';
    const source = {
      id: true,
      auto_top_up_enabled: true,
      auto_top_up_percent: 5,
      repeat_purchase_enabled: false,
      repeat_purchase_percent: 0,
      updated_at: at,
    };
    await importAccountSnapshotPage(db, 'repeat_purchase_rollout', [source]);
    await importAccountSnapshotPage(db, 'repeat_purchase_rollout', [source]);
    await assert.rejects(
      importAccountSnapshotPage(db, 'repeat_purchase_rollout', [{ ...source, id: false }])
    );
    await assert.rejects(
      importAccountSnapshotPage(db, 'repeat_purchase_rollout', [
        { ...source, auto_top_up_percent: 15 },
      ])
    );
    const table = 'repeat_purchase_rollout';
    const origin = { schema: 'public', table, oldkeys: { keynames: ['id'], keyvalues: [true] } };
    const changes = decodeAccountTransaction({
      change: [
        {
          ...origin,
          kind: 'update',
          columnnames: ['id', 'auto_top_up_percent'],
          columntypes: ['boolean', 'integer'],
          columnvalues: [true, 15],
        },
      ],
    });
    const initial = await db
      .prepare('SELECT id, auto_top_up_percent FROM repeat_purchase_rollout')
      .first();
    assert.deepEqual(initial, { id: 1, auto_top_up_percent: 5 });
    await applyAccountBatch(db, { previousPosition: '0/0', position: '0/1', changes });
    assert.equal(
      await db
        .prepare('SELECT auto_top_up_percent FROM repeat_purchase_rollout')
        .first('auto_top_up_percent'),
      15
    );
    const deletion = decodeAccountTransaction({ change: [{ ...origin, kind: 'delete' }] });
    await applyAccountBatch(db, { previousPosition: '0/1', position: '0/2', changes: deletion });
    assert.equal(
      await db.prepare('SELECT COUNT(*) AS count FROM repeat_purchase_rollout').first('count'),
      0
    );
  } finally {
    await runtime.dispose();
  }
});

test('WAL updates on any table keep the TOAST columns that wal2json omits', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const migration of [
      '0002_migration_checkpoints',
      '0005_account_reads',
      '0016_account_replication_checkpoint',
      '0019_processing_jobs',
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
    const at = '2026-12-04T03:00:00.000000Z';
    const user_id = randomUUID();
    const job = {
      id: randomUUID(),
      user_id,
      status: 'processing',
      input_image_path: 'in.png',
      output_image_path: null,
      credits_used: 1,
      processing_mode: 'standard',
      settings: { scale: 2, blob: 'x'.repeat(4000) },
      error_message: null,
      created_at: at,
      completed_at: null,
      updated_at: at,
      model_id: null,
      quality_tier: null,
      scale: null,
      effective_resolution: null,
      provider_cost_usd: null,
      credits_charged: null,
    };
    const profile = {
      id: user_id,
      stripe_customer_id: null,
      subscription_status: null,
      subscription_tier: null,
      role: 'user',
      created_at: at,
      updated_at: at,
      signup_country: null,
      region_tier: null,
      is_flagged_freeloader: false,
      engagement_discount_offered_at: null,
      engagement_discount_expires_at: null,
    };
    await importAccountSnapshotPage(db, 'profiles', [profile]);
    await importAccountSnapshotPage(db, 'processing_jobs', [job]);
    const columns = ['id', 'status', 'updated_at'];
    const [change] = decodeAccountTransaction({
      change: [
        {
          schema: 'public',
          table: 'processing_jobs',
          kind: 'update',
          columnnames: columns,
          columnvalues: [job.id, 'completed', '2026-12-04 04:00:00+00'],
          columntypes: ['uuid', 'text', 'timestamp with time zone'],
          oldkeys: { keynames: ['id'], keyvalues: [job.id] },
        },
      ],
    });
    assert.equal(change.kind, 'patch');
    assert.equal(
      await applyAccountBatch(db, { previousPosition: '0/0', position: '0/1', changes: [change] }),
      'applied'
    );
    assert.deepEqual(
      await db
        .prepare("SELECT status, json_extract(settings, '$.scale') AS scale FROM processing_jobs")
        .first(),
      { status: 'completed', scale: 2 }
    );
  } finally {
    await runtime.dispose();
  }
});

test('dispute history survives the snapshot and WAL replication', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const migration of [
      '0002_migration_checkpoints',
      '0005_account_reads',
      '0016_account_replication_checkpoint',
      '0048_dispute_events',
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
    const at = '2026-12-04T03:00:00.000000Z';
    const user_id = randomUUID();
    await importAccountSnapshotPage(db, 'profiles', [
      {
        id: user_id,
        stripe_customer_id: 'cus_dispute',
        subscription_status: 'active',
        subscription_tier: 'pro',
        role: 'user',
        created_at: at,
        updated_at: at,
        signup_country: null,
        region_tier: null,
        is_flagged_freeloader: false,
        engagement_discount_offered_at: null,
        engagement_discount_expires_at: null,
      },
    ]);
    const dispute = {
      id: randomUUID(),
      dispute_id: 'dp_snapshot',
      user_id,
      charge_id: 'ch_snapshot',
      invoice_id: null,
      amount_cents: 1900,
      credits_held: 100,
      status: 'created',
      reason: 'fraudulent',
      evidence_due_at: at,
      created_at: at,
      updated_at: at,
    };
    await importAccountSnapshotPage(db, 'dispute_events', [dispute]);
    assert.deepEqual(await db.prepare('SELECT * FROM dispute_events').first(), dispute);
    const [change] = decodeAccountTransaction({
      change: [
        {
          schema: 'public',
          table: 'dispute_events',
          kind: 'update',
          columnnames: ['id', 'status', 'updated_at'],
          columnvalues: [dispute.id, 'won', '2026-12-04 04:00:00+00'],
          columntypes: ['uuid', 'text', 'timestamp with time zone'],
          oldkeys: { keynames: ['id'], keyvalues: [dispute.id] },
        },
      ],
    });
    await applyAccountBatch(db, { previousPosition: '0/0', position: '0/1', changes: [change] });
    assert.equal(await db.prepare('SELECT status FROM dispute_events').first('status'), 'won');
  } finally {
    await runtime.dispose();
  }
});

test('replaying a subscription cancellation keeps the PostgreSQL retention event over the D1 trigger copy', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    const run = async migration => {
      const sql = await readFile(
        new URL('../../../d1/migrations/' + migration + '.sql', import.meta.url),
        'utf8'
      );
      // Keep each CREATE TRIGGER ... END; body whole.
      const statements = [];
      let pending = '';
      for (const part of sql.split(';')) {
        pending += part + ';';
        if (/\bCREATE\s+TRIGGER\b/i.test(pending) && !/\bEND\s*;$/i.test(pending.trim())) continue;
        if (pending.replace(/;/g, '').trim()) statements.push(pending.trim());
        pending = '';
      }
      await db.batch(statements.map(value => db.prepare(value)));
    };
    const dir = new URL('../../../d1/migrations/', import.meta.url);
    for (const file of (await readdir(dir)).filter(name => name.endsWith('.sql')).sort())
      await run(file.slice(0, -4));
    const at = '2026-12-04T03:00:00.000000Z';
    const user_id = randomUUID();
    const profile = {
      id: user_id,
      stripe_customer_id: 'cus_retention',
      subscription_status: 'active',
      subscription_tier: 'pro',
      role: 'user',
      created_at: at,
      updated_at: at,
      signup_country: null,
      region_tier: null,
      is_flagged_freeloader: false,
      engagement_discount_offered_at: null,
      engagement_discount_expires_at: null,
    };
    const subscription = {
      id: 'sub_retention',
      user_id,
      status: 'active',
      price_id: 'price_a',
      current_period_start: at,
      current_period_end: at,
      cancel_at_period_end: false,
      canceled_at: null,
      created_at: at,
      updated_at: at,
      trial_end: null,
      cancellation_reason: null,
      scheduled_price_id: null,
      scheduled_change_date: null,
      retention_claim_id: null,
      retention_claimed_at: null,
    };
    await importAccountSnapshotPage(db, 'profiles', [profile]);
    await importAccountSnapshotPage(db, 'subscriptions', [subscription]);
    const event = {
      id: randomUUID(),
      event_key: 'cancellation_scheduled:' + subscription.id,
      subscription_id: subscription.id,
      user_id,
      event_type: 'cancellation_scheduled',
      variant: 'holdout',
      reason: 'Budget changed',
      current_price_id: 'price_a',
      target_price_id: null,
      current_monthly_cents: 1900,
      target_monthly_cents: null,
      amount_cents: null,
      metadata: { source: 'postgres' },
      occurred_at: at,
    };
    const changes = [
      {
        table: 'subscriptions',
        kind: 'upsert',
        row: { ...subscription, cancel_at_period_end: true },
      },
      { table: 'subscription_retention_events', kind: 'upsert', row: event },
    ];
    const batch = { previousPosition: '0/0', position: '0/1', changes };
    assert.equal(await applyAccountBatch(db, batch), 'applied');
    assert.deepEqual(
      (await db.prepare('SELECT id, reason FROM subscription_retention_events').all()).results,
      [{ id: event.id, reason: event.reason }]
    );
    // PostgreSQL records no event for an unmeasured subscription, so the D1 trigger copy must not stay.
    const unmeasured = { ...subscription, id: 'sub_unmeasured' };
    await importAccountSnapshotPage(db, 'subscriptions', [unmeasured]);
    await applyAccountBatch(db, {
      previousPosition: '0/1',
      position: '0/2',
      changes: [
        {
          table: 'subscriptions',
          kind: 'upsert',
          row: { ...unmeasured, cancel_at_period_end: true },
        },
      ],
    });
    assert.deepEqual(
      (await db.prepare('SELECT id FROM subscription_retention_events').all()).results,
      [{ id: event.id }]
    );
  } finally {
    await runtime.dispose();
  }
});
