import { InvoiceHandler } from '@app/api/webhooks/stripe/handlers/invoice.handler';
import { stripe } from '@server/stripe';
import {
  completeSyncRun,
  isStripeNotFoundError,
  sleep,
} from '@server/services/subscription-sync.service';
import type { IAccountDatabase } from './account-database';
import {
  observeD1Subscription,
  resolveD1Subscription,
  writeD1Subscription,
  type IObservedSubscription,
} from './subscription-sync';
import { applyD1SubscriptionDeletion } from './subscription-webhook-state';

const batchSize = 40;
const profileLimit = 10;
const eligibleStatuses = ['active', 'trialing', 'past_due'];

interface IIssue {
  subId: string;
  userId: string;
  issue: string;
  action: 'auto-fixed' | 'marked-canceled' | 'replayed-subscription-handler' | 'failed';
}

export async function runD1SubscriptionReconciliation(db: IAccountDatabase): Promise<{
  success: boolean;
  processed: number;
  discrepancies: number;
  fixed: number;
  issues: IIssue[];
  syncRunId: string | null;
  hasMore: boolean;
  batchSize: number;
}> {
  const at = new Date();
  const id = crypto.randomUUID();
  const [run] = await db.batch([
    db
      .prepare(
        `INSERT INTO sync_runs(id,job_type,started_at)
       SELECT ?,'full_reconciliation',? WHERE NOT EXISTS (
         SELECT 1 FROM sync_runs WHERE job_type = 'full_reconciliation' AND status = 'running'
         AND julianday(started_at) > julianday(?)
       ) RETURNING id`
      )
      .bind(id, at.toISOString(), new Date(at.getTime() - 15 * 60_000).toISOString()),
  ]);
  const result = {
    success: true,
    processed: 0,
    discrepancies: 0,
    fixed: 0,
    issues: [] as IIssue[],
    syncRunId: run.results.length ? id : null,
    hasMore: false,
    batchSize,
  };
  if (!result.syncRunId) return result;
  try {
    const cursorQuery = `SELECT json_extract(metadata, ?) FROM sync_runs
      WHERE job_type = 'full_reconciliation' AND status = 'completed'
      ORDER BY julianday(started_at) DESC,id DESC LIMIT 1`;
    const [subscriptions, profiles] = await db.batch([
      db
        .prepare(
          `SELECT s.id,s.user_id,s.status,s.price_id,s.current_period_end,s.updated_at,p.stripe_customer_id
         FROM subscriptions s JOIN profiles p ON p.id = s.user_id
         WHERE s.status IN ('active','trialing','past_due') AND s.id GLOB 'sub_*'
           AND p.stripe_customer_id IS NOT NULL AND s.id > coalesce((${cursorQuery}), '')
         ORDER BY s.id LIMIT ?`
        )
        .bind('$.nextSubscription', batchSize + 1),
      db
        .prepare(
          `SELECT id,stripe_customer_id FROM profiles
         WHERE stripe_customer_id IS NOT NULL AND (subscription_status IS NULL OR subscription_tier IS NULL)
           AND id > coalesce((${cursorQuery}), '')
         ORDER BY id LIMIT ?`
        )
        .bind('$.nextProfile', profileLimit + 1),
    ]);
    const observed = (subscriptions.results as IObservedSubscription[]).slice(0, batchSize);
    const suspicious = (profiles.results as { id: string; stripe_customer_id: string }[]).slice(
      0,
      profileLimit
    );
    for (const row of observed) {
      result.processed++;
      try {
        const current = await stripe.subscriptions.retrieve(row.id).catch((error: unknown) => {
          if (
            isStripeNotFoundError(error) &&
            (error as { code?: string }).code === 'resource_missing'
          )
            return null;
          throw error;
        });
        if (!current) {
          result.discrepancies++;
          const cancelled = await applyD1SubscriptionDeletion(
            db,
            row.user_id,
            row.stripe_customer_id,
            row.id,
            new Date().toISOString()
          );
          result.fixed += Number(cancelled.changed);
          result.issues.push({
            subId: row.id,
            userId: row.user_id,
            issue: 'Stripe subscription is missing',
            action: 'marked-canceled',
          });
          continue;
        }
        const resolved = resolveD1Subscription(current);
        const end = Date.parse(row.current_period_end ?? '');
        const differs =
          row.status !== current.status ||
          row.price_id !== resolved.priceId ||
          !Number.isFinite(end) ||
          Math.abs(end - Date.parse(resolved.end)) > 3_600_000;
        if (differs) {
          result.discrepancies++;
          await writeD1Subscription(db, row, current, resolved);
          result.fixed++;
          result.issues.push({
            subId: row.id,
            userId: row.user_id,
            issue: 'Stripe status, price, or billing period differs',
            action: 'auto-fixed',
          });
        }
      } catch (error) {
        result.issues.push({
          subId: row.id,
          userId: row.user_id,
          issue: error instanceof Error ? error.message : 'Stripe reconciliation failed',
          action: 'failed',
        });
      } finally {
        await sleep(100);
      }
    }

    for (const profile of suspicious) {
      result.processed++;
      try {
        const { data } = await stripe.subscriptions.list({
          customer: profile.stripe_customer_id,
          status: 'all',
          limit: 5,
        });
        const current = data.find(subscription => eligibleStatuses.includes(subscription.status));
        if (!current) continue;
        const snapshot = await observeD1Subscription(db, current.id, profile.stripe_customer_id);
        const customer =
          typeof current.customer === 'string' ? current.customer : current.customer?.id;
        if (snapshot.user_id !== profile.id || customer !== profile.stripe_customer_id)
          throw new Error('Stripe returned a different subscription customer');
        result.discrepancies++;
        const resolved = resolveD1Subscription(current);
        const invoiceId =
          typeof current.latest_invoice === 'string'
            ? current.latest_invoice
            : current.latest_invoice?.id;
        if (current.status === 'active' && invoiceId) {
          const invoice = await stripe.invoices.retrieve(invoiceId);
          const invoicedSubscription =
            invoice.parent?.subscription_details?.subscription ??
            (invoice as typeof invoice & { subscription?: string }).subscription;
          if (
            invoice.id !== invoiceId ||
            (typeof invoicedSubscription === 'string'
              ? invoicedSubscription
              : invoicedSubscription?.id) !== current.id
          )
            throw new Error('Stripe recovery invoice does not match its subscription');
          if (invoice.status === 'paid')
            await InvoiceHandler.handleInvoicePaymentSucceeded(invoice);
        }
        await writeD1Subscription(db, snapshot, current, resolved);
        result.fixed++;
        result.issues.push({
          subId: current.id,
          userId: profile.id,
          issue: 'Active Stripe subscription was missing locally',
          action: 'replayed-subscription-handler',
        });
      } catch (error) {
        result.issues.push({
          subId: profile.stripe_customer_id,
          userId: profile.id,
          issue: error instanceof Error ? error.message : 'Stripe activation recovery failed',
          action: 'failed',
        });
      } finally {
        await sleep(100);
      }
    }
    const nextSubscription = subscriptions.results.length > batchSize ? observed.at(-1)?.id : null;
    const nextProfile = profiles.results.length > profileLimit ? suspicious.at(-1)?.id : null;
    result.hasMore = Boolean(nextSubscription || nextProfile);
    await completeSyncRun(
      id,
      {
        status: 'completed',
        recordsProcessed: result.processed,
        recordsFixed: result.fixed,
        discrepanciesFound: result.discrepancies,
        metadata: { nextSubscription, nextProfile, issues: result.issues },
      },
      db
    );
    return result;
  } catch (error) {
    await completeSyncRun(
      id,
      {
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : 'Reconciliation failed',
        recordsProcessed: result.processed,
        recordsFixed: result.fixed,
        discrepanciesFound: result.discrepancies,
      },
      db
    );
    throw error;
  }
}
