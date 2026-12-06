import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SERVER_ONLY_NAMESPACES, pickClientMessages } from '@/i18n/config';

const ROOTS = ['app', 'client', 'shared', 'lib'];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('client i18n messages', () => {
  it('drops server-only namespaces and keeps the rest', () => {
    const messages = { nav: { a: 'A' }, 'interactive-tools': {}, privacy: {}, terms: {} };
    expect(pickClientMessages(messages)).toEqual({ nav: { a: 'A' } });
  });

  // A client hook reading a dropped namespace would render raw keys in production.
  it('no client hook reads a server-only namespace', () => {
    const hook = new RegExp(
      `useTranslations\\(\\s*['"\`](${SERVER_ONLY_NAMESPACES.join('|')})[.'"\`]`
    );
    const offenders = ROOTS.flatMap(sourceFiles).filter(f => hook.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('every layout passes trimmed messages to NextIntlClientProvider', () => {
    for (const layout of ['app/[locale]/layout.tsx', 'app/(pseo)/layout.tsx']) {
      expect(readFileSync(layout, 'utf8')).toContain('messages={pickClientMessages(messages)}');
    }
  });
});
