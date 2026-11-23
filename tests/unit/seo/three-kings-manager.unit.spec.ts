import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

const require = createRequire(import.meta.url);
const tkm = require(
  path.resolve(process.cwd(), '.claude/skills/three-kings-manager/scripts/tkm.cjs')
) as {
  classify: (
    entry: unknown,
    metrics: unknown,
    today: string
  ) => { verdict: string; reason: string; nextRung: number | null };
  judgeEdits: (
    entry: { history: Array<Record<string, unknown>> },
    rows: unknown[],
    dataEnd: string,
    siteRows?: unknown[]
  ) => { judged: number; latestOutcome: string | null };
  windowClose: (date: string, days?: number) => string;
  cmdRecordEdit: (args: Record<string, string>) => void;
  cmdRecordRevert: (args: Record<string, string>) => void;
  isActionableRegression: (latest: Record<string, unknown> | undefined) => boolean;
  RUNG_FIELDS: Record<number, string>;
  WINDOW_DAYS: number;
};

const mkRows = (spec: Array<[string, number, number, number]>) =>
  spec.map(([date, clicks, impressions, position]) => ({
    keys: [date, '/blog/x'],
    clicks,
    impressions,
    position,
  }));

const baseEntry = { url: '/blog/x', rung: 1, lastEdit: '2026-08-01', history: [], windowDays: 14 };

const healthyCurrent = { impressions: 8000, clicks: 120, position: 7.2 };
const healthyPrior = { impressions: 8000, clicks: 120, position: 7.0 };

describe('three-kings-manager window math', () => {
  it('closes the 14-day verdict window the day after 14 elapsed days', () => {
    expect(tkm.windowClose('2026-08-17')).toBe('2026-08-31');
  });

  it('window close is exclusive: the window is still open on day 13', () => {
    expect(tkm.windowClose('2026-08-17', 14) > '2026-08-30').toBe(true);
  });
});

describe('three-kings-manager classify gates', () => {
  it('HOLDs while the verdict window is open', () => {
    const v = tkm.classify(
      baseEntry,
      { current: healthyCurrent, prior: healthyPrior },
      '2026-08-14'
    );
    expect(v.verdict).toBe('HOLD');
    expect(v.reason).toContain('2026-08-15');
  });

  it('EDIT_NOW with next rung after the window closes', () => {
    const v = tkm.classify(
      baseEntry,
      { current: healthyCurrent, prior: healthyPrior },
      '2026-08-16'
    );
    expect(v.verdict).toBe('EDIT_NOW');
    expect(v.nextRung).toBe(2);
  });

  it('gates a demand change: impressions move, position stable', () => {
    const v = tkm.classify(
      baseEntry,
      {
        current: { impressions: 1000, clicks: 5, position: 6.5 },
        prior: { impressions: 4000, clicks: 20, position: 7.0 },
      },
      '2026-08-16'
    );
    expect(v.verdict).toBe('GATED');
    expect(v.reason).toContain('demand change');
  });

  it('gates the phantom/SERP-feature signature (huge impressions, ~zero CTR, pos 8-12)', () => {
    const v = tkm.classify(
      baseEntry,
      {
        current: { impressions: 45000, clicks: 2, position: 9.5 },
        prior: { impressions: 45000, clicks: 2, position: 9.6 },
      },
      '2026-08-16'
    );
    expect(v.verdict).toBe('GATED');
    expect(v.reason).toContain('phantom');
  });

  it('gates a page whose CTR is already healthy for its rank band', () => {
    const v = tkm.classify(
      baseEntry,
      {
        current: { impressions: 2495, clicks: 157, position: 8.4 },
        prior: { impressions: 2600, clicks: 160, position: 7.7 },
      },
      '2026-08-16'
    );
    expect(v.verdict).toBe('GATED');
    expect(v.reason).toContain('healthy CTR');
  });

  it('gates low CTR outside the 5-15 striking-distance position band', () => {
    const v = tkm.classify(
      baseEntry,
      {
        current: { impressions: 1939, clicks: 11, position: 55.8 },
        prior: { impressions: 1800, clicks: 7, position: 49 },
      },
      '2026-08-16'
    );
    expect(v.verdict).toBe('GATED');
    expect(v.reason).toContain('outside Three Kings position band');
  });

  it('gates junk-position bloat: impressions up at position > 30', () => {
    const v = tkm.classify(
      baseEntry,
      {
        current: { impressions: 1200, clicks: 4, position: 54 },
        prior: { impressions: 500, clicks: 2, position: 55 },
      },
      '2026-08-16'
    );
    expect(v.verdict).toBe('GATED');
    expect(v.reason).toContain('bloat');
  });

  it('returns VERDICT after rung 3 completes', () => {
    const v = tkm.classify(
      { ...baseEntry, rung: 3 },
      { current: healthyCurrent, prior: healthyPrior },
      '2026-09-01'
    );
    expect(v.verdict).toBe('VERDICT');
  });

  it('STOP short-circuits everything', () => {
    const v = tkm.classify(
      { ...baseEntry, stopRule: { date: '2026-08-25', reason: 'phantom cluster' } },
      { current: healthyCurrent, prior: healthyPrior },
      '2026-09-01'
    );
    expect(v.verdict).toBe('STOP');
  });
});

