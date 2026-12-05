import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyIsolatedTestEnv, buildIsolatedTestEnv } from '../../helpers/test-env-isolation';

// Synthetic values only.
const maliciousInherited = {
  PATH: '/usr/bin',
  HOME: '/home/tester',
  TEST_PORT: '3456',
  ENV: 'production',
  NEXT_PUBLIC_ENV: 'production',
  STRIPE_SECRET_KEY: 'sk_live_synthetic',
  REPLICATE_API_TOKEN: 'r8_synthetic',
  BREVO_API_KEY: 'xkeysib-synthetic',
  CLOUDFLARE_API_TOKEN: 'cf-synthetic',
  ALLOW_PRODUCTION_TESTS: 'true',
};

describe('buildIsolatedTestEnv', () => {
  it('drops every inherited production credential and provider key', () => {
    const env = buildIsolatedTestEnv(maliciousInherited, undefined);

    expect(Object.values(env).join('\n')).not.toMatch(/sk_live_|r8_|xkeysib/);
    for (const key of [
      'REPLICATE_API_TOKEN',
      'BREVO_API_KEY',
      'CLOUDFLARE_API_TOKEN',
      'ALLOW_PRODUCTION_TESTS',
    ]) {
      expect(env).not.toHaveProperty(key);
    }
    expect(env).toMatchObject({
      PATH: '/usr/bin',
      HOME: '/home/tester',
      TEST_PORT: '3456',
      ENV: 'test',
      NEXT_PUBLIC_ENV: 'test',
      PLAYWRIGHT_TEST: 'true',
      STRIPE_SECRET_KEY: 'sk_test_dummy_key',
      NEXT_PUBLIC_BASE_URL: 'https://myimageupscaler.com',
    });
  });

  it.each([
    ['a live Stripe key', { STRIPE_WEBHOOK_SECRET: 'sk_live_synthetic' }],
    ['a restricted live key', { OTHER_KEY: 'rk_live_synthetic' }],
  ])(
    'fails closed when .env.test contains %s, even with ENV=test and an override',
    (_l, unsafe) => {
      expect(() =>
        buildIsolatedTestEnv(maliciousInherited, {
          ENV: 'test',
          ALLOW_PRODUCTION_TESTS: 'true',
          ...unsafe,
        })
      ).toThrow(/Unsafe test environment/);
    }
  );

  it('never lets .env.test override the forced test-mode flags', () => {
    const env = buildIsolatedTestEnv({}, { ENV: 'development', STRIPE_SECRET_KEY: 'sk_test_real' });
    expect(env.ENV).toBe('test');
    expect(env.STRIPE_SECRET_KEY).toBe('sk_test_dummy_key');
  });
});

