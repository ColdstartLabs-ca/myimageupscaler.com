import { defineCloudflareConfig, getCloudflareContext } from '@opennextjs/cloudflare';
import purgeCache from '@opennextjs/cloudflare/overrides/cache-purge/index';
import r2IncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache';
import { withRegionalCache } from '@opennextjs/cloudflare/overrides/incremental-cache/regional-cache';
import doQueue from '@opennextjs/cloudflare/overrides/queue/do-queue';
import doShardedTagCache from '@opennextjs/cloudflare/overrides/tag-cache/do-sharded-tag-cache';

const nonBlockingDoQueue: typeof doQueue = {
  name: 'durable-queue-non-blocking',
  send: async msg => {
    const { env, ctx } = getCloudflareContext();
    // Missing binding must still throw, so the interceptor falls back to a live render
    // instead of serving a stale page that never revalidates (2026-08-31 outage class).
    if (!env.NEXT_CACHE_DO_QUEUE) {
      throw new Error('[isr-queue] NEXT_CACHE_DO_QUEUE binding is missing');
    }
    ctx.waitUntil(
      doQueue.send(msg).catch(error => console.error('[isr-queue] revalidation send failed', error))
    );
  },
};

const regionalCache = withRegionalCache(r2IncrementalCache, {
  mode: 'long-lived',
  // Pages with revalidate = false would otherwise leave the per-colo copy after 30 minutes.
  defaultLongLivedTtlSec: 2592000,
  // Regional hits skip the tag DO; revalidatePath purges them by cache-tag via cachePurge below.
  bypassTagCacheOnCacheHit: true,
  // cachePurge flips this default to false; keep refreshing each region from R2 on hits
  // so timed ISR revalidation reaches every data center, not only the one that rendered.
  shouldLazilyUpdateOnCacheHit: true,
});

// On an R2 hit the regional cache returns the same `value` it writes to the per-colo copy
// in ctx.waitUntil. cacheInterceptor's getTagsFromValue then deletes x-next-cache-tags from
// it in place, so a late tag read stores cache-tag `/en/blog/<slug>` and the `_N_T_` purge
// from revalidatePath never matches. Hand the interceptor its own headers object instead.
const regionalGet = regionalCache.get.bind(regionalCache);
regionalCache.get = (async (key: string, cacheType?: 'cache' | 'fetch' | 'composable') => {
  const entry = await regionalGet(key, cacheType);
  const value = entry?.value as { meta?: { headers?: Record<string, unknown> } } | undefined;
  if (!value?.meta?.headers) return entry;
  return {
    ...entry,
    value: { ...value, meta: { ...value.meta, headers: { ...value.meta.headers } } },
  };
}) as typeof regionalCache.get;

export default defineCloudflareConfig({
  incrementalCache: regionalCache,
  // Required by bypassTagCacheOnCacheHit; needs CACHE_PURGE_API_TOKEN + CACHE_PURGE_ZONE_ID Worker secrets.
  cachePurge: purgeCache({ type: 'direct' }),
  // The queue handles expiry; revalidatePath needs a persistent tag store too.
  tagCache: doShardedTagCache({ baseShardSize: 4, regionalCache: false }),
  // The durable queue is the precondition for interception (2026-08-31 outage).
  // Send is fire-and-forget via ctx.waitUntil so stale hits do not wait on the DO RPC.
  queue: nonBlockingDoQueue,
  // Serve prerendered SSG/ISR responses from the incremental cache before the Next
  // server bundle loads. The queue above makes this safe; preview acceptance
  // (`docs/PRDs/done/platform/opennext-revalidation-queue.md` §5.5/§7) gates production.
  enableCacheInterception: true,
});