describe('three-kings-manager edit outcomes', () => {
  it('does not treat a measured rollback loss as another actionable regression', () => {
    expect(
      tkm.isActionableRegression({
        field: 'rollback',
        outcome: { verdict: 'LOSS' },
      })
    ).toBe(false);
    expect(
      tkm.isActionableRegression({
        field: 'seo_description',
        outcome: { verdict: 'LOSS' },
      })
    ).toBe(true);
  });

  it('waits for 14 complete post-edit GSC days before judging', () => {
    const entry = { history: [{ date: '2026-08-31', rung: 1, field: 'seo_title', outcome: null }] };
    const rows = mkRows([
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-08-${String(17 + i).padStart(2, '0')}`, 10, 1000, 8] as [
            string,
            number,
            number,
            number,
          ]
      ),
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-09-${String(1 + i).padStart(2, '0')}`, 12, 1000, 8] as [
            string,
            number,
            number,
            number,
          ]
      ),
    ]);

    expect(tkm.judgeEdits(entry, rows, '2026-09-13').judged).toBe(0);
    expect(entry.history[0].outcome).toBeNull();

    expect(tkm.judgeEdits(entry, rows, '2026-09-14').judged).toBe(1);
    expect(entry.history[0].outcome).toMatchObject({ measuredThrough: '2026-09-14' });
  });

  it('judges WIN when post clicks/d reach 1.2x pre', () => {
    const entry = { history: [{ date: '2026-08-01', rung: 1, field: 'seo_title', outcome: null }] };
    const rows = mkRows([
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-07-${String(18 + i).padStart(2, '0')}`, 10, 1000, 7] as [
            string,
            number,
            number,
            number,
          ]
      ),
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-08-${String(1 + i).padStart(2, '0')}`, 25, 1000, 7] as [
            string,
            number,
            number,
            number,
          ]
      ),
    ]);
    const { judged, latestOutcome } = tkm.judgeEdits(entry, rows, '2026-09-03');
    expect(judged).toBe(1);
    expect(latestOutcome).toBe('WIN');
  });

  it('judges LOSS when post clicks/d fall below 0.8x pre', () => {
    const entry = { history: [{ date: '2026-08-01', rung: 1, field: 'seo_title', outcome: null }] };
    const rows = mkRows([
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-07-${String(18 + i).padStart(2, '0')}`, 20, 1000, 7] as [
            string,
            number,
            number,
            number,
          ]
      ),
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-08-${String(1 + i).padStart(2, '0')}`, 5, 1000, 7] as [
            string,
            number,
            number,
            number,
          ]
      ),
    ]);
    const { latestOutcome } = tkm.judgeEdits(entry, rows, '2026-09-03');
    expect(latestOutcome).toBe('LOSS');
  });

  it('judges LOSS on heavy position degradation without click gain', () => {
    const entry = { history: [{ date: '2026-08-01', rung: 1, field: 'seo_title', outcome: null }] };
    const rows = mkRows([
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-07-${String(18 + i).padStart(2, '0')}`, 20, 1000, 7] as [
            string,
            number,
            number,
            number,
          ]
      ),
      ...Array.from(
        { length: 14 },
        (_, i) =>
          [`2026-08-${String(1 + i).padStart(2, '0')}`, 20, 1000, 12] as [
            string,
            number,
            number,
            number,
          ]
      ),
    ]);
    const { latestOutcome } = tkm.judgeEdits(entry, rows, '2026-09-03');
    expect(latestOutcome).toBe('LOSS');
  });

  it('leaves windows incomplete in the export as pending', () => {
    const entry = { history: [{ date: '2026-08-25', rung: 1, field: 'seo_title', outcome: null }] };
    const rows = mkRows(
      Array.from(
        { length: 7 },
        (_, i) => [`2026-09-0${1 + i}`, 5, 500, 8] as [string, number, number, number]
      )
    );
    const { judged } = tkm.judgeEdits(entry, rows, '2026-09-03');
    expect(judged).toBe(0);
  });

  describe('site-trend control', () => {
    const EDIT_DATE = '2026-08-01';
    const DATA_END = '2026-08-15';
    const preDays = Array.from(
      { length: 14 },
      (_, i) => `2026-07-${String(18 + i).padStart(2, '0')}`
    );
    const postDays = Array.from(
      { length: 14 },
      (_, i) => `2026-08-${String(2 + i).padStart(2, '0')}`
    );

    // Clicks per day in the pre and post windows, for the page and for all other pages.
    const judge = (
      page: { pre: number; post: number; prePos?: number; postPos?: number },
      others: { pre: number; post: number }
    ) => {
      const entry = {
        history: [
          { date: EDIT_DATE, rung: 3, field: 'title', outcome: null } as Record<string, unknown>,
        ],
      };
      const pageRows = mkRows([
        ...preDays.map(
          d => [d, page.pre, 1000, page.prePos ?? 6] as [string, number, number, number]
        ),
        ...postDays.map(
          d => [d, page.post, 1000, page.postPos ?? 6] as [string, number, number, number]
        ),
      ]);
      const siteRows = mkRows([
        ...preDays.map(
          d => [d, page.pre + others.pre, 10000, 10] as [string, number, number, number]
        ),
        ...postDays.map(
          d => [d, page.post + others.post, 10000, 10] as [string, number, number, number]
        ),
      ]);
      const { latestOutcome } = tkm.judgeEdits(entry, pageRows, DATA_END, siteRows);
      return { latestOutcome, latest: entry.history[0] };
    };

    it('does not judge LOSS when a page only tracks a site-wide decline', () => {
      const { latestOutcome, latest } = judge({ pre: 10, post: 7.6 }, { pre: 100, post: 83 });

      expect(latestOutcome).toBe('FLAT');
      expect(latest.outcome).toMatchObject({ marketRatio: 0.83, adjRatio: 0.92 });
      expect(tkm.isActionableRegression(latest)).toBe(false);
    });

    it('still judges LOSS when a page falls more than the rest of the site', () => {
      const { latestOutcome, latest } = judge({ pre: 10, post: 5 }, { pre: 100, post: 83 });

      expect(latestOutcome).toBe('LOSS');
      expect(tkm.isActionableRegression(latest)).toBe(true);
    });

    it('does not judge WIN when a page only tracks a site-wide rise', () => {
      const { latestOutcome } = judge({ pre: 10, post: 15 }, { pre: 100, post: 150 });

      expect(latestOutcome).toBe('FLAT');
    });

    it('still judges LOSS on a real ranking drop in a falling market', () => {
      const { latestOutcome } = judge(
        { pre: 10, post: 9, prePos: 6, postPos: 9 },
        { pre: 100, post: 83 }
      );

      expect(latestOutcome).toBe('LOSS');
    });
  });
});

describe('three-kings-manager ledger commands', () => {
  const mkLedger = () => ({
    version: 1,
    windowDays: 14,
    entries: [
      {
        url: '/blog/x',
        label: '/blog/x',
        rung: 1,
        lastEdit: '2026-08-01',
        history: [],
        stopRule: null,
      },
    ],
  });

  it('record-edit advances the rung and opens the next window', () => {
    const ledger = mkLedger();
    const file = '/tmp/tkm-test-ledger.json';
    require('fs').writeFileSync(file, JSON.stringify(ledger));
    tkm.cmdRecordEdit({
      ledger: file,
      url: '/blog/x',
      rung: '2',
      note: 'new meta',
      date: '2026-08-20',
    });
    const saved = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    expect(saved.entries[0].rung).toBe(2);
    expect(saved.entries[0].lastEdit).toBe('2026-08-20');
    expect(saved.entries[0].history).toHaveLength(1);
  });

  it('record-edit refuses same-page edits inside the open window', () => {
    const ledger = mkLedger();
    const file = '/tmp/tkm-test-ledger.json';
    require('fs').writeFileSync(file, JSON.stringify(ledger));
    expect(() =>
      tkm.cmdRecordEdit({ ledger: file, url: '/blog/x', rung: 2, date: '2026-08-10' })
    ).toThrow(/window still open/);
  });

  it('record-edit refuses skipping rungs', () => {
    const ledger = mkLedger();
    const file = '/tmp/tkm-test-ledger.json';
    require('fs').writeFileSync(file, JSON.stringify(ledger));
    expect(() =>
      tkm.cmdRecordEdit({ ledger: file, url: '/blog/x', rung: 3, date: '2026-08-20' })
    ).toThrow(/ladder violation/);
  });

  it('record-revert never advances the rung and opens the cooling-off window', () => {
    const ledger = mkLedger();
    const file = '/tmp/tkm-test-ledger.json';
    require('fs').writeFileSync(file, JSON.stringify(ledger));
    tkm.cmdRecordRevert({
      ledger: file,
      url: '/blog/x',
      note: 'restored prior title',
      date: '2026-08-20',
    });
    const saved = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    expect(saved.entries[0].rung).toBe(1);
    expect(saved.entries[0].lastEdit).toBe('2026-08-20');
    expect(saved.entries[0].history[0].field).toBe('rollback');
  });
});

describe('three-kings-manager pending public exposure', () => {
  it('HOLDs an API-applied rung until the new copy is verified in public HTML', () => {
    const entry = {
      ...baseEntry,
      history: [{ date: '2026-08-01', liveVerification: { status: 'pending' } }],
    };
    const result = tkm.classify(
      entry,
      { current: healthyCurrent, prior: healthyPrior },
      '2026-09-01'
    );
    expect(result.verdict).toBe('HOLD');
    expect(result.reason).toContain('public HTML');
  });

  it('does not judge a GSC window before an API-applied change reaches public HTML', () => {
    const entry = {
      history: [
        {
          date: '2026-08-01',
          rung: 3,
          field: 'proof-led body pass',
          outcome: null,
          liveVerification: { status: 'pending' },
        },
      ],
    };
    const rows = mkRows([
      ['2026-07-20', 20, 1000, 7],
      ['2026-08-10', 1, 1000, 7],
    ]);
    expect(tkm.judgeEdits(entry, rows, '2026-09-01').judged).toBe(0);
    expect(entry.history[0].outcome).toBeNull();
  });

  it('does not raise a regression from a change whose public exposure is pending', () => {
    expect(
      tkm.isActionableRegression({
        field: 'proof-led body pass',
        outcome: { verdict: 'LOSS' },
        liveVerification: { status: 'pending' },
      })
    ).toBe(false);
  });
});

describe('three-kings-manager invalidated measurement', () => {
  const invalidation = {
    status: 'confounded',
    detectedOn: '2026-11-23',
    reason:
      'A concurrent title, description and body overwrite interrupted the one-variable window.',
  };

  it('gates an externally overwritten experiment even after the original window closes', () => {
    const result = tkm.classify(
      { ...baseEntry, history: [{ measurementInvalidation: invalidation }] },
      { current: healthyCurrent, prior: healthyPrior },
      '2026-12-20'
    );
    expect(result.verdict).toBe('GATED');
    expect(result.nextRung).toBeNull();
    expect(result.reason).toContain('confounded');
  });

  it('does not judge contaminated pre/post data as a win or loss', () => {
    const entry = {
      history: [{ date: '2026-08-01', outcome: null, measurementInvalidation: invalidation }],
    };
    const rows = mkRows([
      ['2026-07-20', 20, 1000, 7],
      ['2026-08-10', 1, 1000, 7],
    ]);
    tkm.judgeEdits(entry, rows, '2026-09-01');
    expect(entry.history[0].outcome).toBeNull();
  });

  it('never rolls back from an invalidated outcome', () => {
    expect(
      tkm.isActionableRegression({
        field: 'seo_description',
        outcome: { verdict: 'LOSS' },
        measurementInvalidation: invalidation,
      })
    ).toBe(false);
  });

  it('refuses recording the next rung until an explicit rebaseline resolves the gate', () => {
    const file =
      require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'tkm-confounded-')) +
      '/ledger.json';
    require('fs').writeFileSync(
      file,
      JSON.stringify({
        entries: [
          {
            ...baseEntry,
            history: [{ measurementInvalidation: invalidation }],
          },
        ],
      })
    );
    expect(() =>
      tkm.cmdRecordEdit({ ledger: file, url: '/blog/x', rung: '2', date: '2026-12-20' })
    ).toThrow(/confounded/);
  });
});

describe('three-kings-manager constants', () => {
  it('uses a 14-day window and 3 rungs', () => {
    expect(tkm.WINDOW_DAYS).toBe(14);
    expect(Object.keys(tkm.RUNG_FIELDS)).toEqual(['1', '2', '3']);
  });
});
