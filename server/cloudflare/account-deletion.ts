import { stripe } from '@server/stripe';
import type { IAccountDatabase } from './account-database';
import { configuredCreditAuthority } from './credit-authority-binding';

interface IAccountDeletionResult {
  hadStripeCustomer: boolean;
  hadSubscription: boolean;
  hadCreditsRemaining: boolean;
  accountAgeDays?: number;
}

export async function deleteD1Account(
  db: IAccountDatabase,
  userId: string
): Promise<IAccountDeletionResult | null> {
  const [account] = await db.batch([
    db
      .prepare(
        `SELECT u.email,p.stripe_customer_id,p.created_at,
         EXISTS(SELECT 1 FROM subscriptions s WHERE s.user_id=u.id AND s.status='active') AS active,
         coalesce(b.subscription + b.purchased,0) AS balance
       FROM "user" u LEFT JOIN profiles p ON p.id=u.id
       LEFT JOIN credit_balance_projection b ON b.user_id=u.id WHERE u.id=?`
      )
      .bind(userId),
  ]);
  const row = account.results[0] as
    | {
        email: string;
        stripe_customer_id: string | null;
        created_at: string | null;
        active: number;
        balance: number;
      }
    | undefined;
  if (!row) return null;

  const authority = configuredCreditAuthority<{ retireAccount(id: string): Promise<void> }>()
    ?.authority;
  if (!authority) throw new Error('Credit authority unavailable for account deletion');

  if (row.stripe_customer_id) {
    const customer = await stripe.customers.retrieve(row.stripe_customer_id);
    if (customer.id !== row.stripe_customer_id) throw new Error('Stripe customer identity changed');
    if (!customer.deleted) {
      const deleted = await stripe.customers.del(customer.id);
      if (deleted.id !== customer.id || !deleted.deleted)
        throw new Error('Stripe customer deletion was not confirmed');
    }
  }

  await authority.retireAccount(userId);
  const marker = db
    .prepare(
      `INSERT INTO legacy_identity_blocks(user_id,deleted)
     SELECT u.id,1 FROM "user" u LEFT JOIN profiles p ON p.id=u.id
     WHERE u.id=? AND p.stripe_customer_id IS ?
     ON CONFLICT(user_id) DO UPDATE SET deleted=1, banned_until=NULL RETURNING user_id`
    )
    .bind(userId, row.stripe_customer_id);
  const fenced = 'EXISTS (SELECT 1 FROM legacy_identity_blocks WHERE user_id=? AND deleted=1)';
  const [deleted] = await db.batch([
    marker,
    db
      .prepare(
        `DELETE FROM verification
      WHERE (identifier IN (?,?) OR (identifier LIKE 'reset-password:%' AND value=?)) AND ${fenced}`
      )
      .bind(row.email, 'email-verification:' + row.email, userId, userId),
    db.prepare(`DELETE FROM "user" WHERE id=? AND ${fenced}`).bind(userId, userId),
    db.prepare(`DELETE FROM profiles WHERE id=? AND ${fenced}`).bind(userId, userId),
    db
      .prepare(`DELETE FROM processing_credit_reservations WHERE user_id=? AND ${fenced}`)
      .bind(userId, userId),
    db
      .prepare(`DELETE FROM credit_transactions WHERE user_id=? AND ${fenced}`)
      .bind(userId, userId),
    db
      .prepare(`DELETE FROM credit_balance_projection WHERE user_id=? AND ${fenced}`)
      .bind(userId, userId),
  ]);
  if (!deleted.results.length) {
    const [done] = await db.batch([
      db
        .prepare(`SELECT 1 WHERE ${fenced} AND NOT EXISTS (SELECT 1 FROM "user" WHERE id=?)`)
        .bind(userId, userId),
    ]);
    if (!done.results.length) throw new Error('Account changed before deletion');
    return null;
  }
  return {
    hadStripeCustomer: Boolean(row.stripe_customer_id),
    hadSubscription: row.active === 1,
    hadCreditsRemaining: row.balance > 0,
    accountAgeDays: row.created_at
      ? Math.floor((Date.now() - Date.parse(row.created_at)) / 86_400_000)
      : undefined,
  };
}
