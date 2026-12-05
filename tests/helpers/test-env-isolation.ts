/**
 * Test environment boundary. Every Playwright run, the `yarn dev:test` server and every
 * helper goes through here first, so no test can reach production no matter what the invoking
 * shell (e.g. deploy.sh after `load-env.sh --prod`) or `.env.test` contains. There is
 * deliberately no "allow production" switch.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'dotenv';

type IEnv = Record<string, string | undefined>;

// Exact names only (no prefixes): shell basics plus the Playwright runner/worker keys.
const INHERITED_NAMES = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'COLORTERM',
  'TMPDIR',
  'TZ',
  'CI',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR',
  'FORCE_COLOR',
  'NO_COLOR',
  'DEBUG',
  'DEBUG_COLORS',
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'NW_QA_ARTIFACTS',
  'PWDEBUG',
  'PW_DISABLE_TS_ESM',
  'PLAYWRIGHT_BROWSERS_PATH',
  'TEST_WORKER_INDEX',
  'TEST_PARALLEL_INDEX',
  'TEST_PORT',
  'TEST_WRANGLER_PORT',
]);

// Non-secret `.env.test` keys.
const ENV_TEST_FILE_NAMES = new Set([
  'NEXT_PUBLIC_GOOGLE_CLIENT_ID',
  'NEXT_PUBLIC_FACEBOOK_CLIENT_ID',
  'NEXT_PUBLIC_AZURE_CLIENT_ID',
  'NEXT_PUBLIC_ENABLE_GOOGLE_OAUTH',
  'NEXT_PUBLIC_ENABLE_AZURE_OAUTH',
  'NEXT_PUBLIC_ADMIN_EMAIL',
  'NEXT_PUBLIC_APP_NAME',
]);

const FORCED = {
  // `next dev` would load .env.test(.local) under NODE_ENV=test; development files are refused below.
  NODE_ENV: 'development',
  ENV: 'test',
  NEXT_PUBLIC_ENV: 'test',
  PLAYWRIGHT_TEST: 'true',
  STRIPE_SECRET_KEY: 'sk_test_dummy_key',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
  // Shared by the runner (tests/helpers/auth.ts) and the server (lib/middleware/auth.ts).
  TEST_AUTH_TOKEN: 'test_auth_token_for_testing_only',
  // Public canonical origin the SEO guard asserts; previously leaked in from the deploy shell.
  NEXT_PUBLIC_BASE_URL: 'https://myimageupscaler.com',
};

// Every file `@next/env` loadEnvConfig can pick up for any NODE_ENV, except `.env.test`,
// which only NODE_ENV=test selects (NODE_ENV is forced to development).
const NEXT_AUTO_ENV_FILES = [
  '.env',
  '.env.local',
  '.env.development',
  '.env.development.local',
  '.env.test.local',
  '.env.production',
  '.env.production.local',
];

function unsafe(reason: string): Error {
  return new Error(`Unsafe test environment: ${reason}.`);
}

function productionClaim(value: string): string | null {
  if (/^(sk_live_|rk_live_)/.test(value)) return 'is a hosted/live credential';
  return null;
}

/**
 * One deterministic test environment: allowlisted shell/runner keys + allowlisted
 * `.env.test` keys + forced test flags. Everything else is dropped, never merged.
 */
export function buildIsolatedTestEnv(inherited: IEnv, envTestFile: IEnv | undefined): IEnv {
  const pick = (source: IEnv, names: Set<string>) =>
    Object.fromEntries(
      Object.entries(source).filter(([name, value]) => value !== undefined && names.has(name))
    );
  const env: IEnv = {
    ...pick(inherited, INHERITED_NAMES),
    ...pick(envTestFile ?? {}, ENV_TEST_FILE_NAMES),
    ...FORCED,
  };

  // A production value anywhere in .env.test (even a dropped key) means the file is unsafe.
  for (const [name, value] of [...Object.entries(envTestFile ?? {}), ...Object.entries(env)]) {
    const claim = value ? productionClaim(value) : null;
    if (claim) throw unsafe(`${name} ${claim}`);
  }
  return env;
}

/**
 * Final check of an already-built environment before `next dev` starts. Next.js would
 * silently fill missing keys from its auto-loaded files, breaking the sanitized env.
 */
export function assertIsolatedRuntimeEnv(env: IEnv = process.env, cwd = process.cwd()): void {
  for (const file of NEXT_AUTO_ENV_FILES) {
    if (existsSync(path.join(cwd, file))) throw unsafe(`${file} would be auto-loaded by Next.js`);
  }
  if (env.NODE_ENV !== 'development') throw unsafe('NODE_ENV must be development');
  for (const [name, value] of Object.entries(env)) {
    const claim = value ? productionClaim(value) : null;
    if (claim) throw unsafe(`${name} ${claim}`);
  }
}

/** Replaces `target` (process.env by default) in place with the isolated environment. */
export function applyIsolatedTestEnv(target: IEnv = process.env, envTestPath = '.env.test'): void {
  const fileEnv = existsSync(envTestPath) ? parse(readFileSync(envTestPath)) : undefined;
  const env = buildIsolatedTestEnv(target, fileEnv);
  assertIsolatedRuntimeEnv(env, path.dirname(path.resolve(envTestPath)));
  for (const name of Object.keys(target)) delete target[name];
  Object.assign(target, env);
}

// CLI used by scripts/dev-test.sh: `tsx test-env-isolation.ts [command...]` builds the same
// isolated environment as playwright.config.ts, then runs `command` only inside it.
if (process.argv[1]?.endsWith('test-env-isolation.ts')) {
  try {
    applyIsolatedTestEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  const [command, ...args] = process.argv.slice(2);
  if (command) {
    const child = spawnSync(command, args, { stdio: 'inherit', env: process.env });
    process.exit(child.status ?? 1);
  }
}
