import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const wrangler = JSON.parse(read('wrangler.json')) as {
  vars: Record<string, string>;
  d1_databases: { binding: string; database_name: string; database_id: string }[];
};
const preview = JSON.parse(read('scripts/cloudflare-exit/preview/wrangler.json')) as {
  vars: Record<string, string>;
};
const flags = Object.keys(preview.vars).filter(name => /_ON_(D1|DO)$/.test(name));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('production cutover wrangler.json', () => {
  it('binds both D1 databases with their migration directories', () => {
    const byBinding = Object.fromEntries(wrangler.d1_databases.map(db => [db.binding, db]));
    expect(byBinding.APP_DB).toMatchObject({
      database_name: 'myimageupscaler-app',
      migrations_dir: 'd1/migrations',
    });
    expect(byBinding.CUTOVER_INBOX).toMatchObject({
      database_name: 'myimageupscaler-cutover-inbox',
      migrations_dir: 'd1/inbox-migrations',
    });
  });

  it('ships either a real D1 id or the explicit placeholder that the deploy preflight rejects', () => {
    for (const db of wrangler.d1_databases) {
      expect(db.database_id).toMatch(/^(?:[0-9a-f-]{36}|REPLACE_WITH_[A-Z_]+_ID)$/);
    }
  });

  it('keeps Supabase the write authority until promotion, or enables the whole flag set after it', () => {
    expect(wrangler.vars.CUTOVER_WRITE_LEASES).toBe('1');
    if (wrangler.vars.WRITE_AUTHORITY === 'cloudflare') {
      expect(wrangler.vars.CREDIT_AUTHORITY_NAME).toBeTruthy();
      expect(flags.filter(flag => wrangler.vars[flag] !== '1')).toEqual([]);
      return;
    }
    expect(wrangler.vars.WRITE_AUTHORITY).toBe('supabase');
    expect(wrangler.vars.CREDIT_AUTHORITY_NAME).toBeUndefined();
    expect(Object.keys(wrangler.vars).filter(name => /_ON_(D1|DO)$/.test(name))).toEqual([]);
    expect(wrangler.vars.CUTOVER_IMPORT_AUTHORITY_NAME).toBeTruthy();
  });

  it('needs no R2 binding beyond the incremental cache: uploads use S3 keys and the fixed buckets', () => {
    expect(
      (JSON.parse(read('wrangler.json')) as { r2_buckets: { binding: string }[] }).r2_buckets
    ).toEqual([expect.objectContaining({ binding: 'NEXT_INC_CACHE_R2_BUCKET' })]);
  });
});

describe('deploy preflight cutover guard', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

  function preflight(config: object, env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'cutover-preflight-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'wrangler.json'), JSON.stringify(config));
    return spawnSync(
      'bash',
      [
        '-c',
        `source scripts/deploy/common.sh; source scripts/deploy/steps/01-preflight.sh; PROJECT_ROOT="${dir}" _check_cutover_config`,
      ],
      { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' }
    );
  }

  const id = '68488efa-6131-4933-8139-fe1cda8524b7';
  const ready = (vars: Record<string, string>) => ({
    d1_databases: [{ binding: 'APP_DB', database_id: id }],
    vars,
  });

  it('blocks a placeholder D1 id', () => {
    const result = preflight({ d1_databases: [{ binding: 'APP_DB', database_id: 'REPLACE_ME' }] });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('placeholder');
  });

  it('blocks the committed wrangler.json while it still has placeholder ids', () => {
    // After the cutover the committed config names Cloudflare, which needs the bridge build flags.
    const result = preflight(JSON.parse(read('wrangler.json')), {
      NEXT_PUBLIC_ENABLE_NATIVE_SESSION_BRIDGE: 'true',
      NEXT_PUBLIC_ENABLE_NATIVE_OAUTH: 'true',
    });
    const placeholder = wrangler.d1_databases.some(db => !uuid.test(db.database_id));
    expect(result.status === 0).toBe(!placeholder);
  });

  it('blocks a D1 writer flag while Supabase is the write authority', () => {
    const result = preflight(ready({ WRITE_AUTHORITY: 'supabase', CHECKOUT_ON_D1: '1' }));
    expect(result.status).not.toBe(0);
  });

  it('accepts the Supabase-authority state with all flags off', () => {
    expect(preflight(ready({ WRITE_AUTHORITY: 'supabase' })).status).toBe(0);
  });

  it('requires the build-time session bridge once Cloudflare is the authority', () => {
    const config = ready({ WRITE_AUTHORITY: 'cloudflare', CREDIT_AUTHORITY_NAME: 'production' });
    expect(preflight(config).status).not.toBe(0);
    expect(
      preflight(config, {
        NEXT_PUBLIC_ENABLE_NATIVE_SESSION_BRIDGE: 'true',
        NEXT_PUBLIC_ENABLE_NATIVE_OAUTH: 'true',
      }).status
    ).toBe(0);
  });
});

describe('deploy steps for the cutover', () => {
  it('applies D1 migrations idempotently with the OAuth session, after the Supabase migrations', () => {
    const script = read('scripts/deploy/steps/00-database-migrations.sh');
    expect(script).toContain('migrations apply "$binding" --remote');
    expect(script).toContain('env -u CLOUDFLARE_API_TOKEN');
    expect(script).not.toContain('d1 execute');
    expect(script.indexOf('apply_d1_migrations\n')).toBeGreaterThan(
      script.indexOf('Production database migrations synchronized')
    );
  });

  it('verifies D1, the operator endpoint (401 without a token) and health', () => {
    const script = read('scripts/deploy/steps/06-verify.sh');
    expect(script).toContain('_verify_d1_reachable');
    expect(script).toContain('_verify_operator_endpoint "$url"');
    expect(script).toContain('"$code" != "401"');
    expect(script).toContain('/api/health');
  });

  it('builds the cutover version with every preview flag and the bridge build flags', () => {
    const script = read('scripts/deploy/cutover-version.sh');
    expect(script).toContain('versions upload');
    expect(script).toContain('_ON_(D1|DO)$');
    expect(script).toContain('NEXT_PUBLIC_ENABLE_NATIVE_SESSION_BRIDGE=true');
    expect(script).toContain('--var WRITE_AUTHORITY:cloudflare');
    expect(script).not.toContain('versions deploy --yes');
    expect(flags.length).toBeGreaterThan(40);
  });
});