describe('applyIsolatedTestEnv', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'miu-env-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('replaces the target environment in place', () => {
    const target: Record<string, string | undefined> = { ...maliciousInherited };
    applyIsolatedTestEnv(target, path.join(dir, '.env.test'));
    expect(target).not.toHaveProperty('REPLICATE_API_TOKEN');
    expect(target.STRIPE_SECRET_KEY).toBe('sk_test_dummy_key');
  });

  it('refuses an unsafe .env.test file before mutating anything', () => {
    const file = path.join(dir, '.env.test');
    writeFileSync(file, 'STRIPE_SECRET_KEY=sk_live_synthetic\nENV=test\n');
    const target: Record<string, string | undefined> = { PATH: '/usr/bin' };
    expect(() => applyIsolatedTestEnv(target, file)).toThrow(/Unsafe test environment/);
    expect(target).toEqual({ PATH: '/usr/bin' });
  });

  // The same CLI scripts/dev-test.sh runs right before `next dev`.
  const runServerGuard = (env: Record<string, string>, cwd = dir) =>
    // Run node by absolute path: the env under test sets PATH=/usr/bin, and CI has no
    // node there, so tsx's `#!/usr/bin/env node` shebang would exit 127.
    spawnSync(
      process.execPath,
      [
        path.resolve('node_modules/tsx/dist/cli.mjs'),
        path.resolve('tests/helpers/test-env-isolation.ts'),
      ],
      {
        cwd,
        env: { PATH: process.env.PATH ?? '', HOME: dir, ...env },
        encoding: 'utf8',
      }
    );

  it('dev server entrypoint guard exits non-zero for production and Next-auto-loaded env files', () => {
    writeFileSync(
      path.join(dir, '.env.test'),
      'ENV=test\nSTRIPE_WEBHOOK_SECRET=sk_live_synthetic\n'
    );
    const prod = runServerGuard({ ENV: 'test' });
    expect(prod.status).toBe(1);
    expect(prod.stderr).toMatch(/Unsafe test environment/);

    rmSync(path.join(dir, '.env.test'));
    writeFileSync(path.join(dir, '.env.local'), 'REPLICATE_API_TOKEN=r8_synthetic\n');
    const autoLoaded = runServerGuard({ ENV: 'test' });
    expect(autoLoaded.status).toBe(1);
    expect(autoLoaded.stderr).toMatch(/\.env\.local would be auto-loaded/);
  });

  // Exit status + no safety error; benign runtime warnings (e.g. Node 26 DEP0205) are allowed.
  it('dev server entrypoint guard passes the isolated environment', () => {
    const mock = runServerGuard(maliciousInherited);
    expect(mock.stderr).not.toMatch(/Unsafe test environment|refused/i);
    expect(mock.status).toBe(0);
  });

  // Blockers 3 + 5: explicit allowlists, no prefix or token-pattern trust.
  it('drops opaque provider/auth keys from .env.test and from inherited runner prefixes', () => {
    const env = buildIsolatedTestEnv(
      {
        PATH: '/usr/bin',
        TEST_WORKER_INDEX: '1',
        TEST_PARALLEL_INDEX: '0',
        TEST_AUTH_TOKEN: 'opaque-inherited-synthetic',
        PW_OPAQUE_TOKEN: 'opaque-inherited-synthetic',
        PLAYWRIGHT_SERVICE_ACCESS_TOKEN: 'opaque-inherited-synthetic',
        DEBUG_TOKEN: 'opaque-inherited-synthetic',
        LC_SECRET: 'opaque-inherited-synthetic',
        XDG_TOKEN: 'opaque-inherited-synthetic',
        MIU_TEST_ENV_ISOLATED: '1',
      },
      {
        NEXT_PUBLIC_APP_NAME: 'MyImageUpscaler',
        REPLICATE_API_TOKEN: 'opaque-file-synthetic',
        CLOUDFLARE_API_TOKEN: 'opaque-file-synthetic',
        GEMINI_API_KEY: 'opaque-file-synthetic',
        STRIPE_WEBHOOK_SECRET: 'opaque-file-synthetic',
        TEST_AUTH_TOKEN: 'opaque-file-synthetic',
        OPAQUE: 'opaque-file-synthetic',
      }
    );
    expect(Object.values(env).join('\n')).not.toMatch(/opaque-/);
    expect(env).toMatchObject({
      PATH: '/usr/bin',
      TEST_WORKER_INDEX: '1',
      TEST_PARALLEL_INDEX: '0',
      NEXT_PUBLIC_APP_NAME: 'MyImageUpscaler',
    });
  });

  // Blocker 4: Next.js must never auto-load an env file the guard did not sanitize.
  it('forces NODE_ENV=development so Next.js never selects the unsanitized .env.test', () => {
    expect(buildIsolatedTestEnv({ NODE_ENV: 'test' }, { NODE_ENV: 'test' }).NODE_ENV).toBe(
      'development'
    );
  });

  describe('dev:test launcher', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), 'miu-launch-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    // Runs the real installed @next/env loader inside the launched child, like `next dev` does.
    const probe = `const { loadEnvConfig } = require(${JSON.stringify(
      path.resolve('node_modules/@next/env')
    )}); const r = loadEnvConfig(process.cwd(), true, { info() {}, error() {} }); console.log('PROBE ' + JSON.stringify({ token: process.env.REPLICATE_API_TOKEN ?? null, inherited: process.env.CLOUDFLARE_API_TOKEN ?? null, nodeEnv: process.env.NODE_ENV, loaded: r.loadedEnvFiles.map(f => f.path) }));`;
    const launch = (inherited: Record<string, string>) =>
      spawnSync(
        path.resolve('node_modules/.bin/tsx'),
        [path.resolve('tests/helpers/test-env-isolation.ts'), process.execPath, '-e', probe],
        {
          cwd: dir,
          env: { PATH: process.env.PATH ?? '', HOME: dir, ...inherited },
          encoding: 'utf8',
        }
      );
    const probed = (stdout: string) => {
      const line = stdout.split('\n').find(l => l.startsWith('PROBE '));
      return line ? JSON.parse(line.slice(6)) : null;
    };

    it('launches the app command only inside the sanitized environment', () => {
      writeFileSync(
        path.join(dir, '.env.test'),
        'NODE_ENV=test\nREPLICATE_API_TOKEN=opaque-file-synthetic\n'
      );
      const run = launch({
        MIU_TEST_ENV_ISOLATED: '1',
        CLOUDFLARE_API_TOKEN: 'opaque-inherited-synthetic',
        NODE_ENV: 'test',
      });
      expect(run.status).toBe(0);
      expect(probed(run.stdout)).toEqual({
        token: null,
        inherited: null,
        nodeEnv: 'development',
        loaded: [],
      });
    });

    it('scripts/dev-test.sh never sources .env.test and guards before cleanup and launch', () => {
      const script = readFileSync(path.resolve('scripts/dev-test.sh'), 'utf8');
      expect(script).not.toMatch(/^\s*(source|\.)\s/m);
      expect(script).not.toContain('MIU_TEST_ENV_ISOLATED');
      const guard = script.indexOf('if ! $ISOLATE; then');
      expect(guard).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(script.indexOf('rm -'));
      expect(script).toMatch(/^exec \$ISOLATE npx next dev /m);
      expect(script).toMatch(/^exec \$ISOLATE npx next dev --webpack /m);
      expect(script.match(/next dev/g)).toHaveLength(1);
    });

    it('refuses before launch when a Next.js auto-loaded file such as .env.test.local exists', () => {
      writeFileSync(
        path.join(dir, '.env.test.local'),
        'REPLICATE_API_TOKEN=opaque-file-synthetic\n'
      );
      const run = launch({ NODE_ENV: 'test' });
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/\.env\.test\.local would be auto-loaded/);
      expect(probed(run.stdout)).toBeNull();
    });
  });
});
