import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// Runs the real discovery script with a stubbed global fetch (no network).
const script = path.resolve(process.cwd(), '.claude/skills/reddit-seo-response/scripts/reddit-discover.cjs');
const dir = mkdtempSync(path.join(os.tmpdir(), 'reddit-discover-'));
const stub = path.join(dir, 'stub-fetch.cjs');
const targets = path.join(dir, 'targets.json');

writeFileSync(
  stub,
  `globalThis.fetch = async (url, opts = {}) => {
  process.stderr.write('[stub] ' + url + '\\n');
  const mode = process.env.STUB_MODE;
  if (mode === 'hang') {
    return new Promise((_resolve, reject) => {
      const keepAlive = setInterval(() => {}, 1000);
      opts.signal?.addEventListener('abort', () => { clearInterval(keepAlive); reject(opts.signal.reason); });
    });
  }
  if (mode === 'ok') {
    const child = { data: { permalink: '/r/photography/comments/abc123/best_free_image_upscaler/', title: 'Best free image upscaler for everyday photos?', subreddit: 'photography', created_utc: Math.floor(Date.now() / 1000) - 3600, num_comments: 2, score: 3 } };
    return new Response(JSON.stringify({ data: { children: [child] } }), { status: 200 });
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

function run(mode: string, extra: string[] = [], status = '403') {
  const output = path.join(dir, `${mode}-${status}.json`);
  const res = spawnSync(
    process.execPath,
    [
      '--require',
      stub,
      script,
      `--targets=${targets}`,
      '--page-prefix=/blog',
      '--queries-per-target=1',
      '--delay-ms=0',
      `--output=${output}`,
      ...extra,
    ],
    { encoding: 'utf8', timeout: 15000, env: { ...process.env, STUB_MODE: mode, STUB_STATUS: status } }
  );
  const fetches = (res.stderr.match(/^\[stub\]/gm) || []).length;
  let meta: Record<string, any> = {};
  let opportunities: unknown[] = [];
  try {
    const json = JSON.parse(readFileSync(output, 'utf8'));
    meta = json.meta;
    opportunities = json.opportunities;
  } catch {
    /* export missing: assertions below fail */
  }
  return { code: res.status, fetches, meta, opportunities };
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('reddit-discover source status', () => {
  it('exits 2 and reports sourceUnavailable when every Reddit request is blocked', () => {
    const r = run('blocked', ['--max-retries=0']);
    expect(r.code).toBe(2);
    expect(r.opportunities).toEqual([]);
    expect(r.meta.sourceUnavailable).toBe(true);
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
    expect(r.meta.sourceStatus.ok).toBe(1);
    expect(r.opportunities.length).toBe(1);
  });
});
