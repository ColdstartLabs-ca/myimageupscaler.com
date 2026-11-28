import { revalidatePath } from 'next/cache';
import { SUPPORTED_LOCALES } from '@/i18n/config';

type IIncrementalCacheScope = { incrementalCache?: { delete: (key: string) => Promise<void> } };

/**
 * Invalidate the rendered pages for a blog post across every locale.
 *
 * Blog posts render from `app/[locale]/blog/[slug]/page.tsx` — a `force-static` route.
 * There is no non-locale `app/blog` route, so `revalidatePath('/blog/my-slug')` matches
 * nothing. The locale segment has to be spelled out for the invalidation to land.
 *
 * `revalidatePath` purges by `_N_T_` tag only. A tag miss leaves the OpenNext cached HTML
 * in place for the whole `revalidate` window, so the R2 + per-colo entries are also
 * deleted directly. `globalThis.incrementalCache` exists only inside the OpenNext worker.
 */
export async function revalidateBlogPaths(slug: string): Promise<void> {
  for (const locale of SUPPORTED_LOCALES) {
    revalidatePath(`/${locale}/blog/${slug}`);
    revalidatePath(`/${locale}/blog`);
  }

  const cache = (globalThis as IIncrementalCacheScope).incrementalCache;
  if (!cache) return;
  const keys = [...SUPPORTED_LOCALES.map(locale => `/${locale}/blog/${slug}`), `/blog/${slug}`];
  await Promise.all(
    keys.map(key =>
      cache.delete(key).catch(error => {
        console.error('[blog-revalidate] incremental cache delete failed', key, error);
      })
    )
  );
}
