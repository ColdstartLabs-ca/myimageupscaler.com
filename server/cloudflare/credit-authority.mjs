import { DurableObject } from 'cloudflare:workers';

const maxCredits = 2_147_483_647;
const projectionDelay = 1_000;
const validUserId = value =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const schema = `
  CREATE TABLE IF NOT EXISTS credit_accounts (
    user_id TEXT PRIMARY KEY NOT NULL,
    subscription INTEGER NOT NULL CHECK (subscription BETWEEN 0 AND ${maxCredits}),
    purchased INTEGER NOT NULL CHECK (purchased BETWEEN 0 AND ${maxCredits})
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
  CREATE INDEX IF NOT EXISTS pending_credit_ledger ON credit_ledger(seq) WHERE projected = 0;
  CREATE TABLE IF NOT EXISTS credit_reservations (
    job_id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES credit_accounts(user_id),
    usage_transaction_id TEXT NOT NULL UNIQUE REFERENCES credit_ledger(transaction_id),
    consumed_subscription INTEGER NOT NULL CHECK (consumed_subscription >= 0),
    consumed_purchased INTEGER NOT NULL CHECK (consumed_purchased >= 0),
    refund_transaction_id TEXT UNIQUE REFERENCES credit_ledger(transaction_id)
  ) WITHOUT ROWID;
`;

export class CreditAuthority extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.storage.sql.exec(schema);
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
        'INSERT INTO credit_accounts VALUES (?, ?, ?) ON CONFLICT(user_id) DO NOTHING',
        userId,
        subscription,
        purchased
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
    return this.storage.transactionSync(() => {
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
      if (reservation.refund_transaction_id) return true;
      const account = this.#account(userId);
      const { consumed_subscription: subscription, consumed_purchased: purchased } = reservation;
      account.subscription += subscription;
      account.purchased += purchased;
      const refundId = this.#recordCreditChange(
        account,
        userId,
        subscription + purchased,
        'refund',
        'reservation_refund_' + jobId,
        `Automatic processing refund: ${reason ?? 'processing_failed'} (sub: ${subscription}, purchased: ${purchased})`
      );
      sql.exec(
        'UPDATE credit_reservations SET refund_transaction_id = ? WHERE job_id = ?',
        refundId,
        jobId
      );
      return true;
    });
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

  async #scheduleProjection() {
    if ((await this.storage.getAlarm()) === null) {
      await this.storage.setAlarm(Date.now() + projectionDelay);
    }
  }

  async alarm() {
    if (
      !this.storage.sql.exec('SELECT 1 FROM credit_ledger WHERE projected = 0 LIMIT 1').toArray()
        .length
    ) {
      return;
    }
    // Keep a durable retry if the projection fails after the alarm's platform retries.
    await this.storage.setAlarm(Date.now() + projectionDelay);
    await this.flush();
  }

  async flush() {
    const ledger = this.storage.sql
      .exec('SELECT * FROM credit_ledger WHERE projected = 0 ORDER BY seq LIMIT 32')
      .toArray();
    if (!ledger.length) return;

    const db = this.env.APP_DB;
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
      ])
    );
    this.storage.sql.exec(
      `UPDATE credit_ledger SET projected = 1 WHERE seq IN (${ledger.map(() => '?').join(', ')})`,
      ...ledger.map(row => row.seq)
    );
  }
}
