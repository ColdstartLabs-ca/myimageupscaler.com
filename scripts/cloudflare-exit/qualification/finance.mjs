import { DurableObject } from 'cloudflare:workers';

const uuid = value =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const credit = value => Number.isInteger(value) && value >= 0 && value <= 1_000_000;
const stripeReference = value =>
  typeof value === 'string' && /^(pi|in|cs)_test_[a-z0-9_]{1,90}$/.test(value);

export function validFinanceRequest(operation, body) {
  if (!uuid(body?.runId)) return false;
  if (operation === 'flush') return body.loseAck === undefined || typeof body.loseAck === 'boolean';
  if (operation === 'audit') return Number.isSafeInteger(body.after) && body.after >= 0;
  if (!uuid(body.userId)) return false;
  switch (operation) {
    case 'account':
      return true;
    case 'seed':
      return credit(body.subscription) && credit(body.purchased);
    case 'grant':
      return (
        stripeReference(body.reference) &&
        credit(body.amount) &&
        body.amount > 0 &&
        ['subscription', 'purchased'].includes(body.pool)
      );
    case 'clawback':
      return stripeReference(body.reference);
    case 'admit':
      return (
        uuid(body.jobId) &&
        typeof body.fingerprint === 'string' &&
        /^[a-f0-9]{64}$/.test(body.fingerprint) &&
        credit(body.amount) &&
        body.amount > 0 &&
        credit(body.batchLimit) &&
        body.batchLimit > 0 &&
        (body.providerAvailable === undefined || typeof body.providerAvailable === 'boolean')
      );
    case 'refund':
    case 'complete':
      return uuid(body.jobId) && uuid(body.attemptId);
    default:
      return false;
  }
}

const schema = `
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY,
  subscription INTEGER NOT NULL CHECK (subscription >= 0),
  purchased INTEGER NOT NULL CHECK (purchased >= 0)
);
CREATE TABLE IF NOT EXISTS batch_usage (
  user_id TEXT NOT NULL, window INTEGER NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0),
  PRIMARY KEY (user_id, window)
);
CREATE TABLE IF NOT EXISTS reservations (
  job_id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL, attempt_id TEXT NOT NULL UNIQUE, window INTEGER NOT NULL,
  subscription INTEGER NOT NULL, purchased INTEGER NOT NULL, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  seq INTEGER PRIMARY KEY,
  operation TEXT NOT NULL, reference TEXT NOT NULL,
  payload TEXT NOT NULL, projected INTEGER NOT NULL DEFAULT 0,
  UNIQUE (operation, reference)
);
CREATE INDEX IF NOT EXISTS pending_ledger ON ledger (seq) WHERE projected = 0;
CREATE TABLE IF NOT EXISTS d1_usage (
  rows_read INTEGER NOT NULL, rows_written INTEGER NOT NULL, size_bytes INTEGER NOT NULL
);
INSERT INTO d1_usage SELECT 0, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM d1_usage);
`;

const batchWindow = () => Math.floor(Date.now() / 3_600_000);
const projectionDelay = 1_000;
const denied = new Error('Synthetic provider permit denied');

