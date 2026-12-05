#!/usr/bin/env tsx
/**
 * Prunes stale OpenNext incremental-cache build prefixes from R2 after a deploy.
 *
 * Every Next.js build writes a new `incremental-cache/<buildId>/` tree (~5 GB). Without
 * post-deploy pruning, old build prefixes accumulate indefinitely in R2.
 *
 * Active build IDs from `.open-next/cache` plus the most recent `keepPrevious` older
 * builds (default 1, for instant rollback) are preserved. When cache-scoped S3
 * credentials are available, stale objects are deleted immediately via S3
 * `DeleteObjects`. Otherwise this falls back to Cloudflare R2 lifecycle rules scoped
 * strictly to stale `<prefix>/<buildId>/` prefixes (never a blind age rule across the
 * whole bucket).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AwsClient } from 'aws4fetch';

import {
  buildEndpoint,
  collectCacheAssets,
  R2CacheAccessDeniedError,
  readBucketConfig,
  resolvePrefix,
  resolveR2S3Credentials,
} from './populate-r2-cache';

const DEFAULT_KEEP_PREVIOUS = 1;
const PRUNE_RULE_PREFIX = 'prune-build-';
const PRUNE_RULE_MAX_AGE_SEC = 86_400;
const DELETE_BATCH_SIZE = 1000;
const DELETE_CONCURRENCY = 6;
const MAX_ATTEMPTS = 4;
const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

export interface IBuildPrefixInfo {
  buildId: string;
  prefix: string;
  lastModifiedMs: number;
}

export interface IBuildSelection {
  kept: IBuildPrefixInfo[];
  stale: IBuildPrefixInfo[];
}

export interface IR2LifecycleRule {
  id: string;
  enabled: boolean;
  conditions: { prefix?: string };
  deleteObjectsTransition?: { condition: { type: string; maxAge?: number } };
  abortMultipartUploadsTransition?: { condition: { type: string; maxAge?: number } };
}

export interface IPruneOptions {
  keepBuildIds: string[];
  keepPrevious: number;
}

function normalizeCachePrefix(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
}

function extractBuildId(basePrefix: string, fullPrefix: string): string | null {
  const root = `${basePrefix}/`;
  if (!fullPrefix.startsWith(root)) return null;
  const rest = fullPrefix.slice(root.length).replace(/\/+$/g, '');
  if (!rest || rest.includes('/')) return null;
  return rest;
}

/**
 * Selects stale build prefixes to remove. Always returns no stale builds if
 * `keepBuildIds` is empty so a missing local cache can never wipe the bucket.
 */
export function selectStaleBuildPrefixes(
  existing: IBuildPrefixInfo[],
  keepBuildIds: ReadonlySet<string>,
  keepPrevious = DEFAULT_KEEP_PREVIOUS
): IBuildSelection {
  if (keepBuildIds.size === 0) {
    return { kept: [...existing], stale: [] };
  }

  const safeKeepPrevious = Math.max(0, Math.floor(keepPrevious));
  const active = existing.filter(item => keepBuildIds.has(item.buildId));
  const others = existing
    .filter(item => !keepBuildIds.has(item.buildId))
    .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs || b.buildId.localeCompare(a.buildId));

  const keptOthers = others.slice(0, safeKeepPrevious);
  const stale = others.slice(safeKeepPrevious);
  return { kept: [...active, ...keptOthers], stale };
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractRawBlocks(xml: string, tag: string): string[] {
  const regex = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    out.push(match[1]);
  }
  return out;
}

function extractTagAll(xml: string, tag: string): string[] {
  return extractRawBlocks(xml, tag).map(xmlUnescape);
}

/** Builds an S3 DeleteObjects XML payload for a batch of up to 1,000 keys. */
export function buildDeleteObjectsXml(keys: string[]): string {
  const objects = keys.map(key => `<Object><Key>${xmlEscape(key)}</Key></Object>`).join('');
  return `<Delete><Quiet>true</Quiet>${objects}</Delete>`;
}

/**
 * Reconciles R2 lifecycle rules so non-prune rules stay untouched, obsolete
 * `prune-build-*` rules for empty/kept prefixes are removed, and every stale build
 * prefix gets a 24h expiration rule.
 */
