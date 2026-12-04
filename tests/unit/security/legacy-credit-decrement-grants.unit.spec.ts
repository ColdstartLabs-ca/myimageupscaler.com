import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const dockerAvailable = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const migration = 'supabase/migrations/20261204013217_revoke_browser_legacy_credit_decrement.sql';

it.runIf(dockerAvailable)(
  'removes effective browser EXECUTE grants from the legacy credit decrement',
  () => {
    const result = spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        'none',
        '--user',
        'postgres',
        '--entrypoint',
        'sh',
        '-i',
        'postgres:17-alpine',
        '-ec',
        "initdb -A trust -D /tmp/pg >/dev/null; pg_ctl -D /tmp/pg -o '-k /tmp -c listen_addresses=' -w start >/dev/null; psql -XqAt -h /tmp -d postgres -v ON_ERROR_STOP=1",
      ],
      {
        encoding: 'utf8',
        timeout: 45_000,
        input: `
          CREATE ROLE anon;
          CREATE ROLE authenticated;
          CREATE ROLE service_role;
          CREATE FUNCTION public.decrement_credits(uuid, integer)
              RETURNS integer LANGUAGE sql AS 'SELECT 0';
          GRANT EXECUTE ON FUNCTION public.decrement_credits(uuid, integer) TO service_role;
          REVOKE EXECUTE ON FUNCTION public.decrement_credits(uuid, integer) FROM anon, authenticated;

          SELECT has_function_privilege('anon', 'public.decrement_credits(uuid,integer)', 'EXECUTE'),
                 has_function_privilege('authenticated', 'public.decrement_credits(uuid,integer)', 'EXECUTE');
          ${readFileSync(migration, 'utf8')}
          SELECT has_function_privilege('anon', 'public.decrement_credits(uuid,integer)', 'EXECUTE'),
                 has_function_privilege('authenticated', 'public.decrement_credits(uuid,integer)', 'EXECUTE'),
                 has_function_privilege('service_role', 'public.decrement_credits(uuid,integer)', 'EXECUTE');
        `,
      }
    );

    expect(result.status, result.error?.message ?? result.stderr).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['t|t', 'f|f|t']);
  },
  50_000
);
