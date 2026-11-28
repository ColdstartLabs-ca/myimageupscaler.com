import { describe, expect, it, vi } from 'vitest';

vi.mock('@shared/config/env', () => ({
  clientEnv: { PRIMARY_DOMAIN: 'myimageupscaler.com' },
  serverEnv: { ENV: 'test' },
}));

import { readFileSync } from 'node:fs';
import { GET } from '@/app/sitemap-static.xml/route';

const lastmods = (xml: string): string[] =>
  [...xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map(match => match[1]);

describe('sitemap-static.xml', () => {
  it('emits the same lastmod on repeated requests instead of the request time', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
      const first = await (await GET()).text();
      vi.setSystemTime(new Date('2027-02-01T12:34:56.000Z'));
      const second = await (await GET()).text();

      expect(first).toBe(second);
      expect(new Set(lastmods(first)).size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses a valid ISO date that is not in the future', async () => {
    const [lastmod] = lastmods(await (await GET()).text());
    const parsed = new Date(lastmod!);
    expect(parsed.toISOString()).toBe(lastmod);
    expect(parsed.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('exports only valid App Router route fields', () => {
    // next build type-checks route.ts exports; any extra export fails the build.
    const source = readFileSync('app/sitemap-static.xml/route.ts', 'utf8');
    const exported = [...source.matchAll(/^export (?:async )?(?:const|function) (\w+)/gm)].map(
      match => match[1]
    );
    expect(exported).toEqual(['GET']);
  });
});