export function reconcilePruneLifecycleRules(
  existingRules: IR2LifecycleRule[],
  existingBuildPrefixes: ReadonlySet<string>,
  staleBuilds: IBuildPrefixInfo[]
): IR2LifecycleRule[] {
  const preserved = existingRules.filter(rule => !rule.id.startsWith(PRUNE_RULE_PREFIX));
  const pruneRules: IR2LifecycleRule[] = staleBuilds
    .filter(item => existingBuildPrefixes.has(item.prefix))
    .map(item => ({
      id: `${PRUNE_RULE_PREFIX}${item.buildId}`,
      enabled: true,
      conditions: { prefix: item.prefix },
      deleteObjectsTransition: { condition: { type: 'Age', maxAge: PRUNE_RULE_MAX_AGE_SEC } },
    }));
  return [...preserved, ...pruneRules];
}

export function parseCliOptions(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): IPruneOptions {
  const keepBuildIds: string[] = [];
  let keepPreviousRaw = env.R2_CACHE_KEEP_PREVIOUS;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--keep' && argv[i + 1]) {
      keepBuildIds.push(argv[++i]);
    } else if (arg.startsWith('--keep=')) {
      const value = arg.slice('--keep='.length);
      if (value) keepBuildIds.push(value);
    } else if (arg === '--keep-previous' && argv[i + 1]) {
      keepPreviousRaw = argv[++i];
    } else if (arg.startsWith('--keep-previous=')) {
      keepPreviousRaw = arg.slice('--keep-previous='.length);
    }
  }

  const parsedKeepPrevious = Number(keepPreviousRaw);
  const keepPrevious =
    keepPreviousRaw !== undefined && Number.isFinite(parsedKeepPrevious)
      ? Math.max(0, Math.floor(parsedKeepPrevious))
      : DEFAULT_KEEP_PREVIOUS;

  return { keepBuildIds, keepPrevious };
}

interface IS3ListPage {
  isTruncated: boolean;
  nextToken?: string;
  prefixes: string[];
  contents: Array<{ key: string; lastModifiedMs: number }>;
}

async function listS3Page(
  client: AwsClient,
  endpoint: string,
  bucket: string,
  prefix: string,
  options: { delimiter?: string; continuationToken?: string; maxKeys?: number } = {}
): Promise<IS3ListPage> {
  const qs = new URLSearchParams({
    'list-type': '2',
    prefix,
    'max-keys': String(options.maxKeys ?? 1000),
  });
  if (options.delimiter) qs.set('delimiter', options.delimiter);
  if (options.continuationToken) qs.set('continuation-token', options.continuationToken);

  const response = await client.fetch(`${endpoint}/${bucket}?${qs.toString()}`);
  if (response.status === 403) {
    await response.body?.cancel();
    throw new R2CacheAccessDeniedError('R2 S3 credentials cannot list the cache bucket');
  }
  if (!response.ok) {
    throw new Error(`S3 ListObjectsV2 failed: ${response.status} ${await response.text()}`);
  }

  const xml = await response.text();
  const isTruncated = extractTagAll(xml, 'IsTruncated')[0] === 'true';
  const nextToken = extractTagAll(xml, 'NextContinuationToken')[0];

  const prefixes: string[] = [];
  for (const block of extractRawBlocks(xml, 'CommonPrefixes')) {
    const inner = extractTagAll(block, 'Prefix')[0];
    if (inner) prefixes.push(inner);
  }

  const contents: Array<{ key: string; lastModifiedMs: number }> = [];
  for (const block of extractRawBlocks(xml, 'Contents')) {
    const key = extractTagAll(block, 'Key')[0];
    if (!key) continue;
    const lastModRaw = extractTagAll(block, 'LastModified')[0];
    const parsed = lastModRaw ? Date.parse(lastModRaw) : 0;
    contents.push({ key, lastModifiedMs: Number.isFinite(parsed) ? parsed : 0 });
  }

  return { isTruncated, nextToken, prefixes, contents };
}

