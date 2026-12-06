import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// Runs the real discovery script with a stubbed global fetch (no network).
const script = path.resolve(
  process.cwd(),
  '.claude/skills/reddit-seo-response/scripts/reddit-discover.cjs'
);
const dir = mkdtempSync(path.join(os.tmpdir(), 'reddit-discover-'));
const stub = path.join(dir, 'stub-fetch.cjs');
const targets = path.join(dir, 'targets.json');

writeFileSync(
  stub,
  `globalThis.fetch = async (url, opts = {}) => {
  process.stderr.write('[stub] ' + Date.now() + ' ' + url + '\\n');
  const mode = process.env.STUB_MODE;
  if (mode === 'hang') {
    return new Promise((_resolve, reject) => {
      const keepAlive = setInterval(() => {}, 1000);
      opts.signal?.addEventListener('abort', () => { clearInterval(keepAlive); reject(opts.signal.reason); });
    });
  }
  if (mode === 'ok') {
    const child = { data: { permalink: '/r/photography/comments/abc123/best_free_image_upscaler/', title: 'Best free image upscaler for everyday photos?', subreddit: 'photography', created_utc: Math.floor(Date.now() / 1000) - 3600, num_comments: 2, score: 3 } };
    return new Response(JSON.stringify({ kind: 'Listing', data: { children: [child] } }), { status: 200 });
  }
  if (mode === 'empty') return new Response(JSON.stringify({ kind: 'Listing', data: { children: [] } }), { status: 200 });
  if (mode === 'envelope') return new Response(JSON.stringify({ message: 'Forbidden', error: 403 }), { status: 200 });
  if (mode === 'emptyobj') return new Response('{}', { status: 200 });
  if (mode === 'badjson') return new Response('<html>blocked</html>', { status: 200 });
  if (mode === 'ratelimited') {
    globalThis.__calls = (globalThis.__calls || 0) + 1;
    if (globalThis.__calls === 1) {
      const raw = process.env.STUB_RETRY_AFTER || '';
      const value = raw.startsWith('date+') ? new Date(Date.now() + Number(raw.slice(5)) * 1000).toUTCString() : raw;
      return new Response('slow down', { status: 429, headers: { 'retry-after': value } });
    }
    return new Response(JSON.stringify({ kind: 'Listing', data: { children: [] } }), { status: 200 });
  }
  if (mode === 'flaky') {
    globalThis.__calls = (globalThis.__calls || 0) + 1;
    if (globalThis.__calls === 1) return new Response('slow down', { status: 429 });
    return new Response(JSON.stringify({ kind: 'Listing', data: { children: [] } }), { status: 200 });
  }
  return new Response('blocked', { status: Number(process.env.STUB_STATUS) });
};
`
);
writeFileSync(
  targets,
  JSON.stringify({
    targets: [{ page: '/blog/best-free-ai-image-upscaler', queries: ['best free image upscaler'] }],
  })
);

