import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ s3Fetch: vi.fn(), cfFetch: vi.fn() }));

vi.mock('aws4fetch', () => {
  class AwsClient {
    fetch = mocks.s3Fetch;
    constructor(_options: unknown) {}
  }
  return { AwsClient, default: { AwsClient } };
});

import {
  buildDeleteObjectsXml,
  parseCliOptions,
  pruneR2Cache,
  reconcilePruneLifecycleRules,
  selectStaleBuildPrefixes,
  type IBuildPrefixInfo,
  type IR2LifecycleRule,
} from '../../../scripts/deploy/prune-r2-cache';

const ACTIVE_BUILD = 'active-build-id';
const PREV_NEW = 'prev-new-build';
const PREV_OLD = 'prev-old-build';

describe('selectStaleBuildPrefixes', () => {
  const sample: IBuildPrefixInfo[] = [
    { buildId: PREV_OLD, prefix: `incremental-cache/${PREV_OLD}/`, lastModifiedMs: 1_000 },
    { buildId: PREV_NEW, prefix: `incremental-cache/${PREV_NEW}/`, lastModifiedMs: 2_000 },
    { buildId: ACTIVE_BUILD, prefix: `incremental-cache/${ACTIVE_BUILD}/`, lastModifiedMs: 3_000 },
  ];

  test('refuses to mark anything stale when keepBuildIds is empty', () => {
    const result = selectStaleBuildPrefixes(sample, new Set(), 1);
    expect(result.stale).toEqual([]);
    expect(result.kept).toHaveLength(3);
  });

  test('keeps active build plus keepPrevious newest previous builds', () => {
    const result = selectStaleBuildPrefixes(sample, new Set([ACTIVE_BUILD]), 1);
    expect(result.kept.map(x => x.buildId)).toEqual([ACTIVE_BUILD, PREV_NEW]);
    expect(result.stale.map(x => x.buildId)).toEqual([PREV_OLD]);
  });

  test('prunes all non-active builds when keepPrevious is 0', () => {
    const result = selectStaleBuildPrefixes(sample, new Set([ACTIVE_BUILD]), 0);
    expect(result.kept.map(x => x.buildId)).toEqual([ACTIVE_BUILD]);
    expect(result.stale.map(x => x.buildId)).toEqual([PREV_NEW, PREV_OLD]);
  });
});

describe('buildDeleteObjectsXml', () => {
  test('escapes XML special characters and sets Quiet mode', () => {
    const xml = buildDeleteObjectsXml(['incremental-cache/a/b&c<1>.cache']);
    expect(xml).toBe(
      '<Delete><Quiet>true</Quiet><Object><Key>incremental-cache/a/b&amp;c&lt;1&gt;.cache</Key></Object></Delete>'
    );
  });
});

describe('reconcilePruneLifecycleRules', () => {
  test('preserves existing rules, drops obsolete prune rules, and adds rules for stale builds', () => {
    const existingRules: IR2LifecycleRule[] = [
      {
        id: 'Default Multipart Abort Rule',
        enabled: true,
        conditions: {},
        abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: 604800 } },
      },
      {
        id: 'prune-build-already-gone',
        enabled: true,
        conditions: { prefix: 'incremental-cache/already-gone/' },
        deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86400 } },
      },
    ];
    const existingPrefixes = new Set([
      `incremental-cache/${ACTIVE_BUILD}/`,
      `incremental-cache/${PREV_OLD}/`,
    ]);
    const stale: IBuildPrefixInfo[] = [
      { buildId: PREV_OLD, prefix: `incremental-cache/${PREV_OLD}/`, lastModifiedMs: 1_000 },
    ];

    const next = reconcilePruneLifecycleRules(existingRules, existingPrefixes, stale);
    expect(next).toEqual([
      existingRules[0],
      {
        id: `prune-build-${PREV_OLD}`,
        enabled: true,
        conditions: { prefix: `incremental-cache/${PREV_OLD}/` },
        deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86400 } },
      },
    ]);
  });
});

describe('parseCliOptions', () => {
  test('parses --keep and --keep-previous flags and env fallback', () => {
    expect(parseCliOptions(['--keep', 'b1', '--keep=b2', '--keep-previous=2'], {})).toEqual({
      keepBuildIds: ['b1', 'b2'],
      keepPrevious: 2,
    });

    expect(parseCliOptions([], { R2_CACHE_KEEP_PREVIOUS: '0' })).toEqual({
      keepBuildIds: [],
      keepPrevious: 0,
    });
  });
});

