/**
 * Outrank.so auto-publishing is decommissioned (2026-12 marketing turnaround PRD,
 * Phase 0 P0-2): no webhook route, no proxy worker, no secret upload. Blog posts
 * are written only through the in-repo blog-edit / blog-publish workflows.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');

describe('Outrank ingestion decommissioned', () => {
  it('has no webhook route, payload schema or proxy worker', () => {
    expect(existsSync(resolve(ROOT, 'app/api/webhooks/outrank'))).toBe(false);
    expect(existsSync(resolve(ROOT, 'shared/validation/outrank-webhook.schema.ts'))).toBe(false);
    expect(existsSync(resolve(ROOT, 'workers/outrank-proxy'))).toBe(false);
  });

  it('neither reads nor uploads OUTRANK_WEBHOOK_SECRET', () => {
    expect(read('shared/config/env.ts')).not.toContain('OUTRANK_WEBHOOK_SECRET');
    expect(read('scripts/deploy/steps/05-secrets.sh')).not.toContain('OUTRANK_WEBHOOK_SECRET');
    expect(read('scripts/deploy/steps/03-deploy.sh')).not.toContain('outrank');
  });
});