async function deleteS3Batch(
  client: AwsClient,
  endpoint: string,
  bucket: string,
  keys: string[]
): Promise<void> {
  const body = Buffer.from(buildDeleteObjectsXml(keys), 'utf8');
  const md5 = createHash('md5').update(body).digest('base64');
  const url = `${endpoint}/${bucket}?delete`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await client.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml', 'Content-MD5': md5 },
      body,
    });
    if (response.status === 403) {
      await response.body?.cancel();
      throw new R2CacheAccessDeniedError('R2 S3 credentials cannot delete from the cache bucket');
    }
    if (response.ok) {
      const respXml = await response.text();
      if (respXml.includes('<Error>')) {
        throw new Error(`S3 DeleteObjects reported errors: ${respXml.slice(0, 400)}`);
      }
      return;
    }

    const retriable = response.status === 429 || response.status >= 500;
    if (!retriable || attempt === MAX_ATTEMPTS) {
      throw new Error(`S3 DeleteObjects failed: ${response.status} ${await response.text()}`);
    }
    await new Promise(resolve => setTimeout(resolve, 2 ** attempt * 250));
  }
}

async function pruneViaS3(options: {
  client: AwsClient;
  endpoint: string;
  bucket: string;
  basePrefix: string;
  keepBuildIds: ReadonlySet<string>;
  keepPrevious: number;
}): Promise<void> {
  const { client, endpoint, bucket, basePrefix, keepBuildIds, keepPrevious } = options;
  const rootPrefix = `${basePrefix}/`;
  const rawPrefixes: string[] = [];
  let token: string | undefined;
  do {
    const page = await listS3Page(client, endpoint, bucket, rootPrefix, {
      delimiter: '/',
      continuationToken: token,
    });
    rawPrefixes.push(...page.prefixes);
    token = page.isTruncated ? page.nextToken : undefined;
  } while (token);

  const discovered = rawPrefixes
    .map(prefix => ({ buildId: extractBuildId(basePrefix, prefix), prefix }))
    .filter((entry): entry is { buildId: string; prefix: string } => entry.buildId !== null);

  const nonActive = discovered.filter(item => !keepBuildIds.has(item.buildId));
  if (nonActive.length <= keepPrevious) {
    console.log(
      `  → ${discovered.length} cache build(s) in R2 (keeping ${keepBuildIds.size} active + up to ${keepPrevious} previous); nothing to prune`
    );
    return;
  }

  const infos: IBuildPrefixInfo[] = await Promise.all(
    discovered.map(async item => {
      if (keepBuildIds.has(item.buildId) || keepPrevious === 0) {
        return { ...item, lastModifiedMs: 0 };
      }
      const sample = await listS3Page(client, endpoint, bucket, item.prefix, { maxKeys: 100 });
      const lastModifiedMs = sample.contents.reduce(
        (max, obj) => (obj.lastModifiedMs > max ? obj.lastModifiedMs : max),
        0
      );
      return { ...item, lastModifiedMs };
    })
  );

  const { kept, stale } = selectStaleBuildPrefixes(infos, keepBuildIds, keepPrevious);
  if (stale.length === 0) {
    console.log(`  → ${kept.length} cache build(s) kept; nothing to prune`);
    return;
  }

  console.log(
    `  → Pruning ${stale.length} stale build cache(s) via S3 (keeping ${kept.map(k => k.buildId).join(', ')})`
  );

  let nextIdx = 0;
  let deletedObjects = 0;
  const worker = async () => {
    for (let i = nextIdx++; i < stale.length; i = nextIdx++) {
      const target = stale[i];
      if (keepBuildIds.has(target.buildId)) {
        throw new Error(`Refusing to prune active build ${target.buildId}`);
      }
      let ctok: string | undefined;
      do {
        const page = await listS3Page(client, endpoint, bucket, target.prefix, {
          continuationToken: ctok,
        });
        const keys = page.contents.map(item => item.key);
        for (let offset = 0; offset < keys.length; offset += DELETE_BATCH_SIZE) {
          const batch = keys.slice(offset, offset + DELETE_BATCH_SIZE);
          await deleteS3Batch(client, endpoint, bucket, batch);
          deletedObjects += batch.length;
        }
        ctok = page.isTruncated ? page.nextToken : undefined;
      } while (ctok);
    }
  };

  await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, stale.length) }, worker));
  console.log(`  → Pruned ${deletedObjects} stale cache objects from ${stale.length} build(s)`);
}

