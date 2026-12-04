// Synthetic D1-only comparator. One conditional ledger insert owns each atomic transition.
const schema = [
  `CREATE TABLE d1_only_profiles (
    run_id TEXT NOT NULL, user_id TEXT NOT NULL,
    subscription INTEGER NOT NULL CHECK (subscription >= 0),
    purchased INTEGER NOT NULL CHECK (purchased >= 0),
    PRIMARY KEY (run_id, user_id)
  ) WITHOUT ROWID`,
  `CREATE TABLE d1_only_batch (
    run_id TEXT NOT NULL, user_id TEXT NOT NULL, window INTEGER NOT NULL,
    count INTEGER NOT NULL CHECK (count >= 0),
    PRIMARY KEY (run_id, user_id, window)
  ) WITHOUT ROWID`,
  `CREATE TABLE d1_only_ledger (
    seq INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL, operation TEXT NOT NULL, ref TEXT NOT NULL, user_id TEXT NOT NULL,
    subscription INTEGER NOT NULL, purchased INTEGER NOT NULL,
    fingerprint TEXT, attempt_id TEXT, window INTEGER, status TEXT,
    UNIQUE (run_id, operation, ref)
  )`,
  `CREATE INDEX d1_only_ledger_run_seq ON d1_only_ledger (run_id, seq)`,
  `CREATE TRIGGER d1_only_apply AFTER INSERT ON d1_only_ledger
  BEGIN
    INSERT INTO d1_only_profiles
      SELECT NEW.run_id, NEW.user_id, NEW.subscription, NEW.purchased
      WHERE NEW.operation = 'seed';
    UPDATE d1_only_profiles SET subscription = subscription + NEW.subscription,
      purchased = purchased + NEW.purchased
      WHERE run_id = NEW.run_id AND user_id = NEW.user_id AND NEW.operation != 'seed'
        AND (NEW.subscription != 0 OR NEW.purchased != 0);
    INSERT INTO d1_only_batch
      SELECT NEW.run_id, NEW.user_id, NEW.window, 1 WHERE NEW.operation = 'admit'
      ON CONFLICT (run_id, user_id, window) DO UPDATE SET count = count + 1;
    UPDATE d1_only_batch SET count = count - 1
      WHERE run_id = NEW.run_id AND user_id = NEW.user_id AND window = NEW.window
        AND NEW.status = 'refunded';
  END`,
];

export function installD1Finance(db) {
  return db.batch(schema.map(statement => db.prepare(statement)));
}

export async function readD1Ledger(db, runId, after) {
  const { results, meta } = await db
    .prepare(
      `SELECT seq, operation, ref, user_id, subscription, purchased, attempt_id, status
    FROM d1_only_ledger WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT 128`
    )
    .bind(runId, after)
    .all();
  return {
    authoritative: results.map(row => ({
      seq: row.seq,
      payload: JSON.stringify({
        runId,
        userId: row.user_id,
        operation:
          row.operation === 'settle'
            ? row.status === 'refunded'
              ? 'refund'
              : 'complete'
            : row.operation,
        reference: row.ref,
        subscriptionDelta: row.subscription,
        purchasedDelta: row.purchased,
        attemptId: row.attempt_id,
      }),
    })),
    d1Bytes: meta.size_after,
  };
}

const write = {
  seed: `SELECT :run, :operation, :ref, :user, :subscription, :purchased, NULL, NULL, NULL, NULL`,
  grant: `SELECT :run, :operation, :ref, :user,
      CASE :pool WHEN 'subscription' THEN :amount ELSE 0 END,
      CASE :pool WHEN 'purchased' THEN :amount ELSE 0 END, NULL, NULL, NULL, NULL
    FROM d1_only_profiles p WHERE p.run_id = :run AND p.user_id = :user`,
  admit: `SELECT :run, :operation, :ref, :user,
      -min(p.subscription, :amount), min(p.subscription, :amount) - :amount,
      :fingerprint, :attempt, :window, NULL
    FROM d1_only_profiles p
    LEFT JOIN d1_only_batch b ON b.run_id = p.run_id AND b.user_id = p.user_id AND b.window = :window
    WHERE p.run_id = :run AND p.user_id = :user AND p.subscription + p.purchased >= :amount
      AND COALESCE(b.count, 0) < :limit AND :permit = 1`,
  settle: `SELECT :run, :operation, :ref, :user,
      CASE :status WHEN 'refunded' THEN -j.subscription ELSE 0 END,
      CASE :status WHEN 'refunded' THEN -j.purchased ELSE 0 END,
      NULL, j.attempt_id, j.window, :status
    FROM d1_only_ledger j
    WHERE j.run_id = :run AND j.operation = 'admit' AND j.ref = :ref
      AND j.user_id = :user AND j.attempt_id = :attempt`,
  clawback: `SELECT :run, :operation, :ref, :user,
      -min(p.subscription, g.subscription + max(g.purchased - p.purchased, 0)),
      -min(p.purchased, g.purchased + max(g.subscription - p.subscription, 0)),
      NULL, NULL, NULL, NULL
    FROM d1_only_ledger g JOIN d1_only_profiles p ON p.run_id = g.run_id AND p.user_id = g.user_id
    WHERE g.run_id = :run AND g.operation = 'grant' AND g.ref = :ref AND g.user_id = :user`,
};