describe('pruneR2Cache transports', () => {
  let fixture: string;

  beforeEach(() => {
    vi.clearAllMocks();
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'r2-prune-'));
    const cacheDir = path.join(fixture, '.open-next', 'cache', ACTIVE_BUILD);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'index.cache'), 'cached-page');
    fs.writeFileSync(
      path.join(fixture, 'wrangler.json'),
      JSON.stringify({
        r2_buckets: [{ binding: 'NEXT_INC_CACHE_R2_BUCKET', bucket_name: 'cache-bucket' }],
      })
    );
    vi.spyOn(process, 'cwd').mockReturnValue(fixture);
    vi.stubGlobal('fetch', mocks.cfFetch);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acct-123');
    vi.stubEnv('R2_CACHE_ACCESS_KEY_ID', 'cache-key');
    vi.stubEnv('R2_CACHE_SECRET_ACCESS_KEY', 'cache-secret');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-token');
    vi.stubEnv('WRANGLER_CONFIG_DIR', path.join(fixture, 'no-wrangler-cfg'));
    vi.stubEnv('XDG_CONFIG_HOME', path.join(fixture, 'no-xdg-cfg'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(fixture, { recursive: true, force: true });
  });

  test('refuses to prune when .open-next/cache has no build IDs', async () => {
    fs.rmSync(path.join(fixture, '.open-next', 'cache'), { recursive: true, force: true });
    await pruneR2Cache();
    expect(mocks.s3Fetch).not.toHaveBeenCalled();
    expect(mocks.cfFetch).not.toHaveBeenCalled();
  });

  test('deletes only stale build objects via S3 with valid Content-MD5', async () => {
    const deleteCalls: Array<{ body: string; md5: string }> = [];

    mocks.s3Fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      if (parsed.searchParams.has('delete')) {
        const bodyStr = Buffer.from(init?.body as Uint8Array).toString('utf8');
        const headers = init?.headers as Record<string, string>;
        deleteCalls.push({ body: bodyStr, md5: headers['Content-MD5'] });
        return new Response('<DeleteResult/>', { status: 200 });
      }

      const prefix = parsed.searchParams.get('prefix');
      const delimiter = parsed.searchParams.get('delimiter');
      if (prefix === 'incremental-cache/' && delimiter === '/') {
        return new Response(
          `<ListBucketResult>
            <IsTruncated>false</IsTruncated>
            <CommonPrefixes><Prefix>incremental-cache/${ACTIVE_BUILD}/</Prefix></CommonPrefixes>
            <CommonPrefixes><Prefix>incremental-cache/${PREV_NEW}/</Prefix></CommonPrefixes>
            <CommonPrefixes><Prefix>incremental-cache/${PREV_OLD}/</Prefix></CommonPrefixes>
          </ListBucketResult>`,
          { status: 200 }
        );
      }
      if (prefix === `incremental-cache/${PREV_NEW}/`) {
        return new Response(
          `<ListBucketResult>
            <IsTruncated>false</IsTruncated>
            <Contents><Key>incremental-cache/${PREV_NEW}/new.cache</Key><LastModified>2026-11-30T00:00:00.000Z</LastModified></Contents>
          </ListBucketResult>`,
          { status: 200 }
        );
      }
      if (prefix === `incremental-cache/${PREV_OLD}/`) {
        return new Response(
          `<ListBucketResult>
            <IsTruncated>false</IsTruncated>
            <Contents><Key>incremental-cache/${PREV_OLD}/old.cache</Key><LastModified>2026-11-20T00:00:00.000Z</LastModified></Contents>
          </ListBucketResult>`,
          { status: 200 }
        );
      }
      throw new Error(`Unexpected S3 URL: ${url}`);
    });

    await pruneR2Cache();

    expect(mocks.cfFetch).not.toHaveBeenCalled();
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0].body).toContain(`incremental-cache/${PREV_OLD}/old.cache`);
    expect(deleteCalls[0].body).not.toContain(ACTIVE_BUILD);
    expect(deleteCalls[0].body).not.toContain(PREV_NEW);
    const expectedMd5 = createHash('md5')
      .update(Buffer.from(deleteCalls[0].body, 'utf8'))
      .digest('base64');
    expect(deleteCalls[0].md5).toBe(expectedMd5);
  });

  test('falls back to Cloudflare lifecycle rules when S3 returns 403', async () => {
    mocks.s3Fetch.mockResolvedValue(new Response('AccessDenied', { status: 403 }));

    let putPayload: { rules: IR2LifecycleRule[] } | null = null;
    mocks.cfFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/objects?')) {
        const parsed = new URL(url);
        const prefix = parsed.searchParams.get('prefix');
        if (prefix === 'incremental-cache/' && parsed.searchParams.get('delimiter') === '/') {
          return new Response(
            JSON.stringify({
              success: true,
              result: [],
              result_info: {
                is_truncated: false,
                delimited: [
                  `incremental-cache/${ACTIVE_BUILD}/`,
                  `incremental-cache/${PREV_NEW}/`,
                  `incremental-cache/${PREV_OLD}/`,
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (prefix === `incremental-cache/${PREV_NEW}/`) {
          return new Response(
            JSON.stringify({
              success: true,
              result: [
                {
                  key: `incremental-cache/${PREV_NEW}/a.cache`,
                  last_modified: '2026-11-30T00:00:00Z',
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (prefix === `incremental-cache/${PREV_OLD}/`) {
          return new Response(
            JSON.stringify({
              success: true,
              result: [
                {
                  key: `incremental-cache/${PREV_OLD}/a.cache`,
                  last_modified: '2026-11-10T00:00:00Z',
                },
              ],
            }),
            { status: 200 }
          );
        }
      }

      if (url.endsWith('/lifecycle') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              rules: [
                {
                  id: 'Default Multipart Abort Rule',
                  enabled: true,
                  conditions: {},
                  abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: 604800 } },
                },
                {
                  id: 'prune-build-vanished',
                  enabled: true,
                  conditions: { prefix: 'incremental-cache/vanished/' },
                  deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86400 } },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }

      if (url.endsWith('/lifecycle') && init?.method === 'PUT') {
        putPayload = JSON.parse(String(init.body)) as { rules: IR2LifecycleRule[] };
        return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 });
      }

      throw new Error(`Unexpected Cloudflare API URL: ${url}`);
    });

    await pruneR2Cache();

    expect(putPayload).not.toBeNull();
    expect(putPayload!.rules.map(r => r.id)).toEqual([
      'Default Multipart Abort Rule',
      `prune-build-${PREV_OLD}`,
    ]);
    expect(putPayload!.rules[1]).toMatchObject({
      conditions: { prefix: `incremental-cache/${PREV_OLD}/` },
      deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86400 } },
    });
  });
});
