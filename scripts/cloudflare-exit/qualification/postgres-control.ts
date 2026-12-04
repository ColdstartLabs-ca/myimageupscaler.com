import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import { Client, Pool, type PoolClient } from 'pg';

const image = 'public.ecr.aws/supabase/postgres:17.6.1.156';
const run = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const credit = (value: number | undefined) =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;

interface ISyntheticFixture {
  userId: string;
  jobId?: string;
  attemptId?: string;
  fingerprint?: string;
  reference?: string;
  amount?: number;
  pool?: string;
  batchLimit?: number;
  subscription?: number;
  purchased?: number;
}

interface IAccount {
  subscription: number;
  purchased: number;
  batchCount: number;
}

const accountSql = `SELECT p.subscription_credits_balance AS subscription,
  p.purchased_credits_balance AS purchased, COALESCE(b.count, 0) AS "batchCount"
  FROM public.profiles p LEFT JOIN public.batch_usage b
    ON b.user_id = p.id AND b.window_start = date_trunc('hour', now())
  WHERE p.id = $1`;

async function restoreSchema(container: string, archive: string) {
  const restore = spawn(
    'docker',
    [
      'exec',
      '-i',
      container,
      'pg_restore',
      '--schema-only',
      '--schema=public',
      '--no-owner',
      '--no-acl',
      '--exit-on-error',
      '--username=supabase_admin',
      '--dbname=postgres',
    ],
    { stdio: ['pipe', 'ignore', 'ignore'], signal: AbortSignal.timeout(60_000) }
  );
  const exited = new Promise<number | null>((resolve, reject) => {
    restore.once('error', reject);
    restore.once('close', resolve);
  });
  const [status, stream] = await Promise.allSettled([
    exited,
    pipeline(createReadStream(archive), createGunzip(), restore.stdin),
  ]);
  if (status.status !== 'fulfilled' || status.value !== 0) {
    throw new Error('Disposable public schema restore failed');
  }
  // pg_restore can close its input after the last schema object and skip trailing table data.
  if (
    stream.status === 'rejected' &&
    !['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(stream.reason.code)
  ) {
    throw new Error('Could not stream the schema archive to the disposable server');
  }
}

export async function startPostgresControl(schemaArchive: string, logicalReplication = false) {
  const scratch = await mkdtemp(join(tmpdir(), 'miu-postgres-control-'));
  const socket = join(scratch, 'socket');
  const container = `miu-postgres-control-${randomUUID()}`;
  let pool: Pool | undefined;
  let containerStarted = false;
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        await pool?.end();
      } finally {
        try {
          if (containerStarted) {
            await run('docker', ['container', 'rm', '--force', '--volumes', container], {
              timeout: 10_000,
            });
          }
        } finally {
          await rm(scratch, { recursive: true, force: true });
        }
      }
    })());

  try {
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
        'POSTGRES_PASSWORD=local-qualification-fixture',
        image,
        '-c',
        'unix_socket_directories=/var/run/postgresql,/qualification-socket',
        ...(logicalReplication ? ['-c', 'wal_level=logical', '-c', 'max_replication_slots=5'] : []),
      ],
      { timeout: 30_000 }
    );
    containerStarted = true;
    let ready = false;
    for (let retry = 0; retry < 50; retry++) {
      try {
        await run(
          'docker',
          ['exec', container, 'pg_isready', '--host=127.0.0.1', '--username=supabase_admin'],
          { timeout: 2_000 }
        );
        ready = true;
        break;
      } catch {
        await delay(250);
      }
    }
    assert(ready, 'Disposable PostgreSQL did not become ready');
    await restoreSchema(container, schemaArchive);
    const connection = {
      host: socket,
      user: 'supabase_admin',
      database: 'postgres',
      connectionTimeoutMillis: 5_000,
      statement_timeout: 20_000,
    };
    pool = new Pool({ ...connection, max: 20 });
    const database = pool;
    const empty = await database.query(`SELECT
      (SELECT count(*)::int FROM auth.users) AS users,
      (SELECT count(*)::int FROM public.profiles) AS profiles,
      (SELECT count(*)::int FROM public.credit_transactions) AS credits,
      (SELECT count(*)::int FROM public.processing_credit_reservations) AS reservations`);
    assert.deepEqual(empty.rows[0], { users: 0, profiles: 0, credits: 0, reservations: 0 });
    await database.query(`
      CREATE TABLE public.qualification_stripe_claim (
        operation TEXT NOT NULL, reference TEXT NOT NULL, user_id UUID NOT NULL, amount INTEGER NOT NULL,
        PRIMARY KEY (operation, reference)
      );
      GRANT SELECT, INSERT ON public.qualification_stripe_claim TO service_role;
      GRANT SELECT ON public.profiles, public.batch_usage TO service_role;
    `);

    async function transaction<T>(apply: (client: PoolClient) => Promise<T>, asService = true) {
      const client = await database.connect();
      try {
        await client.query(asService ? 'BEGIN; SET LOCAL ROLE service_role' : 'BEGIN');
        const result = await apply(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    async function seed(body: ISyntheticFixture) {
      assert(
        credit(body.subscription) && credit(body.purchased),
        'Invalid synthetic starting balance'
      );
      return transaction(async client => {
        const { rows } = await client.query(
          `INSERT INTO auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
            VALUES ($1, 'authenticated', 'authenticated', $2, '{"provider":"email"}', '{}')
            ON CONFLICT (id) DO NOTHING RETURNING id`,
          [body.userId, `${body.userId}@example.test`]
        );
        if (!rows.length) {
          const { rows: profiles } = await client.query<IAccount>(accountSql, [body.userId]);
          return {
            outcome:
              profiles[0]?.subscription === body.subscription &&
              profiles[0]?.purchased === body.purchased
                ? 'replay'
                : 'conflict',
          };
        }
        await client.query(
          `INSERT INTO public.profiles
           (id, subscription_credits_balance, purchased_credits_balance, subscription_status, subscription_tier,
            stripe_customer_id, signup_country, region_tier, is_flagged_freeloader)
           VALUES ($1, $2, $3, 'active', 'pro', $4, 'US', 'standard', false)`,
          [body.userId, body.subscription, body.purchased, `cus_fixture_${body.userId}`]
        );
        return { outcome: 'imported', userId: body.userId };
      }, false);
    }

    async function stripe(operation: 'grant' | 'clawback', body: ISyntheticFixture) {
      const { userId, reference } = body;
      assert(
        reference && /^(pi|in|cs)_test_[a-z0-9_]{1,90}$/.test(reference),
        'Expected a synthetic Stripe reference'
      );
      if (operation === 'grant') {
        assert(
          body.pool === 'purchased' && credit(body.amount) && body.amount! > 0,
          'Expected a synthetic purchased-credit grant'
        );
      }
      return transaction(async client => {
        let amount = body.amount;
        if (operation === 'clawback') {
          const { rows: grants } = await client.query<{ user_id: string; amount: number }>(
            "SELECT user_id, amount FROM public.qualification_stripe_claim WHERE operation = 'grant' AND reference = $1",
            [reference]
          );
          if (grants[0]?.user_id !== userId) return { outcome: 'not_found' };
          amount = grants[0].amount;
        }

        // Staging models Stripe receipt dedupe with an atomic reference claim in the mutation transaction.
        const claim = await client.query(
          `INSERT INTO public.qualification_stripe_claim VALUES ($1, $2, $3, $4)
            ON CONFLICT DO NOTHING RETURNING reference`,
          [operation, reference, userId, amount]
        );
        if (!claim.rowCount) {
          const { rows: claims } = await client.query<{ user_id: string; amount: number }>(
            'SELECT user_id, amount FROM public.qualification_stripe_claim WHERE operation = $1 AND reference = $2',
            [operation, reference]
          );
          if (claims[0].user_id !== userId) return { outcome: 'not_found' };
          return { outcome: claims[0].amount === amount ? 'replay' : 'conflict' };
        }
        if (operation === 'grant') {
          await client.query('SELECT public.add_purchased_credits($1, $2, $3, $4)', [
            userId,
            amount,
            reference,
            'Synthetic qualification purchase',
          ]);
          return { outcome: 'granted', reference };
        }

        // The deployed transaction-derived wrapper is absent. Use the claimed amount with the real purchased-first RPC.
        const { rows: balances } = await client.query<IAccount>(
          `SELECT subscription_credits_balance AS subscription, purchased_credits_balance AS purchased
            FROM public.profiles WHERE id = $1 FOR UPDATE`,
          [userId]
        );
        // The deployed clawback body omits the profile guard's trusted-operation flag.
        await client.query("SELECT set_config('app.trusted_credit_operation', 'true', true)");
        const { rows } = await client.query(
          'SELECT * FROM public.clawback_credits_v2($1, $2, $3, $4)',
          [userId, amount, `${reference}_clawback`, 'Synthetic qualification clawback']
        );
        assert(rows[0]?.success, 'The deployed clawback routine declined the staging mutation');
        return {
          outcome: 'clawed_back',
          reference,
          used: {
            subscription: balances[0].subscription - rows[0].new_subscription_balance,
            purchased: balances[0].purchased - rows[0].new_purchased_balance,
          },
        };
      });
    }

    async function invoke(operation: string, body: ISyntheticFixture | { userIds: string[] }) {
      if ('userIds' in body) {
        const { userIds } = body;
        assert(
          operation === 'audit' &&
            userIds.length > 0 &&
            userIds.every(userId => uuid.test(userId)) &&
            new Set(userIds).size === userIds.length,
          'Expected unique synthetic audit user IDs'
        );
        const { rows } = await database.query(
          `SELECT
            (SELECT count(*)::int FROM public.profiles WHERE id = ANY($1::uuid[])) AS accounts,
            (SELECT json_build_object(
              'grant', count(*) FILTER (WHERE type = 'purchase'),
              'admit', count(*) FILTER (WHERE type = 'usage'),
              'refund', count(*) FILTER (WHERE type = 'refund'),
              'clawback', count(*) FILTER (WHERE type = 'clawback')
             ) FROM public.credit_transactions WHERE user_id = ANY($1::uuid[])) AS ledger,
            (SELECT json_build_object(
              'grant', count(*) FILTER (WHERE operation = 'grant'),
              'clawback', count(*) FILTER (WHERE operation = 'clawback')
             ) FROM public.qualification_stripe_claim WHERE user_id = ANY($1::uuid[])) AS claims,
            (SELECT json_build_object(
              'total', count(*), 'refunded', count(*) FILTER (WHERE status = 'refunded'),
              'attempts', count(DISTINCT attempt_id)
             ) FROM public.processing_credit_reservations WHERE user_id = ANY($1::uuid[])) AS reservations`,
          [userIds]
        );
        return rows[0];
      }
      const { userId, jobId, attemptId } = body;
      assert(uuid.test(userId), 'Expected a synthetic user UUID');
      if (operation === 'seed') return seed(body);
      if (operation === 'account') {
        const { rows } = await database.query<IAccount>(accountSql, [userId]);
        return { account: rows[0] ?? null, projected: null };
      }
      if (operation === 'grant' || operation === 'clawback') return stripe(operation, body);
      assert(jobId && uuid.test(jobId), 'Expected a synthetic job UUID');

      if (operation === 'admit') {
        assert(
          body.fingerprint &&
            /^[0-9a-f]{64}$/.test(body.fingerprint) &&
            credit(body.amount) &&
            body.amount! > 0 &&
            credit(body.batchLimit) &&
            body.batchLimit! > 0,
          'Invalid synthetic admission'
        );
        const token = randomUUID();
        const tokenHash = createHash('sha256').update(token).digest('hex');
        return transaction(async client => {
          const { rows } = await client.query(
            `SELECT public.admit_async_upscale_job(
            $1, $2, $3, $4, 'qualification-model', 'quick', '{}'::jsonb, $5, $6, $7, $8
          ) AS result`,
            [
              userId,
              jobId,
              body.fingerprint,
              `${userId}/${jobId}.png`,
              body.amount,
              body.batchLimit,
              token,
              tokenHash,
            ]
          );
          const { result } = rows[0];
          if (!result.reservation) return { outcome: result.outcome };
          const reservation = result.reservation;
          assert.equal(reservation.job_id, jobId);
          return {
            outcome: result.outcome,
            jobId: reservation.job_id,
            attemptId: reservation.attempt_id,
            status: reservation.status,
            used: {
              subscription: reservation.consumed_subscription,
              purchased: reservation.consumed_purchased,
            },
          };
        });
      }
      assert(
        operation === 'refund' && attemptId && uuid.test(attemptId),
        'Unsupported staging operation'
      );
      return transaction(async client => {
        const { rows } = await client.query(
          `SELECT public.apply_async_upscale_observation(
          p_user_id => $1, p_job_id => $2, p_attempt_id => $3,
          p_provider_status => 'failed', p_failure_code => 'PROCESSING_FAILED',
          p_failure_message => 'Synthetic qualification refund'
        ) AS result`,
          [userId, jobId, attemptId]
        );
        const { result } = rows[0];
        if (result.reservation?.attempt_id !== attemptId) return { outcome: 'not_found' };
        if (!result.transitioned)
          return { outcome: 'already_settled', status: result.reservation.status };
        assert.equal(result.reservation.status, 'refunded');
        return { outcome: 'refunded', jobId, attemptId };
      });
    }
    const replication = { ...connection, replication: 'database' };
    return {
      database,
      container,
      replicationConnection: () => new Client(replication),
      invoke,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
