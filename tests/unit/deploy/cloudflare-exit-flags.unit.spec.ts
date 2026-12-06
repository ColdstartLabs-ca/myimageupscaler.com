import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The *_ON_D1 / *_ON_DO flags were removed with Supabase (AC-10). Cloudflare is the only data
// authority, so no code path or Worker config may read or set one again.
const roots = ['app', 'server', 'lib', 'shared', 'workers', 'client', 'middleware.ts'];
const configs = [
  'wrangler.json',
  'wrangler.toml',
  'wrangler.preview.json',
  'wrangler.perf-preview.json',
];
const source = /\.(ts|tsx|mjs|js)$/;
const flag = /\b[A-Z][A-Z0-9_]*_ON_(?:D1|DO)\b/;

function files(path: string): string[] {
  if (source.test(path)) return [path];
  return readdirSync(path, { recursive: true, encoding: 'utf8' })
    .filter(file => source.test(file) && !file.includes('node_modules'))
    .map(file => join(path, file));
}

describe('removed Cloudflare exit flags', () => {
  it('leaves no *_ON_D1 or *_ON_DO token in runtime roots', () => {
    const offenders = roots
      .flatMap(files)
      .filter(file => !file.endsWith('cloudflare-exit-flags.unit.spec.ts'))
      .filter(file => flag.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('leaves no *_ON_D1 or *_ON_DO token in Wrangler configs', () => {
    const offenders = configs.filter(file => {
      try {
        return flag.test(readFileSync(file, 'utf8'));
      } catch {
        return false;
      }
    });
    expect(offenders).toEqual([]);
  });
});
