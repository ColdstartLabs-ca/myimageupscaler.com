import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const backlog = fs.readFileSync(
  path.resolve(process.cwd(), 'docs/SEO/maintenance/gsc-request-indexing-backlog.md'),
  'utf8'
);
const rows = backlog.split('\n').filter(line => /^- \[[ x]\] `https:\/\//.test(line));
const rowFor = (slug: string) =>
  rows.filter(line => line.includes(`\`https://myimageupscaler.com/blog/${slug}\``));

describe('indexing backlog state', () => {
  it('keeps one checkbox row per URL across pending and completed groups', () => {
    const urls = rows.map(line => line.match(/`(https:\/\/[^`]+)`/)![1]);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('queues the November 30 format-guide repair once, only after normal public exposure', () => {
    const matches = rowFor('best-high-resolution-image-format');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatch(/^- \[ \]/);
    expect(matches[0]).toContain('2026-11-30T17:37:01.552252+00:00');
    expect(matches[0]).toContain(
      '51f89430a0fc96c983df0f67d8536ee97b82d3dd4c77edfd192531959dd6c25c'
    );
    expect(matches[0]).toContain('old body href 0 / direct followed owner link 1');
    expect(matches[0]).toContain('2026-11-26T10:14:36Z');
    expect(matches[0]).toContain('not a manual request');
    expect(matches[0]).toContain('2026-12-03');
    expect(matches[0]).toContain('2026-12-18');
    expect(matches[0]).toContain('Inspection follow-up 2026-12-03');
    expect(matches[0]).toContain('crawl still predates the Nov 30 write');
    expect(matches[0]).toContain('no new manual request');
  });

  it('API-resolves the December 3 batch revamp only from a successful post-write crawl', () => {
    const matches = rowFor('best-batch-photo-editing-software');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatch(/^- \[x\]/);
    expect(matches[0]).toContain('API-resolved 2026-12-07, not a manual request');
    expect(matches[0]).toContain('2026-12-03T20:10:54.285732Z');
    expect(matches[0]).toContain('2026-12-03T21:43:10Z');
    expect(matches[0]).toContain('Submitted and indexed');
    expect(matches[0]).toContain('indexing allowed');
    expect(matches[0]).toContain('matching Google/user canonicals');
    expect(matches[0]).toContain('page fetch successful');
    expect(matches[0]).toContain('Measure from Dec 4');
  });

  it('records the accepted October 12 UI requests without duplicating earlier requests', () => {
    for (const slug of [
      'best-free-ai-image-upscaler-2026-tested-compared',
      'how-to-clear-up-a-photo',
    ]) {
      const matches = rowFor(slug);
      expect(matches, slug).toHaveLength(1);
      expect(matches[0], slug).toMatch(/^- \[x\]/);
      expect(matches[0], slug).toContain('indexing requested 2026-10-12');
      expect(matches[0], slug).toContain('confirmed "URL was added to a priority crawl queue"');
    }
  });

  it('closes the November 23 clear-photo hold only after public exposure, with one post-deploy request', () => {
    const matches = rowFor('how-to-clear-up-a-photo');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatch(/^- \[x\]/);
    expect(matches[0]).toContain('Manual request 2026-11-28 after deploy `23bafca4`');
    expect(matches[0]).toContain('HOLD lifted');
    expect(matches[0]).toContain('old href gone');
    expect(matches[0]).toContain('Reopened 2026-11-23');
    expect(matches[0]).toContain('2026-11-23T17:38:36.31237+00:00');
    expect(matches[0]).toContain(
      '74f48ab47d6508a2eef308d9e8b08a57479af698a1634543960449643118aafe'
    );
    expect(matches[0]).toContain('HOLD measurement and indexing');
    expect(matches[0]).toContain('2026-11-19T01:31:43Z');
    expect(matches[0]).toContain('2026-11-26');
  });

  it('resolves only the November 2 verified post-change crawls without inventing UI requests', () => {
    for (const [slug, crawl] of [
      ['best-ai-upscaler', '2026-11-01T12:58:39Z'],
      ['what-resolution-for-print', '2026-10-27T16:07:15Z'],
    ]) {
      const matches = rowFor(slug);
      expect(matches, slug).toHaveLength(1);
      expect(matches[0], slug).toMatch(/^- \[x\]/);
      expect(matches[0], slug).toContain('API-resolved 2026-11-02, not a manual request');
      expect(matches[0], slug).toContain('Submitted and indexed');
      expect(matches[0], slug).toContain('indexing allowed');
      expect(matches[0], slug).toContain('matching Google/user canonicals');
      expect(matches[0], slug).toContain(crawl);
      expect(matches[0], slug).toContain('2026-10-26');
      expect(matches[0], slug).toContain('2026-11-13');
    }
  });

  it.each([
    ['text-image-enhancer', '2026-11-04T11:13:45Z', '2026-10-29', '2026-11-16'],
    ['how-to-upscale-youtube-thumbnails', '2026-11-03T09:37:41Z', '2026-10-26', '2026-11-13'],
  ])(
    'resolves the November 5 post-change crawl for %s without resetting its experiment',
    (slug, crawl, changedOn, reviewOn) => {
      const matches = rowFor(slug);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatch(/^- \[x\]/);
      expect(matches[0]).toContain('API-resolved 2026-11-05, not a manual request');
      expect(matches[0]).toContain('Submitted and indexed');
      expect(matches[0]).toContain('indexing allowed');
      expect(matches[0]).toContain('matching Google/user canonicals');
      expect(matches[0]).toContain(crawl);
      expect(matches[0]).toContain(changedOn);
      expect(matches[0]).toContain(reviewOn);
      expect(matches[0]).not.toContain('indexing requested 2026-11-05');
      const ledger = JSON.parse(
        fs.readFileSync('docs/SEO/maintenance/three-kings-ledger.json', 'utf8')
      );
      const entry = ledger.entries.find((item: { url: string }) => item.url === `/blog/${slug}`);
      expect(entry.lastEdit).toBe(changedOn);
      expect(entry.history.at(-1).date).toBe(changedOn);
      const experiment = entry.history.at(-1);
      if (experiment.outcome) {
        expect(experiment.outcome.measuredThrough >= changedOn).toBe(true);
        expect(['WIN', 'FLAT', 'LOSS']).toContain(experiment.outcome.verdict);
      } else {
        expect(experiment.outcome).toBeNull();
      }
    }
  );

  it('records closed flagship and software windows without restarting either ladder', () => {
    const ledger = JSON.parse(
      fs.readFileSync('docs/SEO/maintenance/three-kings-ledger.json', 'utf8')
    );
    for (const [url, date, verdict, measuredThrough, adjRatio] of [
      [
        '/blog/best-free-ai-image-upscaler-2026-tested-compared',
        '2026-10-13',
        'FLAT',
        '2026-10-27',
        0.93,
      ],
      ['/blog/best-image-upscaler', '2026-10-15', 'WIN', '2026-10-29', 1.38],
    ]) {
      const entry = ledger.entries.find((item: { url: string }) => item.url === url);
      const edit = entry.history.find((item: { date: string }) => item.date === date);
      expect(edit.outcome).toMatchObject({ verdict, measuredThrough, adjRatio });
      expect(edit.rung).toBe(3);
      expect(edit.previousValue).toBeTruthy();
    }
  });

  it('does not submit best-image while its final public copy remains pending', () => {
    const ledger = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), 'docs/SEO/maintenance/three-kings-ledger.json'),
        'utf8'
      )
    );
    const entry = ledger.entries.find(
      (item: { url: string }) => item.url === '/blog/best-image-upscaler'
    );
    if (entry.history.at(-1).liveVerification.status === 'pending') {
      const matches = rowFor('best-image-upscaler');
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatch(/^- \[ \]/);
      expect(matches[0]).toContain('HOLD measurement and indexing');
    }
  });
});