function readWranglerOAuthToken(
  env: Record<string, string | undefined> = process.env
): string | null {
  const candidates = [
    env.WRANGLER_CONFIG_DIR ? path.join(env.WRANGLER_CONFIG_DIR, 'default.toml') : null,
    env.XDG_CONFIG_HOME
      ? path.join(env.XDG_CONFIG_HOME, '.wrangler', 'config', 'default.toml')
      : null,
    path.join(os.homedir(), '.config', '.wrangler', 'config', 'default.toml'),
  ].filter((p): p is string => Boolean(p));

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    const toml = fs.readFileSync(filePath, 'utf8');
    const match = toml.match(/oauth_token\s*=\s*"([^"]+)"/);
    if (match?.[1]) return match[1];
  }
  return null;
}

interface ICfApiResponse<T> {
  success: boolean;
  result: T;
  result_info?: {
    cursor?: string;
    is_truncated?: boolean;
    delimited?: string[];
  };
  errors?: Array<{ code?: number; message?: string }>;
}

async function createCfFetcher(env: Record<string, string | undefined> = process.env) {
  const tokens = Array.from(
    new Set(
      [env.CLOUDFLARE_API_TOKEN, readWranglerOAuthToken(env)].filter((t): t is string => Boolean(t))
    )
  );
  if (tokens.length === 0) return null;

  let activeIndex = 0;
  return async function cfJson<T>(
    apiPath: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {}
  ): Promise<ICfApiResponse<T>> {
    for (let i = activeIndex; i < tokens.length; i++) {
      const response = await fetch(`${CF_API_BASE}${apiPath}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${tokens[i]}`,
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
      });
      if ((response.status === 401 || response.status === 403) && i + 1 < tokens.length) {
        await response.body?.cancel();
        continue;
      }
      activeIndex = i;
      const body = (await response.json()) as ICfApiResponse<T>;
      if (!response.ok || !body.success) {
        throw new Error(
          `Cloudflare API ${apiPath} failed (${response.status}): ${JSON.stringify(body.errors ?? body)}`
        );
      }
      return body;
    }
    throw new Error(`Cloudflare API ${apiPath} unauthorized`);
  };
}

async function pruneViaCloudflareLifecycle(options: {
  accountId: string;
  bucket: string;
  basePrefix: string;
  keepBuildIds: ReadonlySet<string>;
  keepPrevious: number;
  env?: Record<string, string | undefined>;
}): Promise<void> {
  const { accountId, bucket, basePrefix, keepBuildIds, keepPrevious, env = process.env } = options;
  const cfJson = await createCfFetcher(env);
  if (!cfJson) {
    console.log(
      '  ⚠ No Cloudflare API token or Wrangler OAuth session available; skipping R2 cache prune'
    );
    return;
  }

  const rootPrefix = `${basePrefix}/`;
  const rawPrefixes: string[] = [];
  let cursor: string | undefined;
  do {
    const qs = new URLSearchParams({ prefix: rootPrefix, delimiter: '/', per_page: '1000' });
    if (cursor) qs.set('cursor', cursor);
    const res = await cfJson<Array<{ key: string }>>(
      `/accounts/${accountId}/r2/buckets/${bucket}/objects?${qs.toString()}`
    );
    if (res.result_info?.delimited) rawPrefixes.push(...res.result_info.delimited);
    cursor = res.result_info?.is_truncated ? res.result_info.cursor : undefined;
  } while (cursor);

  const discovered = rawPrefixes
    .map(prefix => ({ buildId: extractBuildId(basePrefix, prefix), prefix }))
    .filter((entry): entry is { buildId: string; prefix: string } => entry.buildId !== null);

  const nonActive = discovered.filter(item => !keepBuildIds.has(item.buildId));
  const infos: IBuildPrefixInfo[] = await Promise.all(
    discovered.map(async item => {
      if (
        keepBuildIds.has(item.buildId) ||
        keepPrevious === 0 ||
        nonActive.length <= keepPrevious
      ) {
        return { ...item, lastModifiedMs: 0 };
      }
      const qs = new URLSearchParams({ prefix: item.prefix, per_page: '100' });
      const res = await cfJson<Array<{ key: string; last_modified?: string }>>(
        `/accounts/${accountId}/r2/buckets/${bucket}/objects?${qs.toString()}`
      );
      const lastModifiedMs = (res.result ?? []).reduce((max, obj) => {
        const ms = obj.last_modified ? Date.parse(obj.last_modified) : 0;
        return Number.isFinite(ms) && ms > max ? ms : max;
      }, 0);
      return { ...item, lastModifiedMs };
    })
  );

  const { kept, stale } = selectStaleBuildPrefixes(infos, keepBuildIds, keepPrevious);
  const existingSet = new Set(discovered.map(item => item.prefix));
  const lifecycleRes = await cfJson<{ rules?: IR2LifecycleRule[] }>(
    `/accounts/${accountId}/r2/buckets/${bucket}/lifecycle`
  );
  const currentRules = lifecycleRes.result?.rules ?? [];
  const nextRules = reconcilePruneLifecycleRules(currentRules, existingSet, stale);

  if (JSON.stringify(currentRules) === JSON.stringify(nextRules)) {
    console.log(
      `  → R2 lifecycle already up to date (${kept.length} build(s) kept, ${stale.length} stale build(s) expiring)`
    );
    return;
  }

  await cfJson(`/accounts/${accountId}/r2/buckets/${bucket}/lifecycle`, {
    method: 'PUT',
    body: JSON.stringify({ rules: nextRules }),
  });
  console.log(
    `  → Scheduled 24h lifecycle expiry for ${stale.length} stale build(s) (keeping ${kept.map(k => k.buildId).join(', ')})`
  );
}

