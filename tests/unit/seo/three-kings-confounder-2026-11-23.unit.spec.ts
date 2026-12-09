import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const tkm = require('../../../.claude/skills/three-kings-manager/scripts/tkm.cjs');
const ledger = JSON.parse(readFileSync('docs/SEO/maintenance/three-kings-ledger.json', 'utf8'));
const backlog = readFileSync('docs/SEO/maintenance/gsc-request-indexing-backlog.md', 'utf8');
const entry = ledger.entries.find(
  (e: { url: string }) => e.url === '/blog/tiktok-profile-picture-ideas'
);

describe('2026-11-23 concurrent TikTok overwrite quarantine', () => {
  it('preserves the original experiment but excludes its contaminated measurement', () => {
    expect(entry.rung).toBe(2);
    expect(entry.lastEdit).toBe('2026-11-09');
    expect(entry.history).toHaveLength(2);
    const h = entry.history[1];
    expect(h.date).toBe('2026-11-09');
    expect(h.outcome).toBeNull();
    expect(h.liveVerification.sha256).toBe(
      'e2746a9f380b3eb77c089a135a21758a702a6e6e1751954feef1c527274c35e1'
    );
    expect(h.backup.schema).toBe('backups/backup_2026-11-09_09-17-02.schema.sql.gz');
    expect(h.measurementInvalidation).toMatchObject({
      status: 'confounded',
      detectedOn: '2026-11-23',
      observedApiUpdatedAt: '2026-11-22T00:12:23.939533+00:00',
      observedDescriptionSHA256: '83b96e6819d3e4347593db69260ab841e2b99937d70920438cb9e698931a8ba3',
      observedBodySHA256: '4b4881d625aa109ed54d60b91168b666d0d7e612f1fd7e2cac45caa7b4d91113',
      earliestDiagnosticReview: '2026-12-11',
    });
    const v = tkm.classify(
      entry,
      {
        current: { clicks: 3, impressions: 2366, position: 8 },
        prior: { clicks: 9, impressions: 2400, position: 8 },
      },
      '2026-12-20'
    );
    expect(v.verdict).toBe('GATED');
    expect(v.reason).toContain('confounded');
  });

  it('annotates the current checked row with successful post-overwrite crawl evidence, not a new request', () => {
    const rows = backlog
      .split('\n')
      .filter(
        line =>
          line.startsWith('- [') &&
          line.includes('`https://myimageupscaler.com/blog/tiktok-profile-picture-ideas`')
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^- \[x\]/);
    expect(rows[0]).toContain('Concurrent overwrite detected 2026-11-23');
    expect(rows[0]).toContain('2026-11-22T00:12:23.939533+00:00');
    expect(rows[0]).toContain('2026-11-23T10:41:38Z');
    expect(rows[0]).toContain('Submitted and indexed');
    expect(rows[0]).toContain('no new manual request');
    expect(rows[0]).toContain('2026-11-27');
    expect(rows[0]).toContain('2026-12-11');
  });

  it('keeps the independent Topaz window and records its qualifying crawl without resubmitting', () => {
    const topaz = ledger.entries.find(
      (e: { url: string }) => e.url === '/blog/topaz-labs-free-trial'
    );
    expect(topaz.lastEdit).toBe('2026-11-19');
    const experiment = topaz.history.find(
      (h: { dbEditDate?: string }) => h.dbEditDate === '2026-11-16'
    );
    expect(experiment.date).toBe('2026-11-19');
    expect(experiment.rung).toBe(3);
    expect(experiment.backup.schema).toBe('backups/backup_2026-11-16_09-18-37.schema.sql.gz');
    if (experiment.outcome) {
      expect(experiment.outcome.measuredThrough >= '2026-12-03').toBe(true);
      expect(['WIN', 'FLAT', 'LOSS']).toContain(experiment.outcome.verdict);
    } else {
      expect(experiment.outcome).toBeNull();
    }
    const rows = backlog
      .split('\n')
      .filter(
        line =>
          line.startsWith('- [') &&
          line.includes('`https://myimageupscaler.com/blog/topaz-labs-free-trial`')
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('Requested 2026-11-22');
    expect(rows[0]).toContain('2026-11-19T20:01:39Z');
    expect(rows[0]).toContain('2026-12-07');
  });
});
