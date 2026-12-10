import { DurableObject } from 'cloudflare:workers';

const maxCredits = 2_147_483_647;
const projectionDelay = 1_000;
const freeSignupPolicy = 'cloudflare-regional-v1';
const signupMatchWindowMs = 90 * 24 * 60 * 60 * 1000;
const hourMs = 3_600_000;
const halfOpenMs = 180_000;
const executionMs = 900_000;
const providerUnavailable = new Error('Provider circuit unavailable');
const validUserId = value =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

const validProvider = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
const providerFailureKinds = [
  'authentication',
  'billing',
  'internal',
  'provider_unavailable',
  'rate_limited',
  'timeout',
];
const asyncContextColumns = [
  'request_fingerprint',
  'input_storage_path',
  'resolved_provider',
  'resolved_model',
  'quality_tier',
  'result_context',
  'attempt_id',
  'attempt_started_at',
  'provider_phase',
  'next_observation_at',
  'execution_deadline_at',
  'batch_window_start',
  'async_delivery_token',
  'delivery_token_hash',
];
const asyncObservationColumns = [
  'attempt_id',
  'resolved_model',
  'recovery_count',
  'recovery_state',
  'attempt_history',
  'terminal_effects_claimed_at',
  'provider_prediction_id',
  'provider_phase',
  'next_observation_at',
  'observation_lease_expires_at',
  'provider_completed_at',
  'delivery_deadline_at',
  'output_staged_at',
  'terminal_at',
  'output_url',
  'output_mime_type',
  'output_expires_at',
  'failure_code',
  'failure_reason',
  'hard_worker_outcome',
  'hard_worker_observed_at',
  'batch_slot_released_at',
  'provider_health_recorded_at',
  'delivery_attempted_at',
  'completed_at',
  'acknowledged_at',
];
const schema = `
  CREATE TABLE IF NOT EXISTS credit_accounts (
    user_id TEXT PRIMARY KEY NOT NULL,
    subscription INTEGER NOT NULL CHECK (subscription BETWEEN 0 AND ${maxCredits}),
    purchased INTEGER NOT NULL CHECK (purchased BETWEEN 0 AND ${maxCredits})
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS legacy_balance_checkpoint (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    position TEXT NOT NULL,
    digest TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS retired_credit_accounts (
    user_id TEXT PRIMARY KEY NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS credit_ledger (
    seq INTEGER PRIMARY KEY,
    transaction_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES credit_accounts(user_id),
    amount INTEGER NOT NULL,
    type TEXT NOT NULL,
    reference_id TEXT,
    description TEXT,
    created_at TEXT NOT NULL,
    subscription INTEGER NOT NULL,
    purchased INTEGER NOT NULL,
    projected INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS subscription_grant_reference
    ON credit_ledger(reference_id) WHERE type = 'subscription' AND amount > 0 AND reference_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS subscription_grant_history (
    reference_id TEXT PRIMARY KEY NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS purchase_grant_history (
    reference_id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    amount INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS purchase_grant_reference
    ON credit_ledger(reference_id) WHERE type = 'purchase' AND reference_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS free_signup_grants (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT UNIQUE NOT NULL,
    identity_hash TEXT NOT NULL,
    network_hash TEXT NOT NULL,
    granted_credits INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    transaction_id TEXT UNIQUE,
    projected INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS free_signup_identity ON free_signup_grants(identity_hash, created_at);
  CREATE INDEX IF NOT EXISTS free_signup_network ON free_signup_grants(network_hash, created_at);
  CREATE INDEX IF NOT EXISTS free_signup_pending ON free_signup_grants(id) WHERE projected = 0;
  CREATE INDEX IF NOT EXISTS credit_ledger_user ON credit_ledger(user_id);
  CREATE INDEX IF NOT EXISTS pending_credit_ledger ON credit_ledger(seq) WHERE projected = 0;
  CREATE TABLE IF NOT EXISTS credit_reservations (
    job_id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES credit_accounts(user_id),
    usage_transaction_id TEXT NOT NULL UNIQUE REFERENCES credit_ledger(transaction_id),
    consumed_subscription INTEGER NOT NULL CHECK (consumed_subscription >= 0),
    consumed_purchased INTEGER NOT NULL CHECK (consumed_purchased >= 0),
    refund_transaction_id TEXT UNIQUE REFERENCES credit_ledger(transaction_id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS batch_usage (
    user_id TEXT NOT NULL REFERENCES credit_accounts(user_id),
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL CHECK (count > 0),
    PRIMARY KEY (user_id, window_start)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS legacy_quota_checkpoint (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    position TEXT NOT NULL,
    digest TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS native_quota_accounts (
    user_id TEXT PRIMARY KEY NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS provider_health_state (
    provider TEXT PRIMARY KEY NOT NULL,
    status TEXT NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'open', 'half_open')),
    consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    opened_until INTEGER,
    half_open_since INTEGER,
    last_success_at INTEGER,
    last_failure_at INTEGER,
    updated_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS provider_health_events (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL REFERENCES provider_health_state(provider),
    success INTEGER NOT NULL CHECK (success IN (0, 1)),
    failure_kind TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS provider_health_events_window ON provider_health_events(provider, created_at);
  CREATE TABLE IF NOT EXISTS provider_health_alert_claims (
    provider TEXT PRIMARY KEY NOT NULL REFERENCES provider_health_state(provider),
    claimed_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS legacy_provider_imports (
    provider TEXT PRIMARY KEY NOT NULL REFERENCES provider_health_state(provider),
    digest TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS async_upscale_context (
    job_id TEXT PRIMARY KEY NOT NULL REFERENCES credit_reservations(job_id),
    fingerprint TEXT NOT NULL,
    details TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS legacy_async_job_imports (
    job_id TEXT PRIMARY KEY NOT NULL REFERENCES credit_reservations(job_id) ON DELETE CASCADE,
    digest TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS async_predictions (
    job_id TEXT PRIMARY KEY NOT NULL REFERENCES async_upscale_context(job_id),
    prediction_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    projected INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pending_async_predictions ON async_predictions(job_id) WHERE projected = 0;
  CREATE TABLE IF NOT EXISTS async_observations (
    job_id TEXT PRIMARY KEY NOT NULL REFERENCES async_upscale_context(job_id),
    details TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    projected_version INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pending_async_observations ON async_observations(job_id)
    WHERE projected_version < version;
`;

