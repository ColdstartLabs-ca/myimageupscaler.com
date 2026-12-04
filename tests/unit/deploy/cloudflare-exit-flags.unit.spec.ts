import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The preview Worker config is the cutover flag set: a runtime flag missing here would leave
// that writer on Supabase after promotion (for example credit-pack grants or webhook receipts).
const roots = ['app', 'server', 'lib', 'shared', 'workers', 'worker.mjs', 'middleware.ts'];
const source = /\.(ts|tsx|mjs|js)$/;

function files(path: string): string[] {
  if (source.test(path)) return [path];
  return readdirSync(path, { recursive: true, encoding: 'utf8' })
    .filter(file => source.test(file) && !file.includes('node_modules'))
    .map(file => join(path, file));
}

describe('Cloudflare exit flags', () => {
  it('enables every *_ON_D1 and *_ON_DO flag the runtime reads', () => {
    const used = new Set(
      roots
        .flatMap(files)
        .flatMap(
          file => readFileSync(file, 'utf8').match(/\b[A-Z][A-Z0-9_]*_ON_(?:D1|DO)\b/g) ?? []
        )
    );
    const { vars } = JSON.parse(
      readFileSync('scripts/cloudflare-exit/preview/wrangler.json', 'utf8')
    ) as { vars: Record<string, string> };

    expect(used.size).toBeGreaterThan(30);
    expect([...used].filter(flag => vars[flag] !== '1').sort()).toEqual([]);
  });
});
