#!/usr/bin/env tsx
/**
 * Populates the OpenNext incremental-cache R2 bucket.
 *
 * `opennextjs-cloudflare deploy` does this with `wrangler r2 bulk put`, which throttles
 * itself to 1100 objects per 5 minutes to stay under the Cloudflare REST API rate limit.
 * With ~4.3k cache objects that is a ~16 minute floor no matter how much concurrency or
 * bandwidth is available, and OpenNext pipes wrangler's stdout so the progress wrangler
 * does print never reaches the terminal.
 *
 * R2's S3-compatible API is not subject to that limit, so upload through it when R2 S3
 * credentials are available. Without credentials this falls back to `wrangler r2 bulk
 * put` with inherited stdio, which is the same speed as before but shows progress.
 *
 * The object keys produced here must match `computeCacheKey` in
 * `@opennextjs/cloudflare/dist/api/overrides/internal.js`, which is what the Worker uses
 * to read the cache at runtime.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { env as hostEnvironment } from 'node:process';

import { AwsClient } from 'aws4fetch';

/** Mirrors DEFAULT_PREFIX in @opennextjs/cloudflare. */
const DEFAULT_PREFIX = 'incremental-cache';
const R2_BINDING_NAME = 'NEXT_INC_CACHE_R2_BUCKET';
const R2_PREFIX_ENV_NAME = 'NEXT_INC_CACHE_R2_PREFIX';

const DEFAULT_CONCURRENCY = 64;
/**
 * `wrangler r2 bulk put` does not pace itself: 500 objects go out in ~6 s, and the
 * Cloudflare REST API (1200 requests / 5 min per user) then refuses every request until
 * the window resets. Pace 200-object chunks to one per minute (1000 / 5 min) and wait a
 * full window before retrying a refused chunk.
 */
const WRANGLER_CHUNK_SIZE = 200;
const WRANGLER_CHUNK_MIN_MS = 60_000;
const WRANGLER_RETRY_WAIT_MS = 5 * 60_000;
const WRANGLER_CHUNK_ATTEMPTS = 3;
const WRANGLER_CONCURRENCY = 50;
const MAX_ATTEMPTS = 4;
export class R2CacheAccessDeniedError extends Error {}

export interface IR2S3Credentials {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Resolves S3 credentials for the incremental cache bucket, preferring cache-scoped keys. */
export function resolveR2S3Credentials(
  env: Record<string, string | undefined> = process.env
): IR2S3Credentials | null {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const accessKeyId = env.R2_CACHE_ACCESS_KEY_ID || env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_CACHE_SECRET_ACCESS_KEY || env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) return null;
  return { accountId, accessKeyId, secretAccessKey };
}

export interface ICacheAsset {
  fullPath: string;
  /** Cache key as OpenNext computes it, e.g. `/fr/blog/best-ai-upscaler`. */
  key: string;
  buildId: string;
  isFetch: boolean;
  size: number;
}

export interface IR2BucketConfig {
  bucket: string;
  jurisdiction?: string;
}

/**
 * Mirrors `computeCacheKey` in @opennextjs/cloudflare. The Worker recomputes this at
 * runtime, so any divergence silently turns every request into a cache miss.
 */