export class CreditAuthority extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.storage.sql.exec(schema);
  }

  health() {
    this.storage.sql.exec('SELECT 1 FROM credit_accounts LIMIT 1').toArray();
    return true;
  }

  readBalancePools(userId) {
    if (!validUserId(userId)) throw new Error('Invalid credit account ID');
    return this.#account(userId);
  }

  readTotalBalance(userId) {
    const { subscription, purchased } = this.readBalancePools(userId);
    return subscription + purchased;
  }

  async reconcileLegacyBalances({ previousPosition, position, changes, chunk = 0, chunks = 1 }) {
    const validCredit = value => Number.isInteger(value) && value >= 0 && value <= maxCredits;
    if (
      !Array.isArray(changes) ||
      changes.length > 64 ||
      new Set(changes.map(row => row?.userId)).size !== changes.length ||
      changes.some(
        row =>
          !validUserId(row?.userId) ||
          !(
            (row.subscription === null && row.purchased === null) ||
            (validCredit(row.subscription) && validCredit(row.purchased))
          )
      )
    )
      throw new Error('Invalid replication balance batch');
    return this.#reconcileLegacyChanges(
      'legacy_balance_checkpoint',
      previousPosition,
      position,
      changes,
      { chunk, chunks },
      (sql, { userId, subscription, purchased }) => {
        const [changed] = sql
          .exec(
            `SELECT 1 FROM retired_credit_accounts WHERE user_id=?
           UNION ALL SELECT 1 FROM credit_ledger WHERE user_id=? LIMIT 1`,
            userId,
            userId
          )
          .toArray();
        if (changed) throw new Error('Cloudflare already owns this credit account');
        if (subscription === null) {
          sql.exec('DELETE FROM credit_accounts WHERE user_id=?', userId);
        } else {
          sql.exec(
            `INSERT INTO credit_accounts VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE
             SET subscription=excluded.subscription,purchased=excluded.purchased`,
            userId,
            subscription,
            purchased
          );
        }
      }
    );
  }

  async #reconcileLegacyChanges(
    table,
    previousPosition,
    position,
    changes,
    { chunk, chunks },
    apply
  ) {
    const offset = lsn => {
      if (
        typeof lsn !== 'string' ||
        !/^(?:0|[1-9A-F][0-9A-F]{0,7})\/(?:0|[1-9A-F][0-9A-F]{0,7})$/.test(lsn)
      )
        throw new Error('Invalid replication position');
      const [high, low] = lsn.split('/').map(part => BigInt('0x' + part));
      return (high << 32n) + low;
    };
    if (offset(position) <= offset(previousPosition))
      throw new Error('Replication position must advance');
    if (
      !Number.isInteger(chunks) ||
      chunks < 1 ||
      !Number.isInteger(chunk) ||
      chunk < 0 ||
      chunk >= chunks
    )
      throw new Error('Invalid replication chunk');
    // A WAL transaction larger than one batch splits into chunks sharing (previousPosition, position).
    // The checkpoint inside it reads "<previous>#<chunks applied>" and the digest column holds one
    // 64-character digest per chunk, so any chunk of the latest transaction replays exactly.
    const digest = await sha256Hex(
      JSON.stringify(
        chunks === 1
          ? [previousPosition, position, changes]
          : [previousPosition, position, changes, chunk, chunks]
      )
    );
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const [checkpoint] = sql.exec(`SELECT position,digest FROM ${table}`).toArray();
      const [base, applied = '0'] = (checkpoint?.position ?? '0/0').split('#');
      const stored = checkpoint?.digest ?? '';
      const at = stored.slice(chunk * 64, (chunk + 1) * 64);
      if (
        at === digest &&
        ((base === position && applied === '0' && stored.length === chunks * 64) ||
          (base === previousPosition &&
            Number(applied) > chunk &&
            stored.length === Number(applied) * 64))
      )
        return 'replayed';
      if (base !== previousPosition || Number(applied) !== chunk)
        throw new Error('Legacy authority checkpoint mismatch');
      for (const row of changes) apply(sql, row);
      sql.exec(
        `INSERT INTO ${table} VALUES (1,?,?) ON CONFLICT(id) DO UPDATE
         SET position=excluded.position,digest=excluded.digest`,
        chunk === chunks - 1 ? position : `${previousPosition}#${chunk + 1}`,
        chunk === 0 ? digest : stored + digest
      );
      return 'applied';
    });
  }

  async importBalances(userId, subscription, purchased) {
    if (
      !validUserId(userId) ||
      ![subscription, purchased].every(
        value => Number.isInteger(value) && value >= 0 && value <= maxCredits
      )
    ) {
      throw new Error('Invalid imported credit balances');
    }
    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        `INSERT INTO credit_accounts SELECT ?,?,? WHERE NOT EXISTS (
          SELECT 1 FROM retired_credit_accounts WHERE user_id=?
        ) ON CONFLICT(user_id) DO NOTHING`,
        userId,
        subscription,
        purchased,
        userId
      );
      const balance = this.storage.sql
        .exec('SELECT subscription, purchased FROM credit_accounts WHERE user_id = ?', userId)
        .one();
      if (balance.subscription !== subscription || balance.purchased !== purchased) {
        throw new Error('Imported balances differ from the authoritative account');
      }
    });
    await this.env.APP_DB.prepare(
      `INSERT INTO credit_balance_projection (user_id, seq, subscription, purchased)
       VALUES (?, 0, ?, ?) ON CONFLICT(user_id) DO NOTHING`
    )
      .bind(userId, subscription, purchased)
      .run();
  }

  retireAccount(userId) {
    if (!validUserId(userId)) throw new Error('Invalid credit account ID');
    this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      sql.exec('INSERT INTO retired_credit_accounts VALUES (?) ON CONFLICT DO NOTHING', userId);
      for (const table of ['async_observations', 'async_predictions', 'async_upscale_context']) {
        sql.exec(
          `DELETE FROM ${table} WHERE job_id IN (SELECT job_id FROM credit_reservations WHERE user_id=?)`,
          userId
        );
      }
      for (const table of [
        'credit_reservations',
        'batch_usage',
        'native_quota_accounts',
        'free_signup_grants',
        'credit_ledger',
        'credit_accounts',
      ]) {
        sql.exec(`DELETE FROM ${table} WHERE user_id=?`, userId);
      }
    });
  }

  async setAdminCreditBalance(userId, adminId, total, expected, reason) {
    const validTotal = value => Number.isInteger(value) && value >= 0 && value <= 2 * maxCredits;
    if (
      !validUserId(userId) ||
      !validUserId(adminId) ||
      !validTotal(total) ||
      (expected !== null && !validTotal(expected)) ||
      (reason !== null && (typeof reason !== 'string' || reason.length > 500))
    ) {
      throw new Error('Invalid admin credit adjustment');
    }
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const [account] = this.storage.sql
        .exec('SELECT subscription, purchased FROM credit_accounts WHERE user_id = ?', userId)
        .toArray();
      if (!account) return { outcome: 'not_found' };
      const current = account.subscription + account.purchased;
      if (current === total) return { outcome: 'updated', purchased: account.purchased };
      if (expected !== null && current !== expected) return { outcome: 'stale' };
      const purchased = total - account.subscription;
      if (purchased < 0 || purchased > maxCredits) return { outcome: 'pool_limit' };

      const delta = purchased - account.purchased;
      account.purchased = purchased;
      const description = `[Admin: ${adminId}] Set balance to ${total}${reason ? ' - ' + reason : ''} (pool: purchased)`;
      this.#recordCreditChange(
        account,
        userId,
        delta,
        delta > 0 ? 'bonus' : 'clawback',
        'admin_' + adminId + '_' + crypto.randomUUID(),
        description
      );
      return { outcome: 'updated', purchased };
    });
  }

  importSubscriptionReferences(references) {
    if (
      !Array.isArray(references) ||
      references.length > 128 ||
      references.some(reference => typeof reference !== 'string')
    ) {
      throw new Error('Invalid historical subscription references');
    }
    this.storage.transactionSync(() => {
      for (const reference of references) {
        this.storage.sql.exec(
          'INSERT INTO subscription_grant_history VALUES (?) ON CONFLICT DO NOTHING',
          reference
        );
      }
    });
  }

  addSubscriptionCredits(userId, amount, reference = null, description = null) {
    return this.#grant('subscription', userId, amount, reference, description);
  }

  async applySubscriptionInvoice(
    userId,
    reference,
    credits,
    maxRollover,
    expirationMode,
    planName
  ) {
    if (
      !validUserId(userId) ||
      typeof reference !== 'string' ||
      !/^invoice_in_[a-zA-Z0-9_]+$/.test(reference) ||
      !Number.isInteger(credits) ||
      credits <= 0 ||
      credits > maxCredits ||
      !Number.isInteger(maxRollover) ||
      maxRollover < 0 ||
      !['never', 'end_of_cycle', 'rolling_window'].includes(expirationMode) ||
      typeof planName !== 'string' ||
      !planName.trim()
    ) {
      throw new Error('Invalid subscription invoice credit policy');
    }
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const account = this.#account(userId);
      const [existing] = this.storage.sql
        .exec(
          `SELECT user_id, amount FROM credit_ledger
         WHERE type = 'subscription' AND amount > 0 AND reference_id = ? LIMIT 1`,
          reference
        )
        .toArray();
      if (existing) {
        if (existing.user_id !== userId)
          throw new Error('Invoice already associated with a different account');
        return { applied: false, creditsAdded: existing.amount };
      }
      const marked = this.storage.sql
        .exec(
          'INSERT INTO subscription_grant_history VALUES (?) ON CONFLICT DO NOTHING RETURNING reference_id',
          reference
        )
        .toArray();
      if (!marked.length) return { applied: false, creditsAdded: 0 };

      const expires = expirationMode !== 'never';
      const creditsAdded = expires
        ? credits
        : Math.max(0, Math.min(credits, maxRollover - account.subscription - account.purchased));
      if (expires && account.subscription > 0) {
        const expired = account.subscription;
        account.subscription = 0;
        this.#recordCreditChange(
          account,
          userId,
          -expired,
          'expiration',
          reference,
          'Subscription credits expired at billing cycle end'
        );
      }
      if (creditsAdded > 0) {
        account.subscription += creditsAdded;
        this.#recordCreditChange(
          account,
          userId,
          creditsAdded,
          'subscription',
          reference,
          `Monthly subscription renewal - ${planName} plan`
        );
      }
      return { applied: true, creditsAdded };
    });
  }

  importPurchaseReferences(purchases) {
    if (
      !Array.isArray(purchases) ||
      purchases.length > 128 ||
      purchases.some(
        purchase =>
          !purchase ||
          !validUserId(purchase.userId) ||
          !Number.isInteger(purchase.amount) ||
          purchase.amount <= 0 ||
          purchase.amount > maxCredits ||
          typeof purchase.reference !== 'string' ||
          !purchase.reference.trim()
      )
    ) {
      throw new Error('Invalid historical purchases');
    }
    this.storage.transactionSync(() => {
      for (const { userId, amount, reference } of purchases) {
        if (this.#purchaseRecorded(userId, amount, reference)) continue;
        this.storage.sql.exec(
          'INSERT INTO purchase_grant_history VALUES (?, ?, ?)',
          reference,
          userId,
          amount
        );
      }
    });
  }

  addPurchasedCredits(userId, amount, reference = null, description = null) {
    if (typeof reference !== 'string' || !reference.trim()) {
      throw new Error('A payment reference is required');
    }
    return this.#grant('purchase', userId, amount, reference, description);
  }

  async holdDisputedCredits(userId, disputeId, amount) {
    if (
      !validUserId(userId) ||
      typeof disputeId !== 'string' ||
      !/^dp_[a-z0-9_]{1,140}$/i.test(disputeId) ||
      !Number.isInteger(amount) ||
      amount <= 0 ||
      amount > maxCredits
    )
      throw new Error('Invalid dispute credit hold');

    const reference = 'dispute_' + disputeId;
    const projected = await this.env.APP_DB.prepare(
      "SELECT amount FROM credit_transactions WHERE user_id = ? AND reference_id = ? AND type = 'clawback' LIMIT 1"
    )
      .bind(userId, reference)
      .first();
    if (projected) return -projected.amount;

    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const [prior] = this.storage.sql
        .exec(
          "SELECT amount FROM credit_ledger WHERE user_id = ? AND reference_id = ? AND type = 'clawback' LIMIT 1",
          userId,
          reference
        )
        .toArray();
      if (prior) return -prior.amount;
      const account = this.#account(userId);
      const subscription = Math.min(account.subscription, amount);
      const purchased = Math.min(account.purchased, amount - subscription);
      const debit = subscription + purchased;
      account.subscription -= subscription;
      account.purchased -= purchased;
      this.#recordCreditChange(
        account,
        userId,
        -debit,
        'clawback',
        reference,
        'Dispute hold: ' + disputeId
      );
      return debit;
    });
  }

  async clawbackCreditGrant(userId, reference, reason) {
    if (
      !validUserId(userId) ||
      typeof reference !== 'string' ||
      !reference.trim() ||
      reference.length > 255 ||
      typeof reason !== 'string' ||
      !reason.trim() ||
      reason.length > 1000
    ) {
      throw new Error('Valid owner, payment reference and reason are required');
    }
    const debitReference = reference + '_clawback';
    const { results: projected } = await this.env.APP_DB.prepare(
      `SELECT id, type, amount FROM credit_transactions WHERE user_id = ? AND (
         (reference_id = ? AND type IN ('purchase', 'subscription') AND amount > 0)
         OR (reference_id = ? AND type = 'clawback')
       ) LIMIT 129`
    )
      .bind(userId, reference, debitReference)
      .all();
    if (projected.length > 128) throw new Error('Credit grant requires manual review');

    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const local = this.storage.sql
        .exec(
          `SELECT transaction_id AS id, type, amount FROM credit_ledger WHERE user_id = ? AND (
           (reference_id = ? AND type IN ('purchase', 'subscription') AND amount > 0)
           OR (reference_id = ? AND type = 'clawback')
         )`,
          userId,
          reference,
          debitReference
        )
        .toArray();
      const entries = [...new Map([...projected, ...local].map(row => [row.id, row])).values()];
      if (entries.some(row => row.type === 'clawback')) return { outcome: 'replayed' };
      if (!entries.length) return { outcome: 'missing' };

      const amount = entries.reduce((sum, row) => sum + row.amount, 0);
      const account = this.#account(userId);
      const [first, second] = entries.some(row => row.type === 'subscription')
        ? ['subscription', 'purchased']
        : ['purchased', 'subscription'];
      const primary = Math.min(account[first], amount);
      const remaining = Math.min(account[second], amount - primary);
      account[first] -= primary;
      account[second] -= remaining;
      const debit = primary + remaining;
      this.#recordCreditChange(account, userId, -debit, 'clawback', debitReference, reason);
      return { outcome: 'clawed_back', debit };
    });
  }

  checkAndIncrementBatchLimit(userId, limit, windowHours = 1) {
    if (
      !validUserId(userId) ||
      !Number.isInteger(limit) ||
      limit <= 0 ||
      limit > maxCredits ||
      !Number.isInteger(windowHours) ||
      windowHours <= 0 ||
      windowHours > maxCredits
    ) {
      throw new Error('Invalid batch usage limit');
    }
    const start = Math.floor(Date.now() / hourMs) * hourMs;
    const reset = new Date(start + windowHours * hourMs).toISOString();
    return this.storage.transactionSync(() => {
      const result = this.#incrementQuota(userId, limit, start, reset);
      if (result.allowed) {
        this.storage.sql.exec(
          'INSERT INTO native_quota_accounts VALUES (?) ON CONFLICT DO NOTHING',
          userId
        );
      }
      return result;
    });
  }

  #incrementQuota(userId, limit, start, reset) {
    const sql = this.storage.sql;
    const [accepted] = sql
      .exec(
        `INSERT INTO batch_usage VALUES (?, ?, 1)
       ON CONFLICT(user_id, window_start) DO UPDATE SET count = batch_usage.count + 1
       WHERE batch_usage.count < ? RETURNING count`,
        userId,
        start,
        limit
      )
      .toArray();
    const { count } =
      accepted ??
      sql
        .exec('SELECT count FROM batch_usage WHERE user_id = ? AND window_start = ?', userId, start)
        .one();
    return { allowed: !!accepted, current_count: count, batch_limit: limit, reset_at: reset };
  }

  reconcileLegacyBatchUsage({ previousPosition, position, changes, chunk = 0, chunks = 1 }) {
    if (
      !Array.isArray(changes) ||
      changes.length > 64 ||
      changes.some(
        row =>
          !validUserId(row?.userId) ||
          !Number.isSafeInteger(row.windowStart) ||
          row.windowStart % hourMs !== 0 ||
          !(
            row.count === null ||
            (Number.isInteger(row.count) && row.count > 0 && row.count <= maxCredits)
          )
      ) ||
      new Set(changes.map(row => row.userId + ':' + row.windowStart)).size !== changes.length
    )
      throw new Error('Invalid legacy quota batch');
    return this.#reconcileLegacyChanges(
      'legacy_quota_checkpoint',
      previousPosition,
      position,
      changes,
      { chunk, chunks },
      (sql, { userId, windowStart, count }) => {
        const [owned] = sql
          .exec(
            `SELECT 1 FROM retired_credit_accounts WHERE user_id=?
           UNION ALL SELECT 1 FROM native_quota_accounts WHERE user_id=?
           UNION ALL SELECT 1 FROM credit_ledger WHERE user_id=? AND type='usage' LIMIT 1`,
            userId,
            userId,
            userId
          )
          .toArray();
        if (owned) throw new Error('Cloudflare already owns this quota account');
        if (count === null) {
          sql.exec(
            'DELETE FROM batch_usage WHERE user_id=? AND window_start=?',
            userId,
            windowStart
          );
        } else {
          sql.exec(
            `INSERT INTO batch_usage VALUES (?,?,?) ON CONFLICT(user_id,window_start)
             DO UPDATE SET count=excluded.count`,
            userId,
            windowStart,
            count
          );
        }
      }
    );
  }

  importBatchUsage(userId, windowStart, count) {
    if (
      !validUserId(userId) ||
      !Number.isSafeInteger(windowStart) ||
      windowStart % hourMs !== 0 ||
      !Number.isInteger(count) ||
      count <= 0 ||
      count > maxCredits
    ) {
      throw new Error('Invalid imported batch usage');
    }
    this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      sql.exec(
        'INSERT INTO batch_usage VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
        userId,
        windowStart,
        count
      );
      const previous = sql
        .exec(
          'SELECT count FROM batch_usage WHERE user_id = ? AND window_start = ?',
          userId,
          windowStart
        )
        .one();
      if (previous.count !== count)
        throw new Error('Imported batch usage differs from current count');
    });
  }

  async importLegacyProviderState(state, events) {
    const {
      provider,
      status,
      consecutiveFailures,
      openedUntil,
      halfOpenSince,
      lastFailureAt,
      lastSuccessAt,
      lastAlertedAt,
      updatedAt,
    } = state ?? {};
    const timestamps = [openedUntil, halfOpenSince, lastFailureAt, lastSuccessAt, lastAlertedAt];
    if (
      !validProvider(provider) ||
      !['closed', 'open', 'half_open'].includes(status) ||
      !Number.isInteger(consecutiveFailures) ||
      consecutiveFailures < 0 ||
      consecutiveFailures > maxCredits ||
      !Number.isSafeInteger(updatedAt) ||
      timestamps.some(value => value !== null && !Number.isSafeInteger(value)) ||
      !Array.isArray(events) ||
      events.length > 10_000 ||
      events.some(
        event =>
          ![0, 1].includes(event?.success) ||
          (event.failureKind !== null && typeof event.failureKind !== 'string') ||
          !Number.isSafeInteger(event.createdAt)
      )
    )
      throw new Error('Invalid legacy provider snapshot');

    const digest = await sha256Hex(
      JSON.stringify([
        status,
        consecutiveFailures,
        ...timestamps,
        updatedAt,
        events.map(event => [event.success, event.failureKind, event.createdAt]),
      ])
    );
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const [previous] = sql
        .exec('SELECT digest FROM legacy_provider_imports WHERE provider=?', provider)
        .toArray();
      if (previous) {
        if (previous.digest !== digest)
          throw new Error('Provider differs from the applied snapshot');
        return 'replayed';
      }
      if (
        sql.exec('SELECT 1 FROM provider_health_state WHERE provider=?', provider).toArray().length
      ) {
        throw new Error('Cloudflare already owns the provider');
      }
      sql.exec(
        `INSERT INTO provider_health_state
        (provider,status,consecutive_failures,opened_until,half_open_since,last_failure_at,last_success_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?)`,
        provider,
        status,
        consecutiveFailures,
        openedUntil,
        halfOpenSince,
        lastFailureAt,
        lastSuccessAt,
        updatedAt
      );
      if (lastAlertedAt !== null) {
        sql.exec('INSERT INTO provider_health_alert_claims VALUES (?,?)', provider, lastAlertedAt);
      }
      for (const { success, failureKind, createdAt } of events) {
        sql.exec(
          'INSERT INTO provider_health_events (provider,success,failure_kind,created_at) VALUES (?,?,?,?)',
          provider,
          success,
          failureKind,
          createdAt
        );
      }
      sql.exec('INSERT INTO legacy_provider_imports VALUES (?,?)', provider, digest);
      return 'applied';
    });
  }

  getProviderAvailability(provider) {
    if (!validProvider(provider)) throw new Error('Invalid processing provider');
    const [state] = this.storage.sql
      .exec(
        'SELECT status, opened_until, half_open_since FROM provider_health_state WHERE provider = ?',
        provider
      )
      .toArray();
    const now = Date.now();
    let status = state?.status ?? 'closed';
    let retryAt = null;
    if (status === 'open') {
      if (state.opened_until > now) retryAt = state.opened_until;
      else status = 'half_open';
    }
    if (status === 'half_open' && state?.half_open_since > now - halfOpenMs) {
      retryAt = state.half_open_since + halfOpenMs;
    }
    return {
      available: retryAt === null,
      status,
      retryAt: retryAt === null ? null : new Date(retryAt).toISOString(),
    };
  }

  acquireProviderPermit(provider) {
    if (!validProvider(provider)) throw new Error('Invalid processing provider');
    const now = Date.now();
    return this.storage.transactionSync(() => this.#acquireProviderPermit(provider, now));
  }

  #acquireProviderPermit(provider, now) {
    const state = this.#providerState(provider, now);
    if (state.status === 'open' && state.opened_until > now) return false;
    if (state.status === 'half_open' && state.half_open_since > now - halfOpenMs) return false;
    if (state.status !== 'closed') {
      this.storage.sql.exec(
        "UPDATE provider_health_state SET status = 'half_open', half_open_since = ?, updated_at = ? WHERE provider = ?",
        now,
        now,
        provider
      );
    }
    return true;
  }

  claimProviderHealthAlert(provider, policy) {
    const {
      windowMinutes,
      minimumAttempts,
      warningRatio,
      criticalRatio,
      criticalBaselineMultiplier,
      alertCooldownMinutes,
    } = policy;
    if (
      !validProvider(provider) ||
      !Number.isInteger(windowMinutes) ||
      windowMinutes <= 0 ||
      !Number.isInteger(minimumAttempts) ||
      minimumAttempts <= 0 ||
      ![warningRatio, criticalRatio, criticalBaselineMultiplier].every(Number.isFinite) ||
      warningRatio < 0 ||
      criticalRatio < warningRatio ||
      criticalBaselineMultiplier <= 0 ||
      !Number.isInteger(alertCooldownMinutes) ||
      alertCooldownMinutes < 0
    )
      throw new Error('Invalid provider health alert policy');

    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const now = Date.now();
      const state = this.#providerState(provider, now);
      const windowMs = windowMinutes * 60_000;
      const currentStart = now - windowMs;
      const previousStart = currentStart - windowMs;
      const dayMs = hourMs * 24;
      const current = this.#providerEventWindow(provider, currentStart, Number.MAX_SAFE_INTEGER);
      const previous = this.#providerEventWindow(provider, previousStart, currentStart);
      const baseline = this.#providerEventWindow(provider, now - 7 * dayMs, previousStart);
      const ratio = current.attempts ? current.failures / current.attempts : 0;
      const baselineRatio = baseline.attempts ? baseline.failures / baseline.attempts : null;
      let severity = null;
      if (current.attempts >= minimumAttempts) {
        const baselineExceeded =
          baselineRatio === 0
            ? current.failures > 0
            : baselineRatio !== null && ratio >= baselineRatio * criticalBaselineMultiplier;
        if (ratio >= criticalRatio || baselineExceeded) severity = 'critical';
        else if (
          ratio >= warningRatio &&
          previous.attempts >= minimumAttempts &&
          previous.failures / previous.attempts >= warningRatio
        )
          severity = 'warning';
      }
      let claimed = false;
      if (severity) {
        claimed =
          sql
            .exec(
              `INSERT INTO provider_health_alert_claims (provider, claimed_at) VALUES (?, ?)
           ON CONFLICT(provider) DO UPDATE SET claimed_at = excluded.claimed_at
           WHERE claimed_at < ? RETURNING provider`,
              provider,
              now,
              now - alertCooldownMinutes * 60_000
            )
            .toArray().length === 1;
      }
      sql.exec(
        `DELETE FROM provider_health_events WHERE id IN (
          SELECT id FROM provider_health_events WHERE provider = ? AND created_at < ?
          ORDER BY created_at LIMIT 500
        )`,
        provider,
        now - 8 * dayMs
      );
      return {
        should_alert: claimed,
        severity: claimed ? severity : null,
        attempts: current.attempts,
        failures: current.failures,
        failure_ratio: ratio,
        baseline_ratio: baselineRatio,
        billing_failures: current.billing_failures,
        circuit_status: state.status,
        retry_at: state.opened_until === null ? null : new Date(state.opened_until).toISOString(),
      };
    });
  }

  #providerEventWindow(provider, start, end) {
    return this.storage.sql
      .exec(
        `SELECT count(*) AS attempts, count(*) FILTER (WHERE success = 0) AS failures,
         count(*) FILTER (WHERE success = 0 AND failure_kind = 'billing') AS billing_failures
       FROM provider_health_events WHERE provider = ? AND created_at >= ? AND created_at < ?`,
        provider,
        start,
        end
      )
      .one();
  }

  releaseProviderHealthAlert(provider) {
    if (!validProvider(provider)) throw new Error('Invalid processing provider');
    this.storage.sql.exec('DELETE FROM provider_health_alert_claims WHERE provider = ?', provider);
  }

  recordProviderOutcome(
    provider,
    success,
    failureKind = null,
    threshold = 5,
    cooldownSeconds = 300
  ) {
    if (
      !validProvider(provider) ||
      typeof success !== 'boolean' ||
      (failureKind !== null && typeof failureKind !== 'string') ||
      !Number.isInteger(threshold) ||
      threshold < 1 ||
      threshold > maxCredits ||
      !Number.isInteger(cooldownSeconds) ||
      cooldownSeconds < 0 ||
      cooldownSeconds > maxCredits
    ) {
      throw new Error('Invalid provider circuit outcome');
    }
    this.storage.transactionSync(() =>
      this.#recordProviderOutcome(
        provider,
        success,
        failureKind,
        threshold,
        cooldownSeconds,
        Date.now()
      )
    );
  }

  #recordProviderOutcome(provider, success, failureKind, threshold, cooldownSeconds, now) {
    const sql = this.storage.sql;
    const state = this.#providerState(provider, now);
    sql.exec(
      'INSERT INTO provider_health_events (provider, success, failure_kind, created_at) VALUES (?, ?, ?, ?)',
      provider,
      Number(success),
      success ? null : failureKind,
      now
    );
    if (success) {
      sql.exec(
        `UPDATE provider_health_state SET status = 'closed', consecutive_failures = 0,
         opened_until = NULL, half_open_since = NULL, last_success_at = ?, updated_at = ? WHERE provider = ?`,
        now,
        now,
        provider
      );
      return;
    }
    const failures = state.consecutive_failures + 1;
    const open = state.status === 'half_open' || failureKind === 'billing' || failures >= threshold;
    sql.exec(
      `UPDATE provider_health_state SET status = ?, consecutive_failures = ?, opened_until = ?,
       half_open_since = NULL, last_failure_at = ?, updated_at = ? WHERE provider = ?`,
      open ? 'open' : state.status,
      failures,
      open ? now + cooldownSeconds * 1000 : state.opened_until,
      now,
      now,
      provider
    );
  }

  #providerState(provider, now) {
    const sql = this.storage.sql;
    sql.exec(
      'INSERT INTO provider_health_state (provider, updated_at) VALUES (?, ?) ON CONFLICT DO NOTHING',
      provider,
      now
    );
    return sql.exec('SELECT * FROM provider_health_state WHERE provider = ?', provider).one();
  }

  #purchaseRecorded(userId, amount, reference) {
    const sql = this.storage.sql;
    const [previous] = sql
      .exec(
        `SELECT user_id, amount FROM purchase_grant_history WHERE reference_id = ?
         UNION ALL SELECT user_id, amount FROM credit_ledger
           WHERE type = 'purchase' AND reference_id = ? LIMIT 1`,
        reference,
        reference
      )
      .toArray();
    if (previous && (previous.user_id !== userId || previous.amount !== amount)) {
      throw new Error('Payment reference belongs to a different purchase');
    }
    return Boolean(previous);
  }

  async claimFreeCreditGrant(userId, ip, userAgent, requestedCredits) {
    if (
      !validUserId(userId) ||
      typeof ip !== 'string' ||
      !ip.trim() ||
      ip.length > 64 ||
      typeof userAgent !== 'string' ||
      ![0, 3, 5].includes(requestedCredits)
    ) {
      throw new Error('Invalid free credit grant');
    }
    const salt = this.env.FREE_CREDIT_GRANT_SALT;
    if (typeof salt !== 'string' || !salt) throw new Error('Free credit grant salt is unavailable');

    const [networkHash, identityHash] = await Promise.all([
      sha256Hex(salt + ':' + ip),
      sha256Hex(salt + ':' + ip + ':' + userAgent.toLowerCase()),
    ]);
    const now = Date.now();
    const cutoff = new Date(now - signupMatchWindowMs).toISOString();
    const [history, matches] = await this.env.APP_DB.batch([
      this.env.APP_DB.prepare(
        'SELECT granted_credits FROM free_credit_grants WHERE user_id = ?'
      ).bind(userId),
      this.env.APP_DB.prepare(
        `SELECT count(*) AS count FROM free_credit_grants
         WHERE (network_hash = ? OR identity_hash = ?) AND julianday(created_at) >= julianday(?)
           AND policy_version IS NOT ?`
      ).bind(networkHash, identityHash, cutoff, freeSignupPolicy),
    ]);
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const account = this.#account(userId);
      const [local] = sql
        .exec('SELECT granted_credits FROM free_signup_grants WHERE user_id = ?', userId)
        .toArray();
      const previous = local ?? history.results[0];
      if (previous) {
        return {
          grantedCredits: previous.granted_credits,
          existingGrant: true,
          matchedAccountCount: 0,
          newTotalBalance: account.subscription + account.purchased,
        };
      }

      const { count } = sql
        .exec(
          `SELECT count(*) AS count FROM free_signup_grants
         WHERE (network_hash = ? OR identity_hash = ?) AND created_at >= ?`,
          networkHash,
          identityHash,
          cutoff
        )
        .one();
      let transactionId = null;
      if (requestedCredits > 0) {
        account.subscription += requestedCredits;
        transactionId = this.#recordCreditChange(
          account,
          userId,
          requestedCredits,
          'bonus',
          'free_grant:' + userId,
          'Initial free credit grant'
        );
      }
      sql.exec(
        `INSERT INTO free_signup_grants
           (id, user_id, identity_hash, network_hash, granted_credits, created_at, transaction_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        userId,
        identityHash,
        networkHash,
        requestedCredits,
        new Date(now).toISOString(),
        transactionId
      );
      return {
        grantedCredits: requestedCredits,
        existingGrant: false,
        matchedAccountCount: count + matches.results[0].count,
        newTotalBalance: account.subscription + account.purchased,
      };
    });
  }

  async #grant(type, userId, amount, reference, description) {
    if (!Number.isInteger(amount) || amount <= 0 || amount > maxCredits) {
      throw new Error('Credit grant amount must be a positive PostgreSQL integer');
    }
    if (
      !validUserId(userId) ||
      (reference !== null && typeof reference !== 'string') ||
      (description !== null && typeof description !== 'string')
    ) {
      throw new Error('Invalid credit grant');
    }
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const account = this.#account(userId);
      if (
        type === 'subscription' &&
        reference !== null &&
        this.storage.sql
          .exec(
            `SELECT 1 FROM subscription_grant_history WHERE reference_id = ?
             UNION ALL
             SELECT 1 FROM credit_ledger
               WHERE type = 'subscription' AND amount > 0 AND reference_id = ?
             LIMIT 1`,
            reference,
            reference
          )
          .toArray().length
      )
        return account.subscription;
      if (type === 'purchase' && this.#purchaseRecorded(userId, amount, reference)) {
        return account.purchased;
      }

      const pool = type === 'subscription' ? 'subscription' : 'purchased';
      account[pool] += amount;
      this.#recordCreditChange(account, userId, amount, type, reference, description);
      return account[pool];
    });
  }

  async consumeCredits(userId, amount, jobId, description = null) {
    if (
      !validUserId(userId) ||
      !validUserId(jobId) ||
      !Number.isInteger(amount) ||
      amount <= 0 ||
      amount > maxCredits ||
      (description !== null && typeof description !== 'string')
    ) {
      throw new Error('Invalid credit reservation');
    }
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => this.#consume(userId, amount, jobId, description));
  }

  async admitAsyncJob(input) {
    if (!validUserId(input?.userId) || !validUserId(input?.jobId)) {
      throw new Error('Job and owner are required');
    }
    const {
      userId,
      jobId,
      fingerprint,
      storagePath,
      model,
      tier,
      resultContext,
      amount,
      batchLimit,
      deliveryToken,
      deliveryHash,
      description = null,
      workerRay = null,
    } = input;
    const encoder = new TextEncoder();
    const validContext =
      typeof fingerprint === 'string' &&
      /^[0-9a-f]{64}$/.test(fingerprint) &&
      typeof storagePath === 'string' &&
      storagePath.startsWith(userId + '/') &&
      storagePath.length <= 2048 &&
      typeof model === 'string' &&
      model.length > 0 &&
      model.length <= 128 &&
      typeof tier === 'string' &&
      tier.length > 0 &&
      tier.length <= 64 &&
      resultContext &&
      typeof resultContext === 'object' &&
      !Array.isArray(resultContext) &&
      encoder.encode(JSON.stringify(resultContext)).byteLength <= 32768 &&
      typeof deliveryToken === 'string' &&
      deliveryToken.length >= 32 &&
      deliveryToken.length <= 256 &&
      (description === null || typeof description === 'string') &&
      (workerRay === null || (typeof workerRay === 'string' && workerRay.length <= 128)) &&
      Number.isInteger(amount) &&
      amount > 0 &&
      amount <= maxCredits &&
      Number.isInteger(batchLimit) &&
      batchLimit > 0 &&
      batchLimit <= maxCredits;
    let verified = false;
    if (validContext) {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(deliveryToken));
      const hex = Array.from(new Uint8Array(digest), byte =>
        byte.toString(16).padStart(2, '0')
      ).join('');
      verified = hex === deliveryHash;
    }
    await this.#scheduleProjection();
    const now = Date.now();
    const start = Math.floor(now / hourMs) * hourMs;
    const reset = new Date(start + hourMs).toISOString();
    try {
      return this.storage.transactionSync(() => {
        const sql = this.storage.sql;
        const [existing] = sql
          .exec(
            `SELECT r.user_id, c.fingerprint, c.details FROM credit_reservations r
           LEFT JOIN async_upscale_context c ON r.job_id = c.job_id WHERE r.job_id = ?`,
            jobId
          )
          .toArray();
        if (existing) {
          if (existing.user_id !== userId || !existing.details) return { outcome: 'not_found' };
          if (existing.fingerprint !== fingerprint) return { outcome: 'conflict' };
          const account = this.#account(userId);
          return {
            outcome: 'replay',
            reservation: JSON.parse(existing.details),
            balance: { ...account, total: account.subscription + account.purchased },
          };
        }
        if (!verified) throw new Error('Invalid async upscale admission context');
        const [account] = sql
          .exec('SELECT subscription, purchased FROM credit_accounts WHERE user_id = ?', userId)
          .toArray();
        if (!account) return { outcome: 'not_found' };
        const total = account.subscription + account.purchased;
        if (total > maxCredits) throw new Error('Credit total is out of integer range');
        if (total < amount) return { outcome: 'insufficient_credits', available: total };
        const { allowed, ...quota } = this.#incrementQuota(userId, batchLimit, start, reset);
        if (!allowed)
          return {
            outcome: 'batch_limit',
            retry_at: quota.reset_at,
            current_count: quota.current_count,
            batch_limit: quota.batch_limit,
          };
        if (!this.#acquireProviderPermit('image-processing', now)) throw providerUnavailable;

        const debit = this.#consume(userId, amount, jobId, description);
        const deadline = new Date(now + executionMs).toISOString();
        const reservation = {
          job_id: jobId,
          user_id: userId,
          usage_transaction_id: debit.usage_transaction_id,
          amount,
          consumed_subscription: debit.consumed_subscription,
          consumed_purchased: debit.consumed_purchased,
          status: 'processing',
          execution_mode: 'replicate_async_v1',
          request_fingerprint: fingerprint,
          input_storage_path: storagePath,
          resolved_provider: 'replicate',
          resolved_model: model,
          quality_tier: tier,
          result_context: resultContext,
          attempt_id: crypto.randomUUID(),
          attempt_started_at: new Date(now).toISOString(),
          provider_phase: 'submitting',
          provider_prediction_id: null,
          execution_deadline_at: deadline,
          next_observation_at: deadline,
          batch_window_start: new Date(start).toISOString(),
          async_delivery_token: deliveryToken,
          delivery_token_hash: deliveryHash,
          failure_reason: workerRay === null ? null : 'active_ray:' + workerRay,
        };
        sql.exec(
          'INSERT INTO async_upscale_context VALUES (?, ?, ?)',
          jobId,
          fingerprint,
          JSON.stringify(reservation)
        );
        return {
          outcome: 'admitted',
          reservation,
          balance: {
            subscription: debit.new_subscription_balance,
            purchased: debit.new_purchased_balance,
            total: debit.new_total_balance,
          },
        };
      });
    } catch (error) {
      if (error === providerUnavailable) return { outcome: 'provider_unavailable' };
      throw error;
    }
  }

  #consume(userId, amount, jobId, description) {
    const sql = this.storage.sql;
    if (sql.exec('SELECT 1 FROM credit_reservations WHERE job_id = ?', jobId).toArray().length) {
      throw new Error('Reservation already exists');
    }
    const account = this.#account(userId);
    const total = account.subscription + account.purchased;
    if (total > maxCredits) throw new Error('Credit total is out of integer range');
    if (total < amount) {
      throw new Error(`Insufficient credits. Required: ${amount}, Available: ${total}`);
    }
    const subscription = Math.min(account.subscription, amount);
    const purchased = amount - subscription;
    account.subscription -= subscription;
    account.purchased -= purchased;
    const usageId = this.#recordCreditChange(
      account,
      userId,
      -amount,
      'usage',
      jobId,
      `${description ?? 'Image processing'} (sub: ${subscription}, purchased: ${purchased})`
    );
    sql.exec(
      `INSERT INTO credit_reservations (job_id, user_id, usage_transaction_id, consumed_subscription, consumed_purchased)
       VALUES (?, ?, ?, ?, ?)`,
      jobId,
      userId,
      usageId,
      subscription,
      purchased
    );
    return {
      new_subscription_balance: account.subscription,
      new_purchased_balance: account.purchased,
      new_total_balance: total - amount,
      consumed_subscription: subscription,
      consumed_purchased: purchased,
      usage_transaction_id: usageId,
    };
  }

  async observeTail(jobId, outcome, rayBinding) {
    if (
      !validUserId(jobId) ||
      !['exception', 'exceededCpu', 'exceededMemory'].includes(outcome) ||
      typeof rayBinding !== 'string' ||
      !rayBinding.startsWith('active_ray:') ||
      rayBinding.length > 139
    ) {
      throw new Error('Invalid Tail observation');
    }
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const [job] = this.storage.sql
        .exec(
          `SELECT c.details FROM credit_reservations r
           LEFT JOIN async_upscale_context c ON c.job_id = r.job_id WHERE r.job_id = ?`,
          jobId
        )
        .toArray();
      if (!job) return 'legacy';
      if (!job.details) return 'handled';
      const reservation = JSON.parse(job.details);
      if (
        reservation.status === 'processing' &&
        reservation.failure_reason === rayBinding &&
        !reservation.hard_worker_observed_at
      ) {
        const now = new Date().toISOString();
        reservation.hard_worker_outcome = 'tail_observed_' + outcome;
        reservation.hard_worker_observed_at = now;
        this.#storeAsyncState(reservation, now);
      }
      return 'handled';
    });
  }

  async refundReservation(userId, jobId, reason = 'processing_failed') {
    if (
      !validUserId(userId) ||
      !validUserId(jobId) ||
      (reason !== null && typeof reason !== 'string')
    ) {
      throw new Error('Invalid reservation refund');
    }
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const [reservation] = sql
        .exec('SELECT * FROM credit_reservations WHERE job_id = ? AND user_id = ?', jobId, userId)
        .toArray();
      if (!reservation) throw new Error('Reservation not found');
      if (
        sql.exec('SELECT 1 FROM async_upscale_context WHERE job_id = ?', jobId).toArray().length
      ) {
        throw new Error('Async reservations require async settlement');
      }
      if (!reservation.refund_transaction_id)
        this.#refund(reservation, reason ?? 'processing_failed');
      return true;
    });
  }

  #refund(reservation, reason) {
    const {
      job_id: jobId,
      user_id: userId,
      consumed_subscription: subscription,
      consumed_purchased: purchased,
    } = reservation;
    const account = this.#account(userId);
    account.subscription += subscription;
    account.purchased += purchased;
    const refundId = this.#recordCreditChange(
      account,
      userId,
      subscription + purchased,
      'refund',
      'reservation_refund_' + jobId,
      `Automatic processing refund: ${reason} (sub: ${subscription}, purchased: ${purchased})`
    );
    this.storage.sql.exec(
      'UPDATE credit_reservations SET refund_transaction_id = ? WHERE job_id = ?',
      refundId,
      jobId
    );
    return refundId;
  }

  #account(userId) {
    const [account] = this.storage.sql
      .exec('SELECT subscription, purchased FROM credit_accounts WHERE user_id = ?', userId)
      .toArray();
    if (!account) throw new Error('Credit account not found');
    return account;
  }

  #recordCreditChange(account, userId, amount, type, reference, description) {
    const id = crypto.randomUUID();
    this.storage.sql.exec(
      'UPDATE credit_accounts SET subscription = ?, purchased = ? WHERE user_id = ?',
      account.subscription,
      account.purchased,
      userId
    );
    this.storage.sql.exec(
      `INSERT INTO credit_ledger
        (transaction_id, user_id, amount, type, reference_id, description, created_at, subscription, purchased)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      userId,
      amount,
      type,
      reference,
      description,
      new Date().toISOString(),
      account.subscription,
      account.purchased
    );
    return id;
  }

  async importLegacyAsyncJob(jobId, { observationToken, deliveryToken, deliveryExpiresAt }) {
    if (
      !validUserId(jobId) ||
      ![observationToken, deliveryToken].every(token => token === null || validUserId(token))
    )
      throw new Error('Invalid legacy async job identity or lease');

    const source = await this.env.APP_DB.prepare(
      `SELECT r.*, t.amount AS debit, t.description AS debit_description,
              t.reference_id AS debit_reference, t.created_at AS debit_created_at,
              b.seq AS balance_seq, b.subscription AS source_subscription, b.purchased AS source_purchased
       FROM processing_credit_reservations r
       JOIN credit_transactions t ON t.id = r.usage_transaction_id AND t.user_id = r.user_id AND t.type = 'usage'
       JOIN credit_balance_projection b ON b.user_id = r.user_id
       WHERE r.job_id=? AND r.status='processing' AND r.refund_transaction_id IS NULL
         AND r.execution_mode='replicate_async_v1' AND r.observation_version=0`
    )
      .bind(jobId)
      .first();
    if (!source) throw new Error('Legacy async job is missing or already settled');
    const {
      debit,
      debit_description,
      debit_reference,
      debit_created_at,
      balance_seq,
      source_subscription,
      source_purchased,
      observation_version: _,
      ...reservation
    } = source;
    const context = JSON.parse(reservation.result_context);
    const batchStart = Date.parse(reservation.batch_window_start);
    if (
      balance_seq !== 0 ||
      debit !== -reservation.amount ||
      !validUserId(reservation.attempt_id) ||
      // A job still submitting (admitted, or queued for GPU-contention recovery) has no
      // prediction yet. The DO resumes it or refunds it at the execution deadline.
      !(reservation.provider_phase === 'submitting'
        ? !reservation.provider_prediction_id &&
          [null, 'queued', 'submitting'].includes(reservation.recovery_state) &&
          Number.isFinite(Date.parse(reservation.execution_deadline_at))
        : ['processing', 'succeeded'].includes(reservation.provider_phase) &&
          reservation.provider_prediction_id) ||
      !/^[a-f0-9]{64}$/.test(reservation.request_fingerprint ?? '') ||
      typeof reservation.async_delivery_token !== 'string' ||
      (await sha256Hex(reservation.async_delivery_token)) !== reservation.delivery_token_hash ||
      !context ||
      typeof context !== 'object' ||
      Array.isArray(context) ||
      !Number.isSafeInteger(batchStart) ||
      batchStart % hourMs !== 0 ||
      (observationToken === null) !== (reservation.observation_lease_expires_at === null) ||
      (deliveryToken === null) !== (deliveryExpiresAt === null) ||
      (deliveryToken !== null &&
        !(
          Date.parse(deliveryExpiresAt) > Date.parse(reservation.delivery_attempted_at) &&
          Date.parse(deliveryExpiresAt) <= Date.parse(reservation.delivery_deadline_at)
        ))
    )
      throw new Error('Legacy async context or balance is inconsistent');

    Object.assign(reservation, {
      result_context: context,
      attempt_history: JSON.parse(reservation.attempt_history),
      observation_lease_token: observationToken,
      delivery_lease_token: deliveryToken,
      delivery_lease_expires_at: deliveryExpiresAt,
    });
    const details = JSON.stringify(reservation);
    const digest = await sha256Hex(details);
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const [prior] = sql
        .exec('SELECT digest FROM legacy_async_job_imports WHERE job_id=?', jobId)
        .toArray();
      if (prior?.digest === digest) return 'replayed';
      const userId = reservation.user_id;
      const account = this.#account(userId);
      const [native] = sql
        .exec(
          `SELECT 1 FROM credit_ledger l WHERE l.user_id=?
         AND NOT EXISTS (
           SELECT 1 FROM credit_reservations r
           JOIN legacy_async_job_imports i ON i.job_id=r.job_id
           WHERE r.usage_transaction_id=l.transaction_id
         ) LIMIT 1`,
          userId
        )
        .toArray();
      if (
        prior ||
        native ||
        account.subscription !== source_subscription ||
        account.purchased !== source_purchased
      )
        throw new Error('Legacy async job import conflicts with the credit authority');
      // The source prunes batch_usage after 24 hours, so an older window has no quota to carry
      // over and the refund path already tolerates a missing row.
      if (
        batchStart > Date.now() - 24 * hourMs &&
        !sql
          .exec(
            'SELECT count FROM batch_usage WHERE user_id=? AND window_start=?',
            userId,
            batchStart
          )
          .toArray().length
      )
        throw new Error('Legacy async quota is missing');

      sql.exec(
        `INSERT INTO credit_ledger(
          transaction_id, user_id, amount, type, reference_id, description, created_at,
          subscription, purchased, projected
         ) VALUES (?,?,?,'usage',?,?,?,?,?,1)`,
        reservation.usage_transaction_id,
        userId,
        debit,
        debit_reference,
        debit_description,
        debit_created_at,
        source_subscription,
        source_purchased
      );
      sql.exec(
        `INSERT INTO credit_reservations(job_id,user_id,usage_transaction_id,consumed_subscription,consumed_purchased)
         VALUES (?,?,?,?,?)`,
        jobId,
        userId,
        reservation.usage_transaction_id,
        reservation.consumed_subscription,
        reservation.consumed_purchased
      );
      sql.exec(
        'INSERT INTO async_upscale_context VALUES (?,?,?)',
        jobId,
        reservation.request_fingerprint,
        details
      );
      sql.exec('INSERT INTO legacy_async_job_imports VALUES (?,?)', jobId, digest);
      return 'imported';
    });
  }

  #ownedAsyncReservation(userId, jobId) {
    const [context] = this.storage.sql
      .exec(
        `SELECT c.details FROM async_upscale_context c
         JOIN credit_reservations r ON r.job_id = c.job_id
         WHERE c.job_id = ? AND r.user_id = ?`,
        jobId,
        userId
      )
      .toArray();
    return context ? JSON.parse(context.details) : null;
  }

  readAsyncJob(userId, jobId, fingerprint = null) {
    const reservation = this.#ownedAsyncReservation(userId, jobId);
    if (!reservation) {
      const existing = this.storage.sql
        .exec('SELECT 1 FROM credit_reservations WHERE job_id = ?', jobId)
        .toArray().length;
      return { outcome: !existing && fingerprint !== null ? 'new' : 'not_found' };
    }
    if (fingerprint !== null && reservation.request_fingerprint !== fingerprint) {
      return { outcome: 'conflict' };
    }
    return { outcome: 'found', ...this.#asyncSnapshot(reservation) };
  }

  #asyncSnapshot(reservation) {
    const account = this.#account(reservation.user_id);
    return {
      reservation,
      balance: { ...account, total: account.subscription + account.purchased },
    };
  }

  async claimAsyncTerminalEffects(userId, jobId) {
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (!reservation?.terminal_at || reservation.terminal_effects_claimed_at) return false;
      const now = new Date().toISOString();
      reservation.terminal_effects_claimed_at = now;
      this.#storeAsyncState(reservation, now);
      return true;
    });
  }

  async prepareAsyncRecovery(userId, jobId, attemptId, observationToken) {
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (!reservation) return { outcome: 'not_found' };
      const now = new Date().toISOString();
      if (
        reservation.status !== 'processing' ||
        reservation.provider_phase !== 'processing' ||
        (reservation.recovery_count ?? 0) !== 0 ||
        reservation.resolved_model !== 'real-esrgan' ||
        !reservation.provider_prediction_id ||
        reservation.attempt_id !== attemptId ||
        !observationToken ||
        reservation.observation_lease_token !== observationToken ||
        !reservation.observation_lease_expires_at ||
        reservation.observation_lease_expires_at <= now ||
        reservation.execution_deadline_at <= now ||
        reservation.result_context.recovery?.modelId !== 'real-esrgan-large'
      )
        return { outcome: 'unchanged', ...this.#asyncSnapshot(reservation) };

      reservation.attempt_history = [
        {
          attemptId,
          model: reservation.resolved_model,
          predictionId: reservation.provider_prediction_id,
          startedAt: reservation.attempt_started_at,
          failedAt: now,
          failure: 'gpu_contention',
        },
      ];
      reservation.attempt_id = crypto.randomUUID();
      reservation.resolved_model = 'real-esrgan-large';
      reservation.recovery_count = 1;
      reservation.recovery_state = 'queued';
      reservation.provider_prediction_id = null;
      reservation.provider_phase = 'submitting';
      reservation.next_observation_at = now;
      // The full state and immutable history supersede the first prediction projection.
      this.storage.sql.exec('UPDATE async_predictions SET projected = 1 WHERE job_id = ?', jobId);
      this.#storeObservation(reservation, now);
      return { outcome: 'queued', ...this.#asyncSnapshot(reservation) };
    });
  }

  async claimAsyncRecovery(userId, jobId) {
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (!reservation) return { outcome: 'not_found', claimed: false };
      const now = new Date().toISOString();
      const claimed =
        reservation.status === 'processing' &&
        reservation.provider_phase === 'submitting' &&
        reservation.recovery_count === 1 &&
        reservation.recovery_state === 'queued' &&
        reservation.provider_prediction_id === null &&
        reservation.execution_deadline_at > now;
      if (claimed) {
        reservation.recovery_state = 'submitting';
        reservation.next_observation_at = reservation.execution_deadline_at;
        this.#storeAsyncState(reservation, now);
      }
      return { outcome: 'found', claimed, ...this.#asyncSnapshot(reservation) };
    });
  }

  async claimAsyncObservation(userId, jobId) {
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (!reservation) return { outcome: 'not_found', claimed: false };

      const now = Date.now();
      const observedAt = new Date(now).toISOString();
      let token = null;
      if (
        reservation.status === 'processing' &&
        reservation.next_observation_at !== null &&
        reservation.next_observation_at <= observedAt &&
        (!reservation.observation_lease_expires_at ||
          reservation.observation_lease_expires_at <= observedAt) &&
        (reservation.provider_prediction_id !== null ||
          reservation.execution_deadline_at <= observedAt)
      ) {
        token = crypto.randomUUID();
        reservation.observation_lease_token = token;
        reservation.observation_lease_expires_at = new Date(now + 10_000).toISOString();
        reservation.next_observation_at = new Date(now + 5_000).toISOString();
        this.#storeAsyncState(reservation, observedAt);
      }
      return {
        outcome: 'found',
        claimed: token !== null,
        observation_token: token,
        ...this.#asyncSnapshot(reservation),
      };
    });
  }

  async recordAsyncPrediction(userId, jobId, attemptId, predictionId) {
    if (typeof predictionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(predictionId)) {
      throw new Error('Invalid provider prediction ID');
    }
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (!reservation) return false;
      if (reservation.attempt_id !== attemptId) return false;
      if (reservation.provider_prediction_id !== null) {
        return reservation.provider_prediction_id === predictionId;
      }
      const now = new Date().toISOString();
      if (
        reservation.status !== 'processing' ||
        reservation.provider_phase !== 'submitting' ||
        reservation.execution_deadline_at <= now
      )
        return false;
      reservation.provider_prediction_id = predictionId;
      reservation.provider_phase = 'processing';
      reservation.next_observation_at = now;
      if (reservation.recovery_count === 1) {
        this.#storeAsyncState(reservation, now);
        return true;
      }
      this.#writeAsyncContext(jobId, JSON.stringify(reservation));
      sql.exec(
        'INSERT INTO async_predictions (job_id, prediction_id, recorded_at) VALUES (?, ?, ?)',
        jobId,
        predictionId,
        now
      );
      return true;
    });
  }

  async applyAsyncObservation(userId, jobId, attemptId, token, observation = {}) {
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (!reservation) return { outcome: 'not_found', transitioned: false };
      const transitioned = this.#applyObservation(reservation, attemptId, token, observation);
      return { outcome: 'found', transitioned, ...this.#asyncSnapshot(reservation) };
    });
  }

  #applyObservation(reservation, attemptId, token, observation) {
    if (reservation.status !== 'processing' || reservation.attempt_id !== attemptId) return false;

    const now = Date.now();
    const timestamp = new Date(now).toISOString();
    const outputStaged = reservation.provider_phase === 'succeeded';
    const deadline = outputStaged
      ? reservation.delivery_deadline_at
      : reservation.execution_deadline_at;
    let { status, failureKind = null, failureCode, failureMessage } = observation;
    let refund = deadline <= timestamp;
    let success = false;

    if (refund) {
      failureCode = outputStaged ? 'OUTPUT_EXPIRED' : 'PROCESSING_TIMEOUT';
      failureMessage = outputStaged
        ? 'The result expired before it was downloaded.'
        : 'Processing did not finish before the deadline.';
      if (!outputStaged) failureKind = 'timeout';
    } else {
      const currentLease =
        token &&
        reservation.observation_lease_token === token &&
        reservation.observation_lease_expires_at > timestamp;
      const rejectedSubmission =
        token == null &&
        reservation.provider_prediction_id === null &&
        reservation.provider_phase === 'submitting' &&
        ['failed', 'canceled'].includes(status);
      if (
        (!currentLease && !rejectedSubmission) ||
        ['succeeded', 'failed', 'canceled'].includes(reservation.provider_phase)
      )
        return false;

      if (status == null || status === 'starting' || status === 'processing') {
        reservation.next_observation_at = new Date(
          Math.min(Date.parse(deadline), now + 5_000)
        ).toISOString();
        this.#storeObservation(reservation, timestamp);
        return false;
      }
      if (status === 'succeeded') {
        refund = this.#stageOutput(reservation, observation, now, timestamp);
        success = true;
        if (refund) {
          failureCode = 'OUTPUT_EXPIRED';
          failureMessage = 'The result expired before it was downloaded.';
        }
      } else if (status === 'failed' || status === 'canceled') {
        refund = true;
      } else {
        throw new Error('Invalid provider observation status');
      }
    }

    if (refund) {
      if (reservation.delivery_lease_expires_at > timestamp) return false;
      this.#refundAsyncObservation(reservation, status, failureCode, failureMessage, timestamp);
    }
    if (!reservation.provider_health_recorded_at && (success || failureKind !== null)) {
      if (failureKind !== null && !providerFailureKinds.includes(failureKind)) {
        throw new Error('Invalid provider failure kind');
      }
      this.#recordProviderOutcome('image-processing', success, failureKind, 5, 300, now);
      reservation.provider_health_recorded_at = timestamp;
    }
    this.#storeObservation(reservation, timestamp);
    return true;
  }

  #stageOutput(reservation, observation, now, timestamp) {
    const { outputUrl, outputMimeType, providerCompletedAt, providerExpiresAt } = observation;
    const completed =
      typeof providerCompletedAt === 'string' ? Date.parse(providerCompletedAt) : NaN;
    const expires = providerExpiresAt == null ? completed + hourMs : Date.parse(providerExpiresAt);
    if (
      typeof outputUrl !== 'string' ||
      outputUrl.length > 8192 ||
      !/^https:\/\/([a-zA-Z0-9-]+\.)*replicate\.delivery\//.test(outputUrl) ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(outputMimeType) ||
      !Number.isFinite(completed) ||
      completed > now + 60_000 ||
      !Number.isFinite(expires)
    )
      throw new Error('Invalid provider output metadata');

    const deadline = Math.min(expires - 300_000, now + 1_800_000);
    const deliveryDeadline = new Date(deadline).toISOString();
    Object.assign(reservation, {
      provider_phase: 'succeeded',
      provider_completed_at: new Date(completed).toISOString(),
      output_url: outputUrl,
      output_mime_type: outputMimeType,
      output_expires_at: deliveryDeadline,
      delivery_deadline_at: deliveryDeadline,
      output_staged_at: timestamp,
      terminal_at: timestamp,
      failure_reason: null,
      next_observation_at: deliveryDeadline,
    });
    return deadline <= now;
  }

  #refundAsyncObservation(reservation, status, failureCode, failureMessage, timestamp) {
    const sql = this.storage.sql;
    const reason = (failureMessage ?? 'Image processing failed.').slice(0, 512);
    const refundId = this.#refund(reservation, reason);
    if (!reservation.batch_slot_released_at) {
      const bindings = [reservation.user_id, Date.parse(reservation.batch_window_start)];
      sql.exec(
        'DELETE FROM batch_usage WHERE user_id = ? AND window_start = ? AND count = 1',
        ...bindings
      );
      sql.exec(
        'UPDATE batch_usage SET count = count - 1 WHERE user_id = ? AND window_start = ?',
        ...bindings
      );
      reservation.batch_slot_released_at = timestamp;
    }
    Object.assign(reservation, {
      status: 'refunded',
      refund_transaction_id: refundId,
      refunded_at: timestamp,
      failure_reason: reason,
      failure_code: (failureCode ?? 'PROCESSING_FAILED').slice(0, 64),
      output_url: null,
      next_observation_at: null,
      terminal_at: reservation.terminal_at ?? timestamp,
    });
    if (reservation.provider_phase !== 'succeeded') {
      reservation.provider_phase = status === 'canceled' ? 'canceled' : 'failed';
    }
  }

  claimAsyncDelivery(userId, jobId, deliveryHash) {
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (!reservation) {
        const legacy = this.storage.sql
          .exec('SELECT 1 FROM credit_reservations WHERE job_id = ? AND user_id = ?', jobId, userId)
          .toArray().length;
        return { outcome: legacy ? 'legacy' : 'not_found' };
      }

      const now = Date.now();
      const timestamp = new Date(now).toISOString();
      const deadline = Date.parse(reservation.delivery_deadline_at);
      if (
        !deliveryHash ||
        reservation.delivery_token_hash !== deliveryHash ||
        !reservation.output_url ||
        !reservation.output_mime_type ||
        !['processing', 'completed'].includes(reservation.status) ||
        reservation.provider_phase !== 'succeeded' ||
        !Number.isFinite(deadline) ||
        deadline <= now + 120_000
      )
        return { outcome: 'not_found' };

      if (reservation.delivery_lease_expires_at > timestamp) {
        return { outcome: 'busy', retry_at: reservation.delivery_lease_expires_at };
      }
      reservation.delivery_lease_token = crypto.randomUUID();
      reservation.delivery_lease_expires_at = new Date(
        Math.min(deadline, now + 180_000)
      ).toISOString();
      reservation.delivery_attempted_at = timestamp;
      reservation.updated_at = timestamp;
      this.#writeAsyncContext(reservation.job_id, JSON.stringify(reservation));
      return {
        outcome: 'available',
        output_url: reservation.output_url,
        output_mime_type: reservation.output_mime_type,
        output_expires_at: reservation.output_expires_at,
        lease_token: reservation.delivery_lease_token,
        lease_expires_at: reservation.delivery_lease_expires_at,
      };
    });
  }

  releaseAsyncDelivery(userId, jobId, deliveryHash, leaseToken) {
    if (!deliveryHash || !leaseToken) return false;
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      if (
        !reservation ||
        reservation.delivery_token_hash !== deliveryHash ||
        reservation.delivery_lease_token !== leaseToken ||
        !['processing', 'completed'].includes(reservation.status)
      )
        return false;
      reservation.delivery_lease_token = null;
      reservation.delivery_lease_expires_at = null;
      reservation.updated_at = new Date().toISOString();
      this.#writeAsyncContext(jobId, JSON.stringify(reservation));
      return true;
    });
  }

  async acknowledgeAsyncDelivery(userId, jobId, deliveryHash, leaseToken, output) {
    await this.#scheduleProjection();
    return this.storage.transactionSync(() => {
      const reservation = this.#ownedAsyncReservation(userId, jobId);
      const notFound = { outcome: 'not_found' };
      if (
        !reservation ||
        !deliveryHash ||
        reservation.delivery_token_hash !== deliveryHash ||
        !reservation.output_url
      )
        return notFound;
      const matchesOutput =
        output.url === reservation.output_url &&
        output.mimeType === reservation.output_mime_type &&
        (output.expiresAt == null
          ? reservation.output_expires_at == null
          : Date.parse(output.expiresAt) === Date.parse(reservation.output_expires_at));
      if (reservation.status === 'completed') {
        return matchesOutput ? { outcome: 'already_acknowledged' } : notFound;
      }
      if (reservation.status !== 'processing' || reservation.provider_phase !== 'succeeded') {
        return notFound;
      }

      const timestamp = new Date().toISOString();
      if (
        !leaseToken ||
        reservation.delivery_lease_token !== leaseToken ||
        !reservation.delivery_lease_expires_at ||
        reservation.delivery_lease_expires_at <= timestamp
      ) {
        return { outcome: 'lease_expired' };
      }
      if (!matchesOutput) return notFound;

      reservation.status = 'completed';
      reservation.completed_at ??= timestamp;
      reservation.acknowledged_at ??= timestamp;
      reservation.delivery_lease_token = null;
      reservation.delivery_lease_expires_at = null;
      this.#storeAsyncState(reservation, timestamp);
      return { outcome: 'acknowledged' };
    });
  }

  #storeObservation(reservation, timestamp) {
    reservation.observation_lease_token = null;
    reservation.observation_lease_expires_at = null;
    this.#storeAsyncState(reservation, timestamp);
  }

  #storeAsyncState(reservation, timestamp) {
    reservation.updated_at = timestamp;
    const details = JSON.stringify(reservation);
    this.#writeAsyncContext(reservation.job_id, details);
    this.storage.sql.exec(
      `INSERT INTO async_observations (job_id, details) VALUES (?, ?)
       ON CONFLICT(job_id) DO UPDATE SET details = excluded.details, version = version + 1`,
      reservation.job_id,
      details
    );
  }

  #writeAsyncContext(jobId, details) {
    this.storage.sql.exec(
      'UPDATE async_upscale_context SET details = ? WHERE job_id = ?',
      details,
      jobId
    );
  }

  async #scheduleProjection() {
    if ((await this.storage.getAlarm()) === null) {
      await this.storage.setAlarm(Date.now() + projectionDelay);
    }
  }

  async alarm() {
    if (
      !this.storage.sql
        .exec(
          `SELECT 1 FROM credit_ledger WHERE projected = 0
           UNION ALL SELECT 1 FROM free_signup_grants WHERE projected = 0
           UNION ALL SELECT 1 FROM async_predictions WHERE projected = 0
           UNION ALL SELECT 1 FROM async_observations WHERE projected_version < version LIMIT 1`
        )
        .toArray().length
    ) {
      return;
    }
    // Keep a durable retry if the projection fails after the alarm's platform retries.
    await this.storage.setAlarm(Date.now() + projectionDelay);
    await this.flush();
  }

  #reservationProjection(db, row) {
    if (row.type !== 'usage' && row.type !== 'refund') return [];
    const refund = row.type === 'refund';
    const column = refund ? 'refund_transaction_id' : 'usage_transaction_id';
    const reservation = this.storage.sql
      .exec(
        `SELECT r.*, l.created_at FROM credit_reservations r
         JOIN credit_ledger l ON l.transaction_id = r.usage_transaction_id
         WHERE r.${column} = ?`,
        row.transaction_id
      )
      .one();
    const { consumed_subscription: subscription, consumed_purchased: purchased } = reservation;
    const prefix = 'Automatic processing refund: ';
    const suffix = ` (sub: ${subscription}, purchased: ${purchased})`;
    const reason = refund ? row.description.slice(prefix.length, -suffix.length) : null;
    const [context] = this.storage.sql
      .exec('SELECT details FROM async_upscale_context WHERE job_id = ?', reservation.job_id)
      .toArray();
    const observation =
      refund &&
      context &&
      this.storage.sql
        .exec('SELECT * FROM async_observations WHERE job_id = ?', reservation.job_id)
        .one();
    return [
      db
        .prepare(
          `INSERT INTO processing_credit_reservations
           (job_id, user_id, usage_transaction_id, amount, consumed_subscription, consumed_purchased,
            status, created_at, updated_at, refund_transaction_id, refunded_at, failure_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(job_id) DO UPDATE SET
             status = CASE
               WHEN user_id <> excluded.user_id OR usage_transaction_id <> excluded.usage_transaction_id
                 OR consumed_subscription <> excluded.consumed_subscription
                 OR consumed_purchased <> excluded.consumed_purchased THEN NULL
               WHEN excluded.status = 'processing' THEN processing_credit_reservations.status
               WHEN processing_credit_reservations.status = 'processing'
                 OR refund_transaction_id = excluded.refund_transaction_id THEN 'refunded'
               ELSE NULL
             END,
             refund_transaction_id = COALESCE(refund_transaction_id, excluded.refund_transaction_id),
             refunded_at = COALESCE(refunded_at, excluded.refunded_at),
             failure_reason = COALESCE(failure_reason, excluded.failure_reason),
             updated_at = MAX(updated_at, excluded.updated_at)`
        )
        .bind(
          reservation.job_id,
          row.user_id,
          reservation.usage_transaction_id,
          subscription + purchased,
          subscription,
          purchased,
          refund ? 'refunded' : 'processing',
          reservation.created_at,
          row.created_at,
          refund ? row.transaction_id : null,
          refund ? row.created_at : null,
          reason
        ),
      ...(context ? [this.#asyncContextProjection(db, JSON.parse(context.details))] : []),
      ...(observation ? [this.#observationProjection(db, observation)] : []),
    ];
  }

  #asyncContextProjection(db, reservation) {
    return db
      .prepare(
        `UPDATE processing_credit_reservations
       SET execution_mode = CASE WHEN execution_mode IS NULL OR request_fingerprint = ?
           THEN 'replicate_async_v1' ELSE 'conflict' END,${asyncContextColumns
             .map(column => `${column} = ?`)
             .join(', ')}, failure_reason = ?
       WHERE job_id = ? AND usage_transaction_id = ? AND provider_prediction_id IS NULL AND observation_version = 0`
      )
      .bind(
        reservation.request_fingerprint,
        ...asyncContextColumns.map(column =>
          column === 'result_context' ? JSON.stringify(reservation[column]) : reservation[column]
        ),
        reservation.failure_reason,
        reservation.job_id,
        reservation.usage_transaction_id
      );
  }

  #observationProjection(db, row) {
    const reservation = JSON.parse(row.details);
    const [primary] = reservation.attempt_history ?? [];
    const fields = {
      ...reservation,
      recovery_count: reservation.recovery_count ?? 0,
      attempt_history: JSON.stringify(reservation.attempt_history ?? []),
    };
    return db
      .prepare(
        `UPDATE processing_credit_reservations SET
       status = CASE WHEN execution_mode = 'replicate_async_v1'
         AND ((attempt_id = ? AND (provider_prediction_id IS NULL OR provider_prediction_id = ?))
           OR (attempt_id = ? AND (provider_prediction_id IS NULL OR provider_prediction_id = ?)))
         AND (status = ? OR (status = 'processing' AND ? = 'completed'))
         THEN ? ELSE NULL END,
       ${asyncObservationColumns.map(column => column + ' = ?').join(', ')},
       updated_at = MAX(updated_at, ?), observation_version = ?
       WHERE job_id = ? AND observation_version <= ?`
      )
      .bind(
        reservation.attempt_id,
        reservation.provider_prediction_id,
        primary?.attemptId ?? null,
        primary?.predictionId ?? null,
        reservation.status,
        reservation.status,
        reservation.status,
        ...asyncObservationColumns.map(column => fields[column] ?? null),
        reservation.updated_at,
        row.version,
        row.job_id,
        row.version
      );
  }

  async #flushObservations() {
    const sql = this.storage.sql;
    const observations = sql
      .exec(
        `SELECT o.* FROM async_observations o
       JOIN credit_reservations r ON r.job_id = o.job_id
       JOIN credit_ledger l ON l.transaction_id = COALESCE(r.refund_transaction_id, r.usage_transaction_id)
       WHERE o.projected_version < o.version AND l.projected = 1 ORDER BY o.job_id LIMIT 32`
      )
      .toArray();
    if (!observations.length) return;
    const db = this.env.APP_DB;
    const results = await db.batch(observations.map(row => this.#observationProjection(db, row)));
    for (const [index, row] of observations.entries()) {
      if (results[index].meta.changes === 1) {
        sql.exec(
          'UPDATE async_observations SET projected_version = MAX(projected_version, ?) WHERE job_id = ?',
          row.version,
          row.job_id
        );
      }
    }
    if (results.some(result => result.meta.changes !== 1)) {
      throw new Error('Async observation projection is missing the reservation');
    }
  }

  async flush() {
    await this.#flushLedger();
    await this.#flushZeroSignupGrants();
    await this.#flushPredictions();
    await this.#flushObservations();
  }

  async #flushPredictions() {
    const predictions = this.storage.sql
      .exec(
        `SELECT p.*, json_extract(c.details, '$.attempt_id') AS attempt_id FROM async_predictions p
         JOIN async_upscale_context c ON c.job_id = p.job_id
         JOIN credit_reservations r ON r.job_id = p.job_id
         JOIN credit_ledger l ON l.transaction_id = r.usage_transaction_id
         WHERE p.projected = 0 AND l.projected = 1 ORDER BY p.job_id LIMIT 32`
      )
      .toArray();
    if (!predictions.length) return;
    const db = this.env.APP_DB;
    const results = await db.batch(
      predictions.map(row =>
        db
          .prepare(
            `UPDATE processing_credit_reservations SET
         provider_phase = CASE WHEN provider_prediction_id IS NULL AND observation_version = 0 THEN 'processing' ELSE provider_phase END,
         next_observation_at = CASE WHEN provider_prediction_id IS NULL AND observation_version = 0 THEN ? ELSE next_observation_at END,
         provider_prediction_id = ?, updated_at = MAX(updated_at, ?)
       WHERE job_id = ? AND execution_mode = 'replicate_async_v1' AND attempt_id = ?
         AND (provider_prediction_id IS NULL OR provider_prediction_id = ?)`
          )
          .bind(
            row.recorded_at,
            row.prediction_id,
            row.recorded_at,
            row.job_id,
            row.attempt_id,
            row.prediction_id
          )
      )
    );
    for (const [index, row] of predictions.entries()) {
      if (results[index].meta.changes === 1) {
        this.storage.sql.exec(
          'UPDATE async_predictions SET projected = 1 WHERE job_id = ?',
          row.job_id
        );
      }
    }
    if (results.some(result => result.meta.changes !== 1)) {
      throw new Error('Async prediction projection conflicts with the reservation');
    }
  }

  #projectSignupGrant(db, grant) {
    return db
      .prepare(
        `INSERT INTO free_credit_grants
         (id, user_id, identity_hash, network_hash, granted_credits, created_at, policy_version)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
      )
      .bind(
        grant.id,
        grant.user_id,
        grant.identity_hash,
        grant.network_hash,
        grant.granted_credits,
        grant.created_at,
        freeSignupPolicy
      );
  }

  async #flushZeroSignupGrants() {
    const grants = this.storage.sql
      .exec(
        'SELECT * FROM free_signup_grants WHERE projected = 0 AND transaction_id IS NULL ORDER BY id LIMIT 32'
      )
      .toArray();
    if (!grants.length) return;

    const db = this.env.APP_DB;
    await db.batch(grants.map(grant => this.#projectSignupGrant(db, grant)));
    this.storage.sql.exec(
      `UPDATE free_signup_grants SET projected = 1 WHERE id IN (${grants.map(() => '?').join(', ')})`,
      ...grants.map(grant => grant.id)
    );
  }

  async #flushLedger() {
    const ledger = this.storage.sql
      .exec('SELECT * FROM credit_ledger WHERE projected = 0 ORDER BY seq LIMIT 32')
      .toArray();
    if (!ledger.length) return;

    const db = this.env.APP_DB;
    const signupGrants = new Map(
      ledger
        .filter(row => row.type === 'bonus')
        .flatMap(row =>
          this.storage.sql
            .exec('SELECT * FROM free_signup_grants WHERE transaction_id = ?', row.transaction_id)
            .toArray()
            .map(grant => [row.transaction_id, grant])
        )
    );
    await db.batch(
      ledger.flatMap(row => [
        db
          .prepare(
            `INSERT INTO credit_transactions
         (id, user_id, amount, type, reference_id, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
          )
          .bind(
            row.transaction_id,
            row.user_id,
            row.amount,
            row.type,
            row.reference_id,
            row.description,
            row.created_at
          ),
        db
          .prepare(
            `INSERT INTO credit_balance_projection VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET seq = excluded.seq,
           subscription = excluded.subscription, purchased = excluded.purchased
         WHERE excluded.seq > credit_balance_projection.seq`
          )
          .bind(row.user_id, row.seq, row.subscription, row.purchased),
        ...this.#reservationProjection(db, row),
        ...(signupGrants.has(row.transaction_id)
          ? [this.#projectSignupGrant(db, signupGrants.get(row.transaction_id))]
          : []),
      ])
    );
    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        `UPDATE credit_ledger SET projected = 1 WHERE seq IN (${ledger.map(() => '?').join(', ')})`,
        ...ledger.map(row => row.seq)
      );
      for (const grant of signupGrants.values()) {
        this.storage.sql.exec('UPDATE free_signup_grants SET projected = 1 WHERE id = ?', grant.id);
      }
    });
  }
}
