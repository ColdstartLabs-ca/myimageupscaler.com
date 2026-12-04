import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  captureRecoveryIntent,
  expireD1RecoveryIntents,
  readActiveD1RecoveryIntents,
} from '../../../server/cloudflare/revenue-recovery-intents';

test('recovery capture verifies consent and identity and keeps one intent per owner and audience', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const database = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0005_account_reads',
      '0012_native_auth',
      '0025_email_lifecycle',
      '0027_revenue_recovery_intents',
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
    for (const owner of ['verified', 'unverified', 'withdrew']) {
      const createdAt = now.toISOString();
      await database.batch([
        database
          .prepare('INSERT INTO profiles (id, created_at, updated_at) VALUES (?, ?, ?)')
          .bind(owner, createdAt, createdAt),
        database
          .prepare(
            'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(
            owner,
            owner,
            owner + '@example.test',
            owner === 'unverified' ? 0 : 1,
            createdAt,
            createdAt
          ),
        database
          .prepare(
            'INSERT INTO email_preferences (user_id, marketing_emails, created_at, updated_at) VALUES (?, ?, ?, ?)'
          )
          .bind(owner, owner === 'withdrew' ? 0 : 1, createdAt, createdAt),
      ]);
    }

    const input = {
      userId: 'verified',
      audienceKey: 'checkout_abandoner',
      source: 'first_party_event',
      sourceSurface: 'analytics_event',
      expiresAt: '2026-12-11T09:00:00.000Z',
      identityVerifiedAt: now.toISOString(),
      consentBasis: 'email_preferences.marketing_emails' as const,
      sourceId: 'session-original',
      priceId: 'price_fixture',
      context: { event_name: 'checkout_opened' },
    };
    assert.equal(
      await captureRecoveryIntent(database, { ...input, userId: 'unverified' }, now),
      false
    );
    assert.equal(
      await captureRecoveryIntent(database, { ...input, userId: 'withdrew' }, now),
      false
    );
    assert.equal(
      await captureRecoveryIntent(database, { ...input, userId: 'missing' }, now),
      false
    );
    const admitted = await Promise.all(
      Array.from({ length: 4 }, () => captureRecoveryIntent(database, input, now))
    );
    assert.deepEqual(admitted, [true, true, true, true]);
    const later = new Date(now.getTime() + 60_000);
    assert.equal(
      await captureRecoveryIntent(
        database,
        {
          ...input,
          sourceId: 'session-next',
          priceId: undefined,
          identityVerifiedAt: later.toISOString(),
        },
        later
      ),
      true
    );
    const saved = await database
      .prepare(
        `SELECT user_id, source_id, price_id, first_seen_at, last_seen_at,
      identity_verified_at, consent_basis FROM revenue_recovery_intents`
      )
      .all();
    assert.deepEqual(saved.results, [
      {
        user_id: 'verified',
        source_id: 'session-next',
        price_id: 'price_fixture',
        first_seen_at: now.toISOString(),
        last_seen_at: later.toISOString(),
        identity_verified_at: later.toISOString(),
        consent_basis: 'email_preferences.marketing_emails',
      },
    ]);
    assert.equal(
      (await readActiveD1RecoveryIntents(database, ['checkout_abandoner'], later, 100)).length,
      1
    );
    assert.equal(
      (await readActiveD1RecoveryIntents(database, ['upgrade_click_no_purchase'], later, 100))
        .length,
      0
    );
    const afterExpiry = new Date('2026-12-11T09:00:00.001Z');
    assert.equal(
      (await readActiveD1RecoveryIntents(database, ['checkout_abandoner'], afterExpiry, 100))
        .length,
      0
    );
    await expireD1RecoveryIntents(database, afterExpiry);
    assert.deepEqual(
      await database.prepare('SELECT status, context FROM revenue_recovery_intents').first(),
      { status: 'expired', context: '{}' }
    );
  } finally {
    await runtime.dispose();
  }
});
