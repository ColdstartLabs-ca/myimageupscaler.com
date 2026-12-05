import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  incrementEmailProviderUsage,
  readEmailProviderUsage,
} from '../../../server/cloudflare/email-provider-usage';
import { EmailProvider } from '../../../shared/types/provider-adapter.types';

test('email provider usage preserves the month during UTC rollover and guards concurrent increments', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const database = await runtime.getD1Database('APP_DB');
    const sql = await readFile(
      new URL('../../../d1/migrations/0030_email_provider_usage.sql', import.meta.url),
      'utf8'
    );
    await database.batch(
      sql
        .split(';')
        .map(statement => statement.trim())
        .filter(Boolean)
        .map(statement => database.prepare(statement))
    );
    const provider = EmailProvider.BREVO;
    const limits = { dailyRequests: 300, monthlyCredits: 9000 };
    await database
      .prepare(
        "INSERT INTO email_provider_usage (id,provider,date,month,daily_requests,monthly_credits,last_daily_reset) VALUES ('old',?,'2026-11-30','2026-11',300,8999,'2026-11-29T23:00:00.000Z')"
      )
      .bind(provider)
      .run();
    const november = new Date('2026-11-30T00:00:01.000Z');
    const pre = await readEmailProviderUsage(database, provider, november);
    assert.equal(pre.todayRequests, 0);
    assert.equal(pre.monthCredits, 8999);
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        incrementEmailProviderUsage(database, provider, november, limits, 1, 1)
      )
    );
    assert.equal(attempts.filter(result => result.success).length, 1);
    const previous = await readEmailProviderUsage(database, provider, november);
    assert.equal(previous.todayRequests, 1);
    assert.equal(previous.monthCredits, 9000);
    const december = new Date('2026-12-01T00:00:00.000Z');
    assert.equal(
      (await incrementEmailProviderUsage(database, provider, december, limits, 1, 1))
        .monthlyRemaining,
      8999
    );
    assert.equal((await readEmailProviderUsage(database, provider, december)).monthCredits, 1);
    assert.equal(
      (await database.prepare('SELECT count(*) AS count FROM email_provider_usage').first())?.count,
      2
    );
    assert.equal(
      (await incrementEmailProviderUsage(database, provider, december, limits, 300, 1)).error,
      'Daily email limit exceeded'
    );
  } finally {
    await runtime.dispose();
  }
});