function run(
  mode: string,
  extra: string[] = [],
  status = '403',
  targetsFile = targets,
  retryAfter = ''
) {
  const output = path.join(dir, `${mode}-${status}.json`);
  const res = spawnSync(
    process.execPath,
    [
      '--require',
      stub,
      script,
      `--targets=${targetsFile}`,
      '--page-prefix=/blog',
      '--queries-per-target=1',
      '--delay-ms=0',
      `--output=${output}`,
      ...extra,
    ],
    {
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, STUB_MODE: mode, STUB_STATUS: status, STUB_RETRY_AFTER: retryAfter },
    }
  );
  const fetches = (res.stderr.match(/^\[stub\]/gm) || []).length;
  const fetchTimes = [...res.stderr.matchAll(/^\[stub\] (\d+) /gm)].map(m => Number(m[1]));
  let meta: Record<string, any> = {};
  let opportunities: unknown[] = [];
  try {
    const json = JSON.parse(readFileSync(output, 'utf8'));
    meta = json.meta;
    opportunities = json.opportunities;
  } catch {
    /* export missing: assertions below fail */
  }
  return { code: res.status, fetches, fetchTimes, meta, opportunities, stderr: res.stderr };
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('reddit-discover source status', () => {
  it('exits 2 and reports sourceUnavailable when every Reddit request is blocked', () => {
    const r = run('blocked', ['--max-retries=0']);
    expect(r.code).toBe(2);
    expect(r.opportunities).toEqual([]);
    expect(r.meta.sourceUnavailable).toBe(true);
    expect(r.meta.discoveryStatus).toBe('source_unavailable');
    expect(r.meta.sourceStatus.ok).toBe(0);
    expect(r.meta.sourceStatus.failures[0].status).toBe(403);
    // Retired RSS fallback is not requested: one request per query.
    expect(r.fetches).toBe(1);
  });

  it('honors --max-retries=0 on 429 instead of falling back to the default', () => {
    const r = run('blocked', ['--max-retries=0'], '429');
    expect(r.fetches).toBe(1);
    expect(r.code).toBe(2);
  });

  it('bounds a stalled request with --request-timeout-ms', () => {
    const r = run('hang', ['--max-retries=0', '--request-timeout-ms=200']);
    expect(r.code).toBe(2);
    expect(r.meta.sourceStatus.failures[0].status).toBe('timeout');
  });

  it('keeps the normal path: live results exit 0 with sourceUnavailable false', () => {
    const r = run('ok');
    expect(r.code).toBe(0);
    expect(r.meta.sourceUnavailable).toBe(false);
    expect(r.meta.discoveryStatus).toBe('ok');
    expect(r.meta.sourceStatus.ok).toBe(1);
    expect(r.opportunities.length).toBe(1);
  });

  it('treats a valid empty Listing as measured zero demand (exit 0)', () => {
    const r = run('empty');
    expect(r.code).toBe(0);
    expect(r.meta.discoveryStatus).toBe('ok');
    expect(r.meta.sourceStatus.ok).toBe(1);
    expect(r.opportunities).toEqual([]);
  });

  it.each([
    ['envelope', 'malformed_listing'],
    ['emptyobj', 'malformed_listing'],
    ['badjson', 'malformed_json'],
  ])('rejects HTTP 200 %s body as source failure, not empty demand', (mode, failure) => {
    const r = run(mode, ['--max-retries=0']);
    expect(r.code).toBe(2);
    expect(r.meta.discoveryStatus).toBe('source_unavailable');
    expect(r.meta.sourceStatus.ok).toBe(0);
    expect(r.meta.sourceStatus.failures[0].status).toBe(failure);
  });

  it('keeps provenance of retried attempts that later succeed', () => {
    const r = run('flaky', ['--max-retries=1']);
    expect(r.code).toBe(0);
    expect(r.fetches).toBe(2);
    expect(r.meta.sourceStatus.ok).toBe(1);
    expect(r.meta.sourceStatus.failures).toEqual([]);
    expect(r.meta.sourceStatus.retried.map((a: { status: number }) => a.status)).toEqual([429]);
  });

  it.each([
    ['delta-seconds', '120'],
    ['HTTP-date', 'date+120'],
  ])(
    'fails closed without an early retry when %s Retry-After exceeds the wait budget',
    (_kind, retryAfter) => {
      const r = run(
        'ratelimited',
        ['--max-retries=1', '--request-timeout-ms=200'],
        '403',
        targets,
        retryAfter
      );
      expect(r.fetches).toBe(1);
      expect(r.code).toBe(2);
      const failure = r.meta.sourceStatus.failures[0];
      expect(failure.status).toBe(429);
      expect(failure.detail).toBe('retry_after_exceeds_budget');
      expect(failure.retryAfterMs).toBeGreaterThan(100000);
      expect(r.meta.sourceStatus.retried).toEqual([]);
    }
  );

  it('waits the full Retry-After even when it is longer than the request timeout', () => {
    const r = run(
      'ratelimited',
      ['--max-retries=1', '--request-timeout-ms=200'],
      '403',
      targets,
      '1'
    );
    expect(r.code).toBe(0);
    expect(r.fetches).toBe(2);
    expect(r.fetchTimes[1] - r.fetchTimes[0]).toBeGreaterThanOrEqual(950);
    expect(r.meta.sourceStatus.retried[0].status).toBe(429);
  });

  it('reports zero searched queries as no_queries input, not source unavailability', () => {
    const noQueries = path.join(dir, 'no-queries.json');
    writeFileSync(noQueries, JSON.stringify({ targets: [{ page: '/blog/x', queries: [] }] }));
    const r = run('ok', [], '403', noQueries);
    expect(r.code).toBe(3);
    expect(r.fetches).toBe(0);
    expect(r.meta.discoveryStatus).toBe('no_queries');
    expect(r.meta.sourceUnavailable).toBe(false);
  });
});
