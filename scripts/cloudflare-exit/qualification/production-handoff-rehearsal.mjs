// Full local rehearsal of production-handoff.mjs. Everything stays on this machine: the real verified
// backup restores into a network-isolated PostgreSQL container with wal_level=logical, and the production
// import handler (server/cloudflare/cutover-import.mjs) runs in Miniflare with D1 (every migration) and the
// CreditAuthority Durable Object. The driver runs as its real CLI. Output is aggregates only.
// Usage: node production-handoff-rehearsal.mjs [schema.sql.gz data.sql.gz]
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import pg from 'pg';
import {
  createSink,
  payerTables,
  r2Heads,
  runFinal,
  verifyPaying,
} from '../production-handoff.mjs';

const run = promisify(execFile);
const root = new URL('../../../', import.meta.url).pathname;
const backups = '/home/joao/projects/myimageupscaler.com/backups/backup_2026-12-04_18-08-37';
const [schemaArchive = backups + '.schema.sql.gz', dataArchive = backups + '.data.sql.gz'] =
  process.argv.slice(2);
const image = 'public.ecr.aws/supabase/postgres:17.6.1.156';
const token = randomUUID();
const started = Date.now();
const seconds = since => Number(((Date.now() - since) / 1000).toFixed(1));
const phases = {};
const phase = async (name, work) => {
  const at = Date.now();
  try {
    return await work();
  } finally {
    phases[name] = seconds(at);
  }
};

const scratch = await mkdtemp(join(tmpdir(), 'miu-prodhandoff-'));
const socket = join(scratch, 'socket');
const container = 'miu-prodhandoff-' + randomUUID().slice(0, 8);
let runtime;
let database;
let holder;
let containerStarted = false;
const children = new Set();

const psql = (input, { stream } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      'docker',
      [
        'exec',
        '-i',
        container,
        'psql',
        '-U',
        'supabase_admin',
        '-d',
        'postgres',
        '-q',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] }
    );
    let errors = '';
    child.stderr.on('data', chunk => (errors += chunk));
    child.once('close', code =>
      code === 0 ? resolve() : reject(new Error('psql failed: ' + errors.slice(0, 500)))
    );
    if (stream) stream(child.stdin);
    else child.stdin.end(input);
  });

// Keep only the COPY blocks of tables the cutover reads or replicates; the auth junk tables have no target here.
async function restoreData() {
  const wanted =
    /^COPY "(auth"\."(users|identities|sessions|refresh_tokens)|public"\.".+|private"\.".+)"/;
  const expected = {};
  await psql(null, {
    stream: async stdin => {
      stdin.write('SET session_replication_role = replica;\n');
      const lines = createInterface({
        input: createReadStream(dataArchive).pipe(createGunzip()),
        crlfDelay: Infinity,
      });
      let table = null;
      for await (const line of lines) {
        if (table === null && line.startsWith('COPY ')) {
          if (wanted.test(line)) {
            table = line.match(/^COPY ("[^"]+"\."[^"]+")/)[1].replaceAll('"', '');
            expected[table] = 0;
          } else table = false;
        }
        if (table) {
          if (!stdin.write(line + '\n')) await new Promise(resolve => stdin.once('drain', resolve));
          if (line === '\\.') table = null;
          else if (!line.startsWith('COPY ')) expected[table]++;
        } else if (line === '\\.') table = null;
      }
      stdin.end();
    },
  });
  return expected;
}

