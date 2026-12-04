import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activateD1AutoTopUpConsent,
  expireD1AutoTopUpConsent,
} from '../../../server/cloudflare/auto-top-up-settings';

test('atomically consumes only the verified checkout consent and preserves newer or claimed settings', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const migration of ['0005_account_reads', '0040_checkout_auto_top_up']) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${migration}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(stmt => stmt.trim())
          .filter(Boolean)
          .map(stmt => db.prepare(stmt))
      );
    }
    const at = '2026-12-04T01:00:00.000Z';
    await db
      .prepare(
        "INSERT INTO profiles (id, stripe_customer_id, created_at, updated_at) VALUES ('user', 'customer', ?, ?)"
      )
      .bind(at, at)
      .run();
    const consent = (version: string) => ({
      userId: 'user',
      customerId: 'customer',
      consentVersion: version,
      sessionId: `session-${version}`,
    });
    const seed = async (version: string, created: string) => {
      await db
        .prepare(
          `INSERT INTO auto_top_up_checkout_consents
         (user_id, stripe_customer_id, consent_version, checkout_session_id,
           threshold_credits, pack_key, stripe_price_id, consented_at)
         VALUES ('user', 'customer', ?, ?, 3, 'small', 'price_fixture', ?)`
        )
        .bind(version, consent(version).sessionId, created)
        .run();
    };
    await seed('paid', at);
    const contenders = await Promise.all(
      Array.from({ length: 4 }, () => activateD1AutoTopUpConsent(db, consent('paid'), 'pm_1'))
    );
    assert.equal(contenders.filter(Boolean).length, 1);
    assert.deepEqual(
      await db
        .prepare('SELECT COUNT(*) AS count FROM auto_top_up_checkout_consents')
        .first('count'),
      0
    );

    await db
      .prepare("UPDATE auto_top_up_settings SET enabled = 0, failure_reason = 'disabled_by_user'")
      .run();
    await seed('paid', at);
    await seed('older', '2026-12-03T01:00:00.000Z');
    assert.equal(await activateD1AutoTopUpConsent(db, consent('paid'), 'pm_1'), false);
    assert.equal(await activateD1AutoTopUpConsent(db, consent('older'), 'pm_older'), false);
    assert.deepEqual(
      await db.prepare('SELECT enabled, failure_reason FROM auto_top_up_settings').first(),
      {
        enabled: 0,
        failure_reason: 'disabled_by_user',
      }
    );

    await db.prepare("UPDATE auto_top_up_settings SET charge_claim_id = 'attempt'").run();
    await seed('newer', '2026-12-05T01:00:00.000Z');
    await assert.rejects(
      activateD1AutoTopUpConsent(db, consent('newer'), 'pm_2'),
      /unsettled charge/
    );
    assert.equal(
      await db
        .prepare('SELECT consent_version FROM auto_top_up_checkout_consents')
        .first('consent_version'),
      'newer'
    );
    await db.prepare('UPDATE auto_top_up_settings SET charge_claim_id = NULL').run();
    assert.equal(await activateD1AutoTopUpConsent(db, consent('newer'), 'pm_2'), true);

    await seed('expired', '2026-12-06T01:00:00.000Z');
    await expireD1AutoTopUpConsent(db, { ...consent('expired'), customerId: 'other-customer' });
    assert.equal(
      await db
        .prepare('SELECT consent_version FROM auto_top_up_checkout_consents')
        .first('consent_version'),
      'expired'
    );
    await expireD1AutoTopUpConsent(db, consent('expired'));
    assert.equal(
      await db
        .prepare('SELECT COUNT(*) AS count FROM auto_top_up_checkout_consents')
        .first('count'),
      0
    );
    assert.deepEqual(
      await db
        .prepare(
          'SELECT enabled, consent_version, stripe_payment_method_id FROM auto_top_up_settings'
        )
        .first(),
      {
        enabled: 1,
        consent_version: 'newer',
        stripe_payment_method_id: 'pm_2',
      }
    );
  } finally {
    await runtime.dispose();
  }
});