export function computeCacheKey(
  key: string,
  options: { prefix?: string; buildId?: string; cacheType?: 'cache' | 'fetch' }
): string {
  const { cacheType = 'cache', prefix = DEFAULT_PREFIX, buildId = 'no-build-id' } = options;
  const hash = createHash('sha256').update(key).digest('hex');
  return `${prefix}/${buildId}/${hash}.${cacheType}`.replace(/\/+/g, '/');
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/**
 * Mirrors `getCacheAssets` in @opennextjs/cloudflare: `__fetch/<buildId>/<key>` holds
 * fetch-cache entries, everything else is `<buildId>/<key>.cache`.
 */
export function collectCacheAssets(cacheDir: string): ICacheAsset[] {
  if (!fs.existsSync(cacheDir)) return [];

  return listFiles(cacheDir).map(fullPath => {
    const relativePath = path.relative(cacheDir, fullPath).split(path.sep).join('/');
    const isFetch = relativePath.startsWith('__fetch/');
    const parts = (
      isFetch ? relativePath.slice('__fetch/'.length) : relativePath.slice(0, -'.cache'.length)
    ).split('/');
    const [buildId, ...keyParts] = parts;

    if (!isFetch && !relativePath.endsWith('.cache')) {
      throw new Error(`Invalid path for a cache asset file: ${relativePath}`);
    }
    if (!buildId || keyParts.length === 0) {
      throw new Error(`Invalid path for a cache asset file: ${relativePath}`);
    }

    return {
      fullPath,
      key: `/${keyParts.join('/')}`,
      buildId,
      isFetch,
      size: fs.statSync(fullPath).size,
    };
  });
}

/** Reads the incremental-cache bucket out of the Wrangler config. */
export function readBucketConfig(wranglerConfig: unknown): IR2BucketConfig {
  const buckets =
    (wranglerConfig as { r2_buckets?: Array<Record<string, string>> })?.r2_buckets ?? [];
  const binding = buckets.find(b => b.binding === R2_BINDING_NAME);

  if (!binding) throw new Error(`No R2 binding "${R2_BINDING_NAME}" found in the Wrangler config`);
  if (!binding.bucket_name) throw new Error(`R2 binding "${R2_BINDING_NAME}" has no "bucket_name"`);

  return { bucket: binding.bucket_name, jurisdiction: binding.jurisdiction };
}

export function resolvePrefix(
  wranglerConfig: unknown,
  env: Record<string, string | undefined> = process.env
): string {
  const vars = (wranglerConfig as { vars?: Record<string, string> })?.vars ?? {};
  return env[R2_PREFIX_ENV_NAME] || vars[R2_PREFIX_ENV_NAME] || DEFAULT_PREFIX;
}

export function buildEndpoint(accountId: string, jurisdiction?: string): string {
  const host = jurisdiction ? `${accountId}.${jurisdiction}` : accountId;
  return `https://${host}.r2.cloudflarestorage.com`;
}

function formatBytes(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(0)} MB`;
}

function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Uploads every asset through R2's S3 API, which has no bulk-put rate cap. */
async function uploadViaS3(
  assets: ICacheAsset[],
  options: {
    client: AwsClient;
    endpoint: string;
    bucket: string;
    prefix: string;
    concurrency: number;
  }
): Promise<void> {
  const { client, endpoint, bucket, prefix, concurrency } = options;
  const totalBytes = assets.reduce((sum, a) => sum + a.size, 0);
  const startedAt = Date.now();

  let nextIndex = 0;
  let done = 0;
  let uploadedBytes = 0;
  let lastReport = 0;

  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 1000) return;
    lastReport = now;
    const elapsed = now - startedAt;
    const rate = elapsed > 0 ? (uploadedBytes / elapsed) * 1000 : 0;
    const line = `  → ${done}/${assets.length} objects · ${formatBytes(uploadedBytes)}/${formatBytes(totalBytes)} · ${formatBytes(rate)}/s · ${formatDuration(elapsed)}`;
    if (process.stdout.isTTY) process.stdout.write(`\r\u001b[2K${line}`);
    else if (force || done % 500 === 0) process.stdout.write(`${line}\n`);
  };

  const put = async (asset: ICacheAsset) => {
    const objectKey = computeCacheKey(asset.key, {
      prefix,
      buildId: asset.buildId,
      cacheType: asset.isFetch ? 'fetch' : 'cache',
    });
    const url = `${endpoint}/${bucket}/${objectKey}`;
    const body = await fs.promises.readFile(asset.fullPath);

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const response = await client.fetch(url, { method: 'PUT', body });
      if (response.ok) return;
      if (response.status === 403) {
        await response.body?.cancel();
        throw new R2CacheAccessDeniedError('R2 S3 credentials cannot write the cache bucket');
      }

      const retriable = response.status === 429 || response.status >= 500;
      if (!retriable || attempt === MAX_ATTEMPTS) {
        throw new Error(`PUT ${objectKey} failed: ${response.status} ${await response.text()}`);
      }
      await new Promise(resolve => setTimeout(resolve, 2 ** attempt * 250));
    }
  };

  const worker = async () => {
    for (let i = nextIndex++; i < assets.length; i = nextIndex++) {
      const asset = assets[i];
      await put(asset);
      done++;
      uploadedBytes += asset.size;
      report();
    }
  };

  // Finish in-flight S3 requests before changing upload transports.
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, assets.length) }, worker)
  );
  const failures = results.filter(result => result.status === 'rejected');
  const failure =
    failures.find(result => !(result.reason instanceof R2CacheAccessDeniedError)) ?? failures[0];
  if (failure) throw failure.reason;
  report(true);
  if (process.stdout.isTTY) process.stdout.write('\n');
}

/**
 * Wrangler path, used when no R2 S3 credentials are configured. Same 1100-objects-per-5
 * -minutes throttle OpenNext hits, but stdio is inherited so the progress is visible.
 */
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function uploadViaWrangler(
  assets: ICacheAsset[],
  bucketConfig: IR2BucketConfig,
  prefix: string,
  useOAuth = false
): Promise<void> {
  const objectList = assets.map(asset => ({
    key: computeCacheKey(asset.key, {
      prefix,
      buildId: asset.buildId,
      cacheType: asset.isFetch ? 'fetch' : 'cache',
    }),
    file: asset.fullPath,
  }));

  const listDir = fs.mkdtempSync(path.join(process.cwd(), '.open-next', 'r2-'));
  const childEnv = { ...hostEnvironment };
  if (useOAuth) delete childEnv.CLOUDFLARE_API_TOKEN;

  // `wrangler r2 bulk put` aborts the whole run on one failed object and has no retry,
  // so one transient "Failed to fetch" in ~5 GB restarted the deploy from zero.
  // Upload in chunks and retry only the chunk that failed (re-putting an object is idempotent).
  try {
    for (let start = 0; start < objectList.length; start += WRANGLER_CHUNK_SIZE) {
      if (start > 0) await wait(WRANGLER_CHUNK_MIN_MS);
      const chunk = objectList.slice(start, start + WRANGLER_CHUNK_SIZE);
      const listFile = path.join(listDir, `bulk-list-${start}.json`);
      fs.writeFileSync(listFile, JSON.stringify(chunk));
      const args = [
        'wrangler',
        'r2',
        'bulk',
        'put',
        bucketConfig.bucket,
        '--remote',
        '--filename',
        listFile,
        '--concurrency',
        String(WRANGLER_CONCURRENCY),
      ];
      if (bucketConfig.jurisdiction) args.push('--jurisdiction', bucketConfig.jurisdiction);

      let attempt = 1;
      while (spawnSync('npx', args, { stdio: 'inherit', env: childEnv }).status !== 0) {
        if (attempt >= WRANGLER_CHUNK_ATTEMPTS) throw new Error('wrangler r2 bulk put failed');
        attempt++;
        await wait(WRANGLER_RETRY_WAIT_MS);
        console.log(
          `  ⚠ Cache chunk ${start}-${start + chunk.length} failed; retry ${attempt}/${WRANGLER_CHUNK_ATTEMPTS}`
        );
      }
    }
  } finally {
    fs.rmSync(listDir, { recursive: true, force: true });
  }
}

export async function populateR2Cache(): Promise<void> {
  const cacheDir = path.join(process.cwd(), '.open-next', 'cache');
  const wranglerConfig = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'wrangler.json'), 'utf8')
  );
  const bucketConfig = readBucketConfig(wranglerConfig);
  const prefix = resolvePrefix(wranglerConfig);

  const assets = collectCacheAssets(cacheDir);
  if (assets.length === 0) {
    console.log('  → No incremental cache assets to upload');
    return;
  }

  const totalBytes = assets.reduce((sum, a) => sum + a.size, 0);
  // A key scoped to the cache bucket (R2_CACHE_*) uses the S3 API, which has no REST rate limit.
  // The media key cannot write this bucket, so it only reaches the slow wrangler fallback below.
  const credentials = resolveR2S3Credentials();

  console.log(
    `  → ${assets.length} cache objects (${formatBytes(totalBytes)}) → r2://${bucketConfig.bucket}/${prefix}`
  );

  if (!credentials) {
    console.log(
      '  ⚠ R2 S3 credentials not set (CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).'
    );
    console.log('  ⚠ Falling back to wrangler, which is rate limited to 1100 objects / 5 min.');
    await uploadViaWrangler(assets, bucketConfig, prefix);
    return;
  }

  const concurrency = Math.max(1, Number(process.env.R2_UPLOAD_CONCURRENCY) || DEFAULT_CONCURRENCY);
  try {
    await uploadViaS3(assets, {
      client: new AwsClient({
        accessKeyId: credentials.accessKeyId,
        secretAccessKey: credentials.secretAccessKey,
        service: 's3',
        region: 'auto',
      }),
      endpoint: buildEndpoint(credentials.accountId, bucketConfig.jurisdiction),
      bucket: bucketConfig.bucket,
      prefix,
      concurrency,
    });
  } catch (error) {
    if (!(error instanceof R2CacheAccessDeniedError)) throw error;
    console.log('  ⚠ Media S3 credentials cannot write the cache; using Wrangler OAuth.');
    await uploadViaWrangler(assets, bucketConfig, prefix, true);
  }
}

const isDirectRun =
  process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isDirectRun) {
  populateR2Cache().catch(error => {
    console.error(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