try {
  // 1. Source: isolated PostgreSQL with logical decoding, the real backup restored.
  await mkdir(socket);
  await chmod(socket, 0o777);
  await run(
    'docker',
    [
      'run',
      '--pull',
      'never',
      '--detach',
      '--name',
      container,
      '--network',
      'none',
      '--tmpfs',
      '/var/lib/postgresql/data:rw',
      '--mount',
      `type=bind,source=${socket},target=/qualification-socket`,
      '--env',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      '--env',
      'POSTGRES_PASSWORD=local-rehearsal',
      image,
      '-c',
      'unix_socket_directories=/var/run/postgresql,/qualification-socket',
      '-c',
      'wal_level=logical',
      '-c',
      'max_replication_slots=5',
      '-c',
      'max_wal_senders=5',
    ],
    { timeout: 30_000 }
  );
  containerStarted = true;
  for (let retry = 0; ; retry++) {
    try {
      await run(
        'docker',
        ['exec', container, 'pg_isready', '--host=127.0.0.1', '--username=supabase_admin'],
        { timeout: 2_000 }
      );
      break;
    } catch {
      assert(retry < 60, 'PostgreSQL did not become ready');
      await delay(500);
    }
  }
  const expected = await phase('restoreBackup', async () => {
    await psql(null, {
      stream: async stdin => createReadStream(schemaArchive).pipe(createGunzip()).pipe(stdin),
    });
    // The image ships a stub auth schema; add the GoTrue columns and tables the backup's COPY lists use.
    await psql(`
      ALTER TABLE auth.users
        ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz, ADD COLUMN IF NOT EXISTS email_change_token_new varchar,
        ADD COLUMN IF NOT EXISTS phone text, ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz,
        ADD COLUMN IF NOT EXISTS phone_change text DEFAULT '', ADD COLUMN IF NOT EXISTS phone_change_token varchar DEFAULT '',
        ADD COLUMN IF NOT EXISTS phone_change_sent_at timestamptz, ADD COLUMN IF NOT EXISTS email_change_token_current varchar DEFAULT '',
        ADD COLUMN IF NOT EXISTS email_change_confirm_status smallint DEFAULT 0, ADD COLUMN IF NOT EXISTS banned_until timestamptz,
        ADD COLUMN IF NOT EXISTS reauthentication_token varchar DEFAULT '', ADD COLUMN IF NOT EXISTS reauthentication_sent_at timestamptz,
        ADD COLUMN IF NOT EXISTS is_sso_user boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
        ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false;
      CREATE TABLE auth.identities (
        provider_id text NOT NULL, user_id uuid NOT NULL, identity_data jsonb NOT NULL, provider text NOT NULL,
        last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz, id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE auth.sessions (
        id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, created_at timestamptz,
        updated_at timestamptz, factor_id uuid, aal text, not_after timestamptz, refreshed_at timestamp, user_agent text,
        ip inet, tag text, oauth_client_id uuid, refresh_token_hmac_key text, refresh_token_counter bigint, scopes text);
      CREATE INDEX ON auth.sessions (user_id);
      CREATE INDEX ON auth.identities (user_id);
      ALTER TABLE auth.refresh_tokens ADD COLUMN IF NOT EXISTS parent varchar(255),
        ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE;`);
    return restoreData();
  });
  const connection = { host: socket, user: 'supabase_admin', database: 'postgres' };
  database = new pg.Pool({ ...connection, max: 8 });
  database.on('error', () => {});
  const restored = {};
  for (const table of [
    'auth.users',
    'auth.identities',
    'auth.sessions',
    'auth.refresh_tokens',
    'public.profiles',
    'public.credit_transactions',
    'public.subscriptions',
    'public.webhook_events',
    'public.saved_images',
    'public.auto_top_up_settings',
    'public.dispute_events',
    'public.processing_credit_reservations',
  ]) {
    restored[table] = (await database.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
    assert.equal(restored[table], expected[table], 'restored rows of ' + table);
  }
  const pgEnv = {
    MIU_REHEARSAL_PG: `postgresql://supabase_admin@localhost/postgres?host=${encodeURIComponent(socket)}`,
  };

  // 2. Destination: the production import handler in Miniflare, one D1 with every migration, one CreditAuthority.
  const authorityName = 'production-rehearsal';
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { CreditAuthority } from ${JSON.stringify(root + 'server/cloudflare/credit-authority.mjs')};
        import { handleCutoverImport } from ${JSON.stringify(root + 'server/cloudflare/cutover-import.mjs')};
        export default {
          async fetch(request, env) {
            const path = new URL(request.url).pathname;
            if (path === '/__operator/import') return handleCutoverImport(request, env);
            return new Response(null, { status: 404 });
          },
        };`,
      resolveDir: root,
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: ['cloudflare:*', 'node:*'],
    logLevel: 'error',
  });
  runtime = new Miniflare({
    script: outputFiles[0].text,
    modules: true,
    compatibilityDate: '2024-12-30',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
    d1Databases: ['APP_DB'],
    bindings: { CUTOVER_OPERATOR_TOKEN: token, CUTOVER_IMPORT_AUTHORITY_NAME: authorityName },
    port: 0,
  });
  const origin = (await runtime.ready).origin;
  const d1 = await runtime.getD1Database('APP_DB');
  const authority = (await runtime.getDurableObjectNamespace('CREDIT_AUTHORITY')).getByName(
    authorityName
  );
  const migrationDir = new URL('d1/migrations/', 'file://' + root);
  for (const file of (await readdir(migrationDir)).filter(name => name.endsWith('.sql')).sort()) {
    const sql = (await readFile(new URL(file, migrationDir), 'utf8')).replace(
      /('(?:[^']|'')*')|--.*$/gm,
      (m, literal) => literal ?? ''
    );
    const statements = [];
    let pending = '';
    for (const part of sql.split(';')) {
      pending += part + ';';
      if (/\bCREATE\s+TRIGGER\b/i.test(pending) && !/\bEND\s*;$/i.test(pending.trim())) continue;
      if (pending.replace(/;/g, '').trim()) statements.push(pending.trim());
      pending = '';
    }
    if (statements.length) await d1.batch(statements.map(value => d1.prepare(value)));
  }
  const tokenFile = join(scratch, 'operator-token');
  await writeFile(tokenFile, token, { mode: 0o600 });
  const checkpoint = async source =>
    d1
      .prepare('SELECT position FROM migration_checkpoints WHERE source=?')
      .bind(source)
      .first('position');

  // 3. The driver as a CLI.
  const cliPath = new URL('../production-handoff.mjs', import.meta.url).pathname;
  const common = ['--pg', 'MIU_REHEARSAL_PG'];
  const sinkArgs = ['--origin', origin, '--token-file', tokenFile];
  const cli = (args, { kill } = {}) =>
    new Promise(resolve => {
      const child = spawn('nice', ['-n', '10', 'node', cliPath, ...args], {
        env: { ...process.env, ...pgEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.add(child);
      let out = '';
      let err = '';
      child.stdout.on('data', chunk => (out += chunk));
      child.stderr.on('data', chunk => {
        err += chunk;
        process.stderr.write(chunk);
      });
      child.once('close', code => {
        children.delete(child);
        let json;
        try {
          json = JSON.parse(out);
        } catch {}
        resolve({ code, json, err: err.trim().split('\n').at(-1) });
      });
      kill?.(child);
    });

  // slot: holds the exported snapshot, so it runs for the whole snapshot phase.
  const slot = await phase('slot', async () => {
    holder = spawn('node', [cliPath, 'slot', ...common], {
      env: { ...process.env, ...pgEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    holder.stderr.on('data', chunk => process.stderr.write(chunk));
    return new Promise((resolve, reject) => {
      holder.stdout.on('data', chunk => {
        out += chunk;
        try {
          resolve(JSON.parse(out));
        } catch {}
      });
      holder.once('close', () => reject(new Error('slot exited early: ' + out)));
    });
  });
  assert(slot.created && slot.snapshotName && slot.consistentPoint);
  const again = await cli(['slot', ...common]);
  assert.equal(again.json?.created, false, 'a second slot call reuses the slot');
  const snapshotArgs = [
    'snapshot',
    ...common,
    ...sinkArgs,
    '--snapshot-name',
    slot.snapshotName,
    '--consistent-point',
    slot.consistentPoint,
  ];

  // 4. Snapshot, killed mid-way, then resumed.
  let killedAt;
  const killed = await phase('snapshotKilled', () =>
    cli(snapshotArgs, {
      kill: child => {
        (async () => {
          for (;;) {
            await delay(150);
            const position = await checkpoint('public.credit_state');
            if (position !== '0/0' && position !== slot.consistentPoint) {
              killedAt = position;
              child.kill('SIGKILL');
              return;
            }
          }
        })();
      },
    })
  );
  assert(killedAt, 'the snapshot was killed while credit_state was mid-chain');
  assert.notEqual(killed.code, 0);
  const resumed = await phase('snapshotResumed', () => cli(snapshotArgs));
  assert.equal(resumed.code, 0, 'resumed snapshot: ' + resumed.err);
  const resumedState = resumed.json.sources;
  assert.equal(resumedState['public.account_state'].status, 'already complete');
  assert(resumedState['public.credit_state'].skippedOnResume > 0, 'credit_state resumed mid-chain');
  const rerun = await cli([
    ...snapshotArgs,
    '--only',
    'public.account_state,public.credit_balances,public.credit_state,public.webhook_events,auth.sessions.revocations,auth.users.blocks',
  ]);
  assert.equal(rerun.code, 0);
  assert(
    Object.values(rerun.json.sources).filter(item => item.status === 'already complete').length ===
      6
  );

  // 5. Synthetic production writes after the snapshot.
  const tx = async work => {
    const client = await database.connect();
    try {
      await client.query("BEGIN; SELECT set_config('app.trusted_credit_operation', 'true', true)");
      await work(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  const pick = async (sql, ...params) => (await database.query(sql, params)).rows;
  const bulk = (await pick('SELECT id FROM public.profiles ORDER BY id LIMIT 150 OFFSET 500')).map(
    row => row.id
  );
  const [{ id: payer }] = await pick(
    'SELECT id FROM public.profiles ORDER BY id LIMIT 1 OFFSET 900'
  );
  const [{ id: bannedUser }] = await pick(
    'SELECT id FROM auth.users ORDER BY id LIMIT 1 OFFSET 40'
  );
  const [{ id: sessionUser }] = await pick(
    'SELECT id FROM auth.users ORDER BY id LIMIT 1 OFFSET 41'
  );
  const [{ id: subscription }] = await pick(
    'SELECT id FROM public.subscriptions ORDER BY id LIMIT 1'
  );
  const [{ id: spentWebhook }] = await pick(
    'SELECT id FROM public.webhook_events ORDER BY id LIMIT 1 OFFSET 7'
  );
  const writes = {};
  // One transaction rewrites 150 profiles: three chunks for the account source and for the balance source.
  await tx(async client => {
    const result = await client.query(
      `UPDATE public.profiles SET subscription_credits_balance = subscription_credits_balance + 3,
         purchased_credits_balance = purchased_credits_balance + 4, updated_at = now() WHERE id = ANY($1::uuid[])`,
      [bulk]
    );
    writes.bulkProfiles = result.rowCount;
  });
  await tx(async client => {
    await client.query(
      `INSERT INTO public.credit_transactions (id, user_id, amount, type, reference_id, description)
       VALUES ($1, $2, 25, 'purchase', 'pi_test_rehearsal_grant', 'rehearsal purchase')`,
      [randomUUID(), payer]
    );
    await client.query(
      'UPDATE public.profiles SET purchased_credits_balance = purchased_credits_balance + 25 WHERE id = $1',
      [payer]
    );
  });
  await tx(async client => {
    await client.query(
      "INSERT INTO public.webhook_events (event_id, event_type) VALUES ('evt_rehearsal_new', 'invoice.paid')"
    );
    await client.query('DELETE FROM public.webhook_events WHERE id = $1', [spentWebhook]);
    await client.query(
      "UPDATE public.subscriptions SET status = 'past_due', updated_at = now() WHERE id = $1",
      [subscription]
    );
    await client.query(
      "UPDATE auth.users SET banned_until = '2031-01-01T00:00:00Z' WHERE id = $1",
      [bannedUser]
    );
    const sessionId = randomUUID();
    await client.query(
      'INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES ($1, $2, now(), now())',
      [sessionId, sessionUser]
    );
    await client.query(
      "INSERT INTO auth.refresh_tokens (token, user_id, revoked, session_id) VALUES ('rt-rehearsal-live', $1, false, $2)",
      [sessionUser, sessionId]
    );
  });
  // An in-flight async upscale, admitted through the real RPC, must be adopted by the CreditAuthority.
  const [{ id: jobUser }] = await pick(
    'SELECT id FROM public.profiles WHERE subscription_credits_balance >= 2 ORDER BY id LIMIT 1 OFFSET 3'
  );
  const jobId = randomUUID();
  const asyncToken = randomUUID();
  {
    const client = await database.connect();
    try {
      await client.query(
        "BEGIN; SET LOCAL ROLE service_role; SELECT set_config('app.trusted_credit_operation', 'true', true)"
      );
      const { rows } = await client.query(
        `SELECT public.admit_async_upscale_job($1, $2, $3, $4, 'rehearsal-model', 'quick', '{}'::jsonb, 2, 3, $5, $6) AS result`,
        [
          jobUser,
          jobId,
          'c'.repeat(64),
          `${jobUser}/${jobId}.png`,
          asyncToken,
          createHash('sha256').update(asyncToken).digest('hex'),
        ]
      );
      assert.equal(rows[0].result.outcome, 'admitted');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  await tx(client =>
    client.query(
      'UPDATE public.profiles SET subscription_credits_balance = 1, purchased_credits_balance = 2 WHERE id = $1',
      [bulk[0]]
    )
  );

  // Rows in the other replicated tables change through the WAL too (text[] tags, jsonb, booleans, a delete).
  await tx(async client => {
    await client.query(
      `UPDATE public.email_preferences SET marketing_emails = NOT marketing_emails, updated_at = now()
       WHERE user_id = (SELECT user_id FROM public.email_preferences ORDER BY user_id LIMIT 1)`
    );
    await client.query(
      `UPDATE public.blog_posts SET tags = tags || ARRAY['rehearsal "quoted"'], updated_at = now()
       WHERE id = (SELECT id FROM public.blog_posts ORDER BY id LIMIT 1)`
    );
    await client.query(
      `INSERT INTO public.email_logs (id, user_id, email_type, template_name, recipient_email, status, provider_response, sent_at)
       SELECT gen_random_uuid(), user_id, email_type, template_name, recipient_email, status, provider_response, now()
       FROM public.email_logs ORDER BY id LIMIT 1`
    );
    await client.query(
      'DELETE FROM public.email_logs WHERE id = (SELECT id FROM public.email_logs ORDER BY id DESC LIMIT 1)'
    );
    await client.query(
      `UPDATE public.experiment_assignments SET metadata = '{"rehearsal": true}'::jsonb
       WHERE id = (SELECT min(id) FROM public.experiment_assignments)`
    );
  });

  // 6. Drain: the balance source crashes after its first chunk, the rerun resumes from the stored checkpoint.
  const drainArgs = ['drain', ...common, ...sinkArgs, '--consistent-point', slot.consistentPoint];
  const crashed = await phase('drainCrashed', () =>
    cli([...drainArgs, '--crash-after', 'public.credit_balances:0'])
  );
  assert.notEqual(crashed.code, 0);
  assert.match(crashed.err, /simulated crash/);
  assert.match(
    await checkpoint('public.credit_balances'),
    /#1$/,
    'the crash left the balance checkpoint inside the transaction'
  );
  const drained = await phase('drain', () => cli(drainArgs));
  assert.equal(drained.code, 0, 'drain: ' + drained.err);
  assert.equal(drained.json.sources['public.credit_balances'].chunked, 1);

  // 7. Fence (the rehearsal has no concurrent writer). Writes still land in PostgreSQL after the first
  // auth.snapshot: a new signup and a changed user. `final` must carry both across.
  const newUser = randomUUID();
  const reSignup = randomUUID();
  // A user with no money trail is hard-deleted and the person signs up again with the same email.
  const [{ id: doomed, email: doomedEmail }] = await pick(
    `SELECT u.id, u.email FROM auth.users u JOIN public.profiles p ON p.id = u.id
     WHERE p.stripe_customer_id IS NULL AND u.email IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.credit_transactions c WHERE c.user_id = u.id)
       AND NOT EXISTS (SELECT 1 FROM public.saved_images i WHERE i.user_id = u.id)
       AND NOT EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.user_id = u.id)
     ORDER BY u.id LIMIT 1 OFFSET 5`
  );
  assert.equal(
    await d1.prepare('SELECT count(*) AS n FROM "user" WHERE id = ?').bind(doomed).first('n'),
    1,
    'the doomed user is in D1 from the first auth.snapshot'
  );
  // An unmeasured subscription (no retention cohort event) is cancelled: PostgreSQL records no event.
  const [{ id: unmeasuredSub }] = await pick(
    `SELECT id FROM public.subscriptions s WHERE cancel_at_period_end = false AND status = 'active'
     AND NOT EXISTS (SELECT 1 FROM public.subscription_retention_events e WHERE e.subscription_id = s.id)
     ORDER BY id LIMIT 1`
  );
  const [{ id: changedUser }] = await pick(
    'SELECT id FROM auth.users ORDER BY id LIMIT 1 OFFSET 77'
  );
  await tx(async client => {
    await client.query(
      `INSERT INTO auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
       VALUES ($1, 'authenticated', 'authenticated', 'post-fence@example.test', '{}', '{}', now(), now())`,
      [newUser]
    );
    await client.query(
      "UPDATE auth.users SET email = 'changed-after-snapshot@example.test', updated_at = now() WHERE id = $1",
      [changedUser]
    );
    await client.query('DELETE FROM auth.users WHERE id = $1', [doomed]);
    await client.query(
      `INSERT INTO auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
       VALUES ($1, 'authenticated', 'authenticated', $2, '{}', '{}', now(), now())`,
      [reSignup, doomedEmail]
    );
    await client.query(
      'UPDATE public.subscriptions SET cancel_at_period_end = true WHERE id = $1',
      [unmeasuredSub]
    );
    await client.query(
      `CREATE TEMP TABLE copy_profile ON COMMIT DROP AS SELECT * FROM public.profiles LIMIT 1`
    );
    await client.query('UPDATE copy_profile SET id = $1, stripe_customer_id = NULL', [newUser]);
    await client.query(
      'INSERT INTO public.profiles SELECT * FROM copy_profile WHERE NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = $1)',
      [newUser]
    );
  });

  // R2 is a local stand-in server (the HEAD requests are really signed by aws4fetch, no real bucket).
  let missingSuffix = null;
  const r2 = createServer((request, response) => {
    const missing = missingSuffix && request.url.endsWith(missingSuffix);
    response.statusCode = request.method === 'HEAD' && !missing ? 200 : 404;
    response.end();
  });
  await new Promise(resolve => r2.listen(0, '127.0.0.1', resolve));
  const heads = r2Heads(
    { R2_ACCESS_KEY_ID: 'rehearsal', R2_SECRET_ACCESS_KEY: 'rehearsal' },
    `http://127.0.0.1:${r2.address().port}`
  );
  const readD1 = async sql => (await d1.prepare(sql).all()).results;
  const finalArgs = {
    connect: async () => {
      const client = new pg.Client({ connectionString: pgEnv.MIU_REHEARSAL_PG });
      await client.connect();
      return client;
    },
    sink: createSink({ origin, token }),
    slot: slot.slot,
    consistentPoint: slot.consistentPoint,
    until: null,
    readD1,
    heads,
    log: message => process.stderr.write(message + '\n'),
  };
  const finished = await phase('final', () => runFinal(finalArgs));
  const { adoptJobs: adopted, reconcile: reconciledJson, verifyPaying: clean } = finished.steps;
  assert(
    adopted.jobsAdopted >= 1,
    'the in-flight async job was adopted: ' + JSON.stringify(adopted)
  );
  assert.equal((await authority.readAsyncJob(jobUser, jobId, 'c'.repeat(64))).outcome, 'found');
  assert.equal(reconciledJson.mismatches, 0, 'reconcile: ' + JSON.stringify(reconciledJson));
  assert(
    Object.keys(reconciledJson.tables).length >= 40,
    'every replicated table is reconciled by row count'
  );
  assert.equal(
    await d1.prepare('SELECT email FROM "user" WHERE id = ?').bind(changedUser).first('email'),
    'changed-after-snapshot@example.test',
    'the user changed after the snapshot was refreshed'
  );
  assert.equal(
    await d1.prepare('SELECT count(*) AS n FROM "user" WHERE id = ?').bind(newUser).first('n'),
    1,
    'the post-fence signup arrived'
  );
  assert.deepEqual(
    (
      await d1
        .prepare('SELECT id FROM "user" WHERE id IN (?, ?) ORDER BY id')
        .bind(doomed, reSignup)
        .all()
    ).results,
    [{ id: reSignup }],
    'the deleted user is gone and the re-signup holds its email'
  );
  assert.equal(
    await d1
      .prepare('SELECT count(*) AS n FROM subscription_retention_events WHERE subscription_id = ?')
      .bind(unmeasuredSub)
      .first('n'),
    0,
    'the D1 trigger copy of an unmeasured cancellation is gone'
  );
  const reconciled = { json: reconciledJson };

  // 8. Independent proof that no credit doubled: every account's Durable Object pools equal PostgreSQL.
  const doStart = Date.now();
  const { rows: balances } = await database.query(
    'SELECT id, subscription_credits_balance AS s, purchased_credits_balance AS p FROM public.profiles'
  );
  let poolMismatches = 0;
  for (let i = 0; i < balances.length; i += 50)
    await Promise.all(
      balances.slice(i, i + 50).map(async row => {
        const pools = await authority.readBalancePools(row.id);
        if (pools.subscription !== row.s || pools.purchased !== row.p) poolMismatches++;
      })
    );
  phases.creditAuthorityCheck = seconds(doStart);
  assert.equal(poolMismatches, 0, 'CreditAuthority pools match PostgreSQL');
  assert(!/@/.test(JSON.stringify(reconciled.json)), 'the report holds no email address');

  // 9. verify-paying ran inside `final`. Negative proofs: it must see a missing R2 object and tampered
  // D1 rows, and `final` must stop at the first failing step.
  const verification = await phase('negativeProofs', async () => {
    try {
      assert(clean.payingAccounts > 0, 'there are paying accounts');
      assert.equal(clean.r2.checked, clean.savedImages.r2Objects);
      const db = new pg.Client({ connectionString: pgEnv.MIU_REHEARSAL_PG });
      await db.connect();
      try {
        const [image] = await readD1(
          payerTables.saved_images.sql + " AND storage_backend = 'r2' LIMIT 1"
        );
        const [payer] = await readD1(payerTables.profiles.sql + ' LIMIT 1');
        missingSuffix = '/saved/' + image.storage_path.split('/').map(encodeURIComponent).join('/');
        const lost = await verifyPaying({ db, readD1, heads });
        assert.equal(lost.r2.missingObjects, 1, 'one missing R2 object is reported');
        missingSuffix = null;
        await d1.batch([
          d1
            .prepare(
              'UPDATE credit_balance_projection SET purchased = purchased + 1 WHERE seq = 0 AND user_id = ?'
            )
            .bind(payer.id),
          d1
            .prepare("UPDATE profiles SET subscription_tier = 'tampered' WHERE id = ?")
            .bind(payer.id),
        ]);
        const tampered = await verifyPaying({ db, readD1 });
        assert.equal(tampered.balanceMismatches, 1, 'a tampered balance is reported');
        assert.equal(tampered.tables.profiles.differing, 1, 'a tampered profile is reported');
        await assert.rejects(
          runFinal(finalArgs),
          error => error.step === 'reconcile' && !error.steps.verifyPaying,
          'final stops at the first failing step'
        );
        return {
          clean,
          negativeProofs: {
            missingObjects: lost.r2.missingObjects,
            balanceMismatches: tampered.balanceMismatches,
            profileMismatches: tampered.tables.profiles.differing,
            finalStoppedAt: 'reconcile',
          },
        };
      } finally {
        await db.end();
      }
    } finally {
      r2.close();
    }
  });

  const report = {
    outcome: 'rehearsal passed',
    consistentPoint: slot.consistentPoint,
    fenceLsn: finished.fenceLsn,
    restoredRows: restored,
    snapshotKilledAt: killedAt,
    snapshot: resumedState,
    syntheticWrites: { transactions: 4, chunkedProfileRewrite: writes.bulkProfiles },
    asyncJobsAdopted: adopted.jobsAdopted,
    drain: drained.json,
    finalSteps: Object.fromEntries(
      Object.entries(finished.steps).map(([name, step]) => [name, step.seconds ?? step])
    ),
    reconcile: {
      tables: reconciled.json.tables,
      balances: reconciled.json.balances,
      informational: reconciled.json.informational,
      pendingTransactions: reconciled.json.pendingTransactions,
      mismatches: reconciled.json.mismatches,
    },
    verifyPaying: verification,
    creditAuthorityPoolMismatches: poolMismatches,
    phaseSeconds: phases,
    totalSeconds: seconds(started),
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  for (const child of [...children, holder]) child?.kill('SIGKILL');
  await runtime?.dispose().catch(() => {});
  await database?.end().catch(() => {});
  if (containerStarted)
    await run('docker', ['container', 'rm', '--force', '--volumes', container], {
      timeout: 20_000,
    }).catch(() => {});
  await rm(scratch, { recursive: true, force: true });
}