export async function pruneR2Cache(cliOptions: Partial<IPruneOptions> = {}): Promise<void> {
  const cwd = process.cwd();
  const cacheDir = path.join(cwd, '.open-next', 'cache');
  const wranglerConfig = JSON.parse(
    fs.readFileSync(path.join(cwd, 'wrangler.json'), 'utf8')
  ) as Record<string, unknown>;
  const bucketConfig = readBucketConfig(wranglerConfig);
  const basePrefix = normalizeCachePrefix(resolvePrefix(wranglerConfig));

  const parsed = parseCliOptions([], process.env);
  const keepPrevious = cliOptions.keepPrevious ?? parsed.keepPrevious;
  const keepBuildIds = new Set<string>(cliOptions.keepBuildIds ?? []);
  for (const asset of collectCacheAssets(cacheDir)) {
    keepBuildIds.add(asset.buildId);
  }

  if (keepBuildIds.size === 0) {
    console.log('  ⚠ No active build ID found; skipping R2 cache prune to keep bucket safe');
    return;
  }

  const credentials = resolveR2S3Credentials();
  if (credentials) {
    try {
      await pruneViaS3({
        client: new AwsClient({
          accessKeyId: credentials.accessKeyId,
          secretAccessKey: credentials.secretAccessKey,
          service: 's3',
          region: 'auto',
        }),
        endpoint: buildEndpoint(credentials.accountId, bucketConfig.jurisdiction),
        bucket: bucketConfig.bucket,
        basePrefix,
        keepBuildIds,
        keepPrevious,
      });
      return;
    } catch (error) {
      if (!(error instanceof R2CacheAccessDeniedError)) throw error;
      console.log(
        '  ⚠ S3 credentials cannot prune cache bucket; falling back to Cloudflare R2 lifecycle rules.'
      );
    }
  }

  const accountId =
    process.env.CLOUDFLARE_ACCOUNT_ID ||
    (typeof wranglerConfig.account_id === 'string' ? wranglerConfig.account_id : undefined);
  if (!accountId) {
    console.log('  ⚠ CLOUDFLARE_ACCOUNT_ID not set; skipping R2 cache lifecycle prune');
    return;
  }

  await pruneViaCloudflareLifecycle({
    accountId,
    bucket: bucketConfig.bucket,
    basePrefix,
    keepBuildIds,
    keepPrevious,
  });
}

const isDirectRun =
  process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isDirectRun) {
  pruneR2Cache(parseCliOptions(process.argv.slice(2))).catch(error => {
    console.error(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