export class Finance extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.storage.sql.exec(schema);
  }

  query(statement, ...bindings) {
    const cursor = this.storage.sql.exec(statement, ...bindings);
    const rows = cursor.toArray();
    if (this.meter) {
      this.meter.rowsRead += cursor.rowsRead;
      this.meter.rowsWritten += cursor.rowsWritten;
    }
    return rows;
  }

  async fetch(request) {
    const operation = new URL(request.url).pathname.split('/').at(-1);
    const body = await request.json().catch(() => null);
    if (!validFinanceRequest(operation, body))
      return Response.json({ outcome: 'invalid' }, { status: 400 });
    if (operation === 'flush') {
      try {
        return Response.json(await this.flush(body.loseAck));
      } catch (error) {
        console.error('qualification_projection_failed', error.message);
        return Response.json({ outcome: 'projection_failed' }, { status: 503 });
      }
    }
    if (operation === 'audit') return Response.json(await this.audit(body.runId, body.after));
    if (operation === 'account') return Response.json(await this.account(body.runId, body.userId));

    // Arm the alarm before committing so a reset after commit leaves a durable wakeup.
    if ((await this.storage.getAlarm()) === null) {
      await this.storage.setAlarm(Date.now() + projectionDelay);
    }
    this.meter = { rowsRead: 0, rowsWritten: 0 };
    try {
      const result = this.storage.transactionSync(() => this.apply(operation, body));
      return Response.json({ ...result, doUsage: this.meter });
    } catch (error) {
      if (error !== denied) throw error;
      return Response.json({ outcome: 'provider_unavailable', doUsage: this.meter });
    } finally {
      this.meter = null;
    }
  }

  event(
    operation,
    reference,
    { runId, userId },
    account,
    subscriptionDelta,
    purchasedDelta,
    extra = {}
  ) {
    const next = {
      subscription: account.subscription + subscriptionDelta,
      purchased: account.purchased + purchasedDelta,
    };
    const event = {
      runId,
      userId,
      operation,
      reference,
      subscriptionDelta,
      purchasedDelta,
      ...next,
      ...extra,
    };
    this.query(
      'UPDATE profiles SET subscription = ?, purchased = ? WHERE user_id = ?',
      next.subscription,
      next.purchased,
      userId
    );
    this.query(
      'INSERT INTO ledger (operation, reference, payload) VALUES (?, ?, ?)',
      operation,
      reference,
      JSON.stringify(event)
    );
    return next;
  }

  previous(operation, reference) {
    const [row] = this.query(
      'SELECT payload FROM ledger WHERE operation = ? AND reference = ?',
      operation,
      reference
    );
    return row && JSON.parse(row.payload);
  }

  apply(operation, body) {
    const { userId, jobId, fingerprint, amount, reference, pool, attemptId } = body;
    const [account] = this.query(
      'SELECT subscription, purchased FROM profiles WHERE user_id = ?',
      userId
    );

    if (operation === 'seed') {
      const previous = account && this.previous('seed', userId);
      if (previous) {
        return {
          outcome:
            previous.subscription === body.subscription && previous.purchased === body.purchased
              ? 'replay'
              : 'conflict',
        };
      }
      this.query('INSERT INTO profiles VALUES (?, 0, 0)', userId);
      this.event(
        operation,
        userId,
        body,
        { subscription: 0, purchased: 0 },
        body.subscription,
        body.purchased
      );
      return { outcome: 'imported', userId };
    }
    if (!account) return { outcome: 'not_found' };

    if (operation === 'grant' || operation === 'clawback') {
      const grant = this.previous('grant', reference);
      if (grant && grant.userId !== userId) return { outcome: 'not_found' };
      if (operation === 'grant') {
        if (grant)
          return {
            outcome: grant.amount === amount && grant.pool === pool ? 'replay' : 'conflict',
          };
        this.event(
          operation,
          reference,
          body,
          account,
          pool === 'subscription' ? amount : 0,
          pool === 'purchased' ? amount : 0,
          { pool, amount }
        );
        return { outcome: 'granted', reference };
      }
      if (!grant) return { outcome: 'not_found' };
      if (this.previous('clawback', reference)) return { outcome: 'replay' };
      const [first, second] =
        grant.pool === 'subscription'
          ? ['subscription', 'purchased']
          : ['purchased', 'subscription'];
      const firstDebit = Math.min(account[first], grant.amount);
      const used = {
        [first]: firstDebit,
        [second]: Math.min(account[second], grant.amount - firstDebit),
      };
      this.event(operation, reference, body, account, -used.subscription, -used.purchased, {
        used,
      });
      return { outcome: 'clawed_back', reference, used };
    }

    const [job] = this.query('SELECT * FROM reservations WHERE job_id = ?', jobId);
    if (job && job.user_id !== userId) return { outcome: 'not_found' };

    if (operation === 'admit') {
      if (job) {
        if (job.fingerprint !== fingerprint) return { outcome: 'conflict' };
        const used = { subscription: job.subscription, purchased: job.purchased };
        return { outcome: 'replay', jobId, attemptId: job.attempt_id, used, status: job.status };
      }
      const available = account.subscription + account.purchased;
      if (available < amount) return { outcome: 'insufficient_credits', available };
      const window = batchWindow();
      const [current] = this.query(
        'SELECT count FROM batch_usage WHERE user_id = ? AND window = ?',
        userId,
        window
      );
      if ((current?.count ?? 0) >= body.batchLimit) return { outcome: 'batch_limit' };
      this.query(
        `INSERT INTO batch_usage VALUES (?, ?, 1)
        ON CONFLICT (user_id, window) DO UPDATE SET count = count + 1`,
        userId,
        window
      );
      // shortcut: a synthetic permit exercises rollback, shared provider health needs its own qualification.
      if (body.providerAvailable === false) throw denied;
      const newAttemptId = crypto.randomUUID();
      const subscription = Math.min(account.subscription, amount);
      const used = { subscription, purchased: amount - subscription };
      this.query(
        "INSERT INTO reservations VALUES (?, ?, ?, ?, ?, ?, ?, 'processing')",
        jobId,
        userId,
        fingerprint,
        newAttemptId,
        window,
        used.subscription,
        used.purchased
      );
      this.event(operation, jobId, body, account, -used.subscription, -used.purchased, {
        attemptId: newAttemptId,
        fingerprint,
        window,
      });
      return { outcome: 'admitted', jobId, attemptId: newAttemptId, used, status: 'processing' };
    }

    if (!job || job.attempt_id !== attemptId) return { outcome: 'not_found' };
    if (job.status !== 'processing') return { outcome: 'already_settled', status: job.status };
    const refunded = operation === 'refund';
    const status = refunded ? 'refunded' : 'completed';
    this.query('UPDATE reservations SET status = ? WHERE job_id = ?', status, jobId);
    if (refunded)
      this.query(
        'UPDATE batch_usage SET count = count - 1 WHERE user_id = ? AND window = ?',
        userId,
        job.window
      );
    this.event(
      operation,
      jobId,
      body,
      account,
      refunded ? job.subscription : 0,
      refunded ? job.purchased : 0,
      { attemptId, window: job.window }
    );
    return { outcome: status, jobId, attemptId };
  }

  async alarm() {
    const [pending] = this.query('SELECT seq FROM ledger WHERE projected = 0 ORDER BY seq LIMIT 1');
    if (!pending) return;
    // Keep recovery scheduled even if D1 remains down after the platform alarm retries.
    await this.storage.setAlarm(Date.now() + projectionDelay);
    for (let batch = 0; batch < 8; batch++) {
      if ((await this.flush()).delivered < 32) break;
    }
  }

  async flush(loseAck = false) {
    const events = this.query(
      'SELECT seq, payload FROM ledger WHERE projected = 0 ORDER BY seq LIMIT 32'
    );
    if (!events.length) return { delivered: 0 };
    const d1 = this.env.QUALIFICATION_DB;
    const results = await d1.batch(
      events.flatMap(({ seq, payload }) => {
        const event = JSON.parse(payload);
        return [
          d1
            .prepare('INSERT INTO finance_events VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
            .bind(event.runId, seq, payload),
          d1
            .prepare(
              `INSERT INTO finance_profiles VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (run_id, user_id) DO UPDATE SET seq = excluded.seq,
            subscription = excluded.subscription, purchased = excluded.purchased
          WHERE excluded.seq > finance_profiles.seq`
            )
            .bind(event.runId, event.userId, seq, event.subscription, event.purchased),
        ];
      })
    );
    this.query(
      'UPDATE d1_usage SET rows_read = rows_read + ?, rows_written = rows_written + ?, size_bytes = ?',
      results.reduce((sum, result) => sum + result.meta.rows_read, 0),
      results.reduce((sum, result) => sum + result.meta.rows_written, 0),
      results.at(-1).meta.size_after
    );
    if (loseAck) throw new Error('Synthetic lost projection acknowledgement');
    this.query(
      `UPDATE ledger SET projected = 1 WHERE seq IN (${events.map(() => '?').join(',')})`,
      ...events.map(event => event.seq)
    );
    return { delivered: events.length };
  }

  async audit(runId, after) {
    const authoritative = this.query(
      'SELECT seq, payload FROM ledger WHERE seq > ? ORDER BY seq LIMIT 128',
      after
    );
    const [{ pending }] = this.query('SELECT count(*) AS pending FROM ledger WHERE projected = 0');
    const [d1Usage] = this.query('SELECT * FROM d1_usage');
    const result = await this.env.QUALIFICATION_DB.prepare(
      'SELECT seq, payload FROM finance_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT 128'
    )
      .bind(runId, after)
      .all();
    return {
      authoritative,
      projected: result.results,
      pending,
      d1Usage,
      doBytes: this.storage.sql.databaseSize,
    };
  }

  async account(runId, userId) {
    const [account] = this.query(
      `SELECT subscription, purchased,
      COALESCE((SELECT count FROM batch_usage WHERE user_id = ? AND window = ?), 0) AS batchCount
      FROM profiles WHERE user_id = ?`,
      userId,
      batchWindow(),
      userId
    );
    const projected = await this.env.QUALIFICATION_DB.prepare(
      'SELECT subscription, purchased FROM finance_profiles WHERE run_id = ? AND user_id = ?'
    )
      .bind(runId, userId)
      .first();
    return { account: account ?? null, projected };
  }
}

export async function financeRequest(request, env) {
  const copy = request.clone();
  const body = await copy.json().catch(() => null);
  if (!uuid(body?.runId)) return Response.json({ outcome: 'invalid' }, { status: 400 });
  // One authority per fixture run retains global job and Stripe reference uniqueness.
  return env.FINANCE.getByName(body.runId).fetch(request);
}