const nowWindow = () => Math.floor(Date.now() / 3_600_000);

function prepare(db, sql, args) {
  const bindings = [];
  const statement = sql.replace(/:([a-z]+)/g, (_, key) => {
    bindings.push(args[key]);
    return '?';
  });
  return db.prepare(statement).bind(...bindings);
}

export function createD1Finance(db, run, captureUsage) {
  return async (request, body) => {
    const user = body.userId;
    const window = nowWindow();
    const account = prepare(
      db,
      `SELECT p.subscription, p.purchased, COALESCE(b.count, 0) AS batchCount
      FROM d1_only_profiles p LEFT JOIN d1_only_batch b
        ON b.run_id = p.run_id AND b.user_id = p.user_id AND b.window = :window
      WHERE p.run_id = :run AND p.user_id = :user`,
      { run, user, window }
    );
    if (request === 'account') return account.first();
    const operation = request === 'refund' || request === 'complete' ? 'settle' : request;
    const ref = body.jobId ?? body.reference ?? body.userId;
    const args = {
      run,
      user,
      ref,
      window,
      operation,
      subscription: body.subscription,
      purchased: body.purchased,
      pool: body.pool,
      amount: body.amount,
      fingerprint: body.fingerprint,
      limit: body.batchLimit,
      permit: body.providerAvailable === false ? 0 : 1,
      attempt: operation === 'admit' ? crypto.randomUUID() : body.attemptId,
      status: request === 'refund' ? 'refunded' : 'completed',
    };

    const [transition, lookup, current] = await db.batch([
      prepare(
        db,
        `INSERT INTO d1_only_ledger
        (run_id, operation, ref, user_id, subscription, purchased, fingerprint, attempt_id, window, status)
        SELECT * FROM (${write[operation]})
        WHERE NOT EXISTS (
          SELECT 1 FROM d1_only_ledger WHERE run_id = :run AND operation = :operation AND ref = :ref
        ) RETURNING seq`,
        args
      ),
      prepare(
        db,
        `SELECT * FROM d1_only_ledger
        WHERE run_id = :run AND ref = :ref AND operation IN (:operation, 'settle')`,
        args
      ),
      account,
    ]);
    captureUsage?.({
      rowsRead: transition.meta.rows_read + lookup.meta.rows_read + current.meta.rows_read,
      rowsWritten:
        transition.meta.rows_written + lookup.meta.rows_written + current.meta.rows_written,
      sizeBytes: current.meta.size_after,
    });
    const fresh = transition.results.length > 0;
    const event = lookup.results.find(row => row.operation === operation);
    const settled = lookup.results.find(row => row.operation === 'settle');
    const profile = current.results[0];
    if (!profile || (event && event.user_id !== user)) return { outcome: 'not_found' };

    switch (operation) {
      case 'seed':
        if (fresh) return { outcome: 'imported', userId: user };
        return {
          outcome:
            event.subscription === body.subscription && event.purchased === body.purchased
              ? 'replay'
              : 'conflict',
        };
      case 'grant':
        if (fresh) return { outcome: 'granted', reference: ref };
        return { outcome: event[body.pool] === body.amount ? 'replay' : 'conflict' };
      case 'clawback':
        if (!event) return { outcome: 'not_found' };
        if (!fresh) return { outcome: 'replay' };
        return {
          outcome: 'clawed_back',
          reference: ref,
          used: {
            subscription: -event.subscription || 0,
            purchased: -event.purchased || 0,
          },
        };
      case 'admit':
        if (!event) {
          const available = profile.subscription + profile.purchased;
          if (available < body.amount) return { outcome: 'insufficient_credits', available };
          if (profile.batchCount >= body.batchLimit) return { outcome: 'batch_limit' };
          return { outcome: 'provider_unavailable' };
        }
        if (event.fingerprint !== body.fingerprint) return { outcome: 'conflict' };
        return {
          outcome: fresh ? 'admitted' : 'replay',
          jobId: ref,
          attemptId: event.attempt_id,
          status: settled?.status ?? 'processing',
          used: { subscription: -event.subscription || 0, purchased: -event.purchased || 0 },
        };
      case 'settle':
        if (!event || event.attempt_id !== body.attemptId) return { outcome: 'not_found' };
        return fresh
          ? { outcome: event.status, jobId: ref, attemptId: event.attempt_id }
          : { outcome: 'already_settled', status: event.status };
    }
  };
}
