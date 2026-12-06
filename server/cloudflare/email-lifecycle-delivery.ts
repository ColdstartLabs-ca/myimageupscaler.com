import type { IAccountDatabase } from './account-database';

type LifecycleDeliveryClaim =
  | { status: 'claimed'; claimId: string }
  | { status: 'not_claimed' | 'capacity_exhausted' };

interface ILifecycleClick {
  userId: string | null;
  blogSlug: string | null;
  key: string;
  template_name: string;
  category: string;
  preference_key: 'marketing_emails' | 'product_updates' | 'low_credit_alerts' | null;
}

export async function recordLifecycleClick(
  database: IAccountDatabase,
  queueId: string,
  destination: string,
  now: Date
): Promise<ILifecycleClick | null> {
  const deliveredQueue = `FROM email_lifecycle_queue q WHERE q.id = ?1
    AND (q.status = 'sent' OR (q.status = 'pending' AND q.delivery_started_at IS NOT NULL))`;
  const timestamp = now.toISOString();
  const metadata = JSON.stringify({ cta_destination: destination });
  const [clicked] = await database.batch([
    database
      .prepare(
        `SELECT q.user_id AS userId, json_extract(q.metadata, '$.blog_slug') AS blogSlug,
                       c.key, c.template_name, c.category, c.preference_key
                FROM email_lifecycle_queue q
                JOIN email_lifecycle_campaigns c ON c.key = q.campaign_key
                WHERE q.id IN (SELECT q.id ${deliveredQueue})`
      )
      .bind(queueId),
    ...['clicked', 'returned'].map(event =>
      database
        .prepare(
          `INSERT INTO email_lifecycle_events
          (id, queue_id, user_id, event_type, campaign_key, metadata, occurred_at)
          SELECT ?2, q.id, q.user_id, ?3, q.campaign_key, ?4, ?5 ${deliveredQueue}`
        )
        .bind(queueId, crypto.randomUUID(), event, metadata, timestamp)
    ),
    database
      .prepare(
        `UPDATE email_lifecycle_queue
                SET status = 'cancelled', reason = 'returned_from_lifecycle_email', updated_at = ?2,
                    processing_claim_id = NULL, processing_claimed_at = NULL
                WHERE user_id = (SELECT q.user_id ${deliveredQueue}) AND status = 'pending'
                  AND delivery_started_at IS NULL`
      )
      .bind(queueId, timestamp),
  ]);
  return (clicked.results[0] as ILifecycleClick | undefined) ?? null;
}

export async function recordLifecyclePurchase(
  database: IAccountDatabase,
  userId: string,
  metadata: Record<string, unknown> & { sessionId: string },
  now: Date
): Promise<string | null> {
  const timestamp = now.toISOString();
  const [attributed] = await database.batch([
    database
      .prepare(
        `INSERT INTO email_lifecycle_events
      (id, queue_id, user_id, event_type, campaign_key, metadata, occurred_at)
      SELECT ?1, click.queue_id, click.user_id, 'purchased_after_email', click.campaign_key, ?2, ?3
      FROM email_lifecycle_events click
      WHERE click.user_id = ?4 AND click.event_type = 'clicked' AND click.campaign_key IS NOT NULL
        AND julianday(click.occurred_at) BETWEEN julianday(?3, '-7 days') AND julianday(?3)
        AND NOT EXISTS (
          SELECT 1 FROM email_lifecycle_events prior
          WHERE prior.user_id = ?4 AND prior.event_type = 'purchased_after_email'
            AND json_extract(prior.metadata, '$.sessionId') = ?5
        )
      ORDER BY click.occurred_at DESC, click.id DESC LIMIT 1
      RETURNING campaign_key`
      )
      .bind(crypto.randomUUID(), JSON.stringify(metadata), timestamp, userId, metadata.sessionId),
    database
      .prepare(
        `UPDATE email_lifecycle_queue
      SET status = 'cancelled', reason = 'purchased_after_lifecycle_email', updated_at = ?,
          processing_claim_id = NULL, processing_claimed_at = NULL
      WHERE user_id = ? AND status = 'pending' AND delivery_started_at IS NULL AND changes() = 1`
      )
      .bind(timestamp, userId),
  ]);
  return (attributed.results[0] as { campaign_key: string } | undefined)?.campaign_key ?? null;
}

const eligibleQueuePolicy = `c.enabled = 1 AND q.delivery_started_at IS NULL
  AND (q.processing_claim_id IS NULL OR julianday(q.processing_claimed_at) < julianday(?1, '-10 minutes'))
  AND (c.email_type = 'transactional' OR (
    q.recipient_value_policy_version = 'v1'
    AND (q.recipient_value_decision IN ('protected', 'keep_high', 'keep_medium')
      OR (q.recipient_value_decision = 'hold_experiment'
          AND julianday(q.recipient_value_holdout_released_at) <= julianday(?1)))
  ))`;

const eligibleDelivery = `SELECT q.id, c.email_type
  FROM email_lifecycle_queue q
  JOIN email_lifecycle_campaigns c ON c.key = q.campaign_key
  LEFT JOIN email_preferences p ON p.user_id = q.user_id
  WHERE q.id = ?2 AND q.status = 'pending' AND c.enabled = 1
    AND julianday(q.scheduled_for) <= julianday(?1) AND q.delivery_started_at IS NULL
    AND COALESCE(CASE c.preference_key
      WHEN 'marketing_emails' THEN p.marketing_emails
      WHEN 'product_updates' THEN p.product_updates
      WHEN 'low_credit_alerts' THEN p.low_credit_alerts
    END, 1) = 1
    AND (
      c.email_type = 'transactional' OR (
        COALESCE(p.marketing_emails, 1) = 1
        AND q.recipient_value_policy_version = 'v1'
        AND (q.recipient_value_decision IN ('protected', 'keep_high', 'keep_medium')
          OR (q.recipient_value_decision = 'hold_experiment'
              AND julianday(q.recipient_value_holdout_released_at) <= julianday(?1)))
        AND julianday(q.scheduled_for) >= julianday(?1, CASE q.campaign_key
          WHEN 'checkout-abandoned-24h' THEN '-72 hours'
          WHEN 'first-result-followup' THEN '-7 days'
          ELSE '-30 days'
        END)
      )
    )`;

const claimCandidate = `WITH clock(reserved_since, day_start) AS (
  SELECT julianday(?1, '-10 minutes'), julianday(?1, 'start of day')
), candidate AS (
  ${eligibleDelivery}
    AND (q.processing_claim_id IS NULL OR julianday(q.processing_claimed_at) < julianday(?1, '-10 minutes'))
), decision AS (
  SELECT id, CASE WHEN email_type = 'marketing' AND (
    SELECT COUNT(*) FROM email_lifecycle_queue q
    JOIN email_lifecycle_campaigns c ON c.key = q.campaign_key
    CROSS JOIN clock
    WHERE c.email_type = 'marketing' AND (
      (q.status = 'sent' AND julianday(q.sent_at) >= clock.day_start)
      OR (q.status = 'pending' AND q.processing_claim_id IS NOT NULL
          AND julianday(q.processing_claimed_at) >= clock.reserved_since)
      OR (q.status = 'pending' AND q.delivery_started_at IS NOT NULL
          AND julianday(q.delivery_started_at) >= clock.day_start)
    )
  ) >= ?3 THEN 'capacity_exhausted' ELSE 'claimed' END AS status
  FROM candidate
)`;

export async function claimLifecycleDelivery(
  database: IAccountDatabase,
  queueId: string,
  now: Date,
  marketingLimit = 200
): Promise<LifecycleDeliveryClaim> {
  const claimId = crypto.randomUUID();
  const timestamp = now.toISOString();
  const limit = Math.min(Math.max(1, Math.trunc(marketingLimit)), 200);
  const [decision, reserved] = await database.batch([
    database
      .prepare(claimCandidate + ' SELECT status FROM decision')
      .bind(timestamp, queueId, limit),
    database
      .prepare(
        claimCandidate +
          ` UPDATE email_lifecycle_queue
            SET processing_claim_id = ?4, processing_claimed_at = ?1, updated_at = ?1
            WHERE id IN (SELECT id FROM decision WHERE status = 'claimed')
            RETURNING id`
      )
      .bind(timestamp, queueId, limit, claimId),
  ]);
  if (reserved.results.length) return { status: 'claimed', claimId };
  const observed = decision.results[0] as { status: string } | undefined;
  return {
    status: observed?.status === 'capacity_exhausted' ? 'capacity_exhausted' : 'not_claimed',
  };
}

export async function beginLifecycleDelivery(
  database: IAccountDatabase,
  queueId: string,
  claimId: string,
  now: Date,
  galleryWarning = false
): Promise<boolean> {
  const [started] = await database.batch([
    database
      .prepare(
        `UPDATE email_lifecycle_queue SET delivery_started_at = ?1, updated_at = ?1
         WHERE id IN (SELECT eligible.id FROM (
           ${eligibleDelivery} AND q.processing_claim_id = ?3
             ${galleryWarning ? 'AND EXISTS (SELECT 1 FROM gallery_expiry_warning_queue_state s WHERE s.id = q.id AND s.reason IS NULL)' : ''}
             AND julianday(q.processing_claimed_at) >= julianday(?1, '-10 minutes')
         ) AS eligible) RETURNING id`
      )
      .bind(now.toISOString(), queueId, claimId),
  ]);
  return started.results.length > 0;
}

export async function finishLifecycleDelivery(
  database: IAccountDatabase,
  queueId: string,
  claimId: string | null,
  status: 'sent' | 'failed' | 'cancelled' | 'skipped',
  now: Date,
  reason?: string,
  sentMetadata?: Record<string, unknown>
): Promise<boolean> {
  const timestamp = now.toISOString();
  const statements = [
    database
      .prepare(
        `UPDATE email_lifecycle_queue SET status = ?, reason = COALESCE(?, reason), updated_at = ?,
                                        sent_at = COALESCE(?, sent_at),
                                        processing_claim_id = NULL, processing_claimed_at = NULL
         WHERE id = ? AND status = 'pending'
           AND (processing_claim_id = ? OR (? IS NULL AND delivery_started_at IS NULL AND
             (processing_claim_id IS NULL OR julianday(processing_claimed_at) < julianday(?, '-10 minutes'))))
           AND (? <> 'sent' OR delivery_started_at IS NOT NULL) RETURNING id`
      )
      .bind(
        status,
        reason ?? null,
        timestamp,
        status === 'sent' ? timestamp : null,
        queueId,
        claimId,
        claimId,
        timestamp,
        status
      ),
  ];
  if (status === 'sent' && claimId && sentMetadata) {
    statements.push(
      database
        .prepare(
          `INSERT INTO email_lifecycle_events (id, queue_id, user_id, event_type, campaign_key, metadata, occurred_at)
           SELECT ?, id, user_id, 'sent', campaign_key, ?, ? FROM email_lifecycle_queue
           WHERE id = ? AND changes() = 1`
        )
        .bind(claimId, JSON.stringify(sentMetadata), timestamp, queueId)
    );
  }
  const [finished] = await database.batch(statements);
  return finished.results.length > 0;
}

export async function readDueLifecycleRows<TRow>(
  database: IAccountDatabase,
  now: Date,
  limit: number
): Promise<TRow[]> {
  const [query] = await database.batch([
    database
      .prepare(
        `WITH eligible AS (
           SELECT q.*, c.name AS campaign_name, c.category AS campaign_category,
             c.template_name AS campaign_template_name, c.email_type AS campaign_email_type,
             c.preference_key AS campaign_preference_key, c.enabled AS campaign_enabled,
             c.cooldown_days AS campaign_cooldown_days, c.priority AS campaign_priority,
             c.sort_priority AS campaign_sort_priority,
             row_number() OVER(PARTITION BY q.campaign_key ORDER BY q.scheduled_for, q.id) AS position
           FROM email_lifecycle_queue q JOIN email_lifecycle_campaigns c ON c.key = q.campaign_key
           WHERE q.status = 'pending' AND julianday(q.scheduled_for) <= julianday(?1)
             AND ${eligibleQueuePolicy}
         )
         SELECT * FROM eligible
         ORDER BY position, CASE campaign_priority WHEN 'transactional' THEN 0
           WHEN 'revenue_critical' THEN 1 WHEN 'lifecycle' THEN 2 WHEN 'education' THEN 3 ELSE 4 END,
           scheduled_for, id
         LIMIT ?2`
      )
      .bind(now.toISOString(), limit),
  ]);
  return query.results.map(row => {
    const sql = row as { template_data: string; metadata: string; campaign_enabled: 0 | 1 };
    return {
      ...sql,
      template_data: JSON.parse(sql.template_data),
      metadata: JSON.parse(sql.metadata),
      campaign_enabled: sql.campaign_enabled === 1,
    } as TRow;
  });
}

export async function readLifecycleQueueHealth(
  database: IAccountDatabase,
  now: Date
): Promise<Record<string, unknown>> {
  const [query] = await database.batch([
    database
      .prepare(
        `SELECT count(*) AS pending_count,
           count(*) FILTER (WHERE julianday(q.scheduled_for) <= julianday(?1)) AS overdue_count,
           count(*) FILTER (WHERE julianday(q.scheduled_for) <= julianday(?1)
             AND ${eligibleQueuePolicy}) AS eligible_count,
           count(*) FILTER (WHERE q.recipient_value_decision = 'hold_experiment') AS held_count,
           count(*) FILTER (WHERE c.email_type = 'marketing' AND (
             q.recipient_value_decision IS NULL OR q.recipient_value_policy_version IS NULL
           )) AS unclassified_count,
           min(q.scheduled_for) AS oldest_pending_scheduled_for
         FROM email_lifecycle_queue q JOIN email_lifecycle_campaigns c ON c.key = q.campaign_key
         WHERE q.status = 'pending'`
      )
      .bind(now.toISOString()),
  ]);
  return (query.results[0] as Record<string, unknown> | undefined) ?? {};
}

export async function cancelExpiredLifecycleRows(
  database: IAccountDatabase,
  now: Date
): Promise<number> {
  const [updated] = await database.batch([
    database
      .prepare(
        `UPDATE email_lifecycle_queue AS q
         SET status = 'cancelled', processing_claim_id = NULL, processing_claimed_at = NULL,
             updated_at = ?1, reason = CASE q.campaign_key
               WHEN 'checkout-abandoned-24h' THEN 'stale_checkout_recovery'
               WHEN 'first-result-followup' THEN 'stale_first_result_followup'
               ELSE 'stale_lifecycle_trigger' END
         WHERE q.status = 'pending' AND q.delivery_started_at IS NULL
           AND (q.processing_claim_id IS NULL OR julianday(q.processing_claimed_at) < julianday(?1, '-10 minutes'))
           AND EXISTS (SELECT 1 FROM email_lifecycle_campaigns c WHERE c.key = q.campaign_key AND c.email_type = 'marketing')
           AND julianday(q.scheduled_for) < julianday(?1, CASE q.campaign_key
               WHEN 'checkout-abandoned-24h' THEN '-72 hours'
               WHEN 'first-result-followup' THEN '-7 days' ELSE '-30 days' END)
         RETURNING id`
      )
      .bind(now.toISOString()),
  ]);
  return updated.results.length;
}

export async function lifecycleHealthStops(
  database: IAccountDatabase,
  since: string
): Promise<boolean> {
  const [query] = await database.batch([
    database
      .prepare(
        `WITH metrics AS (
           SELECT c.priority,
             count(*) FILTER (WHERE e.event_type = 'sent') AS sent,
             count(*) FILTER (WHERE e.event_type = 'failed') AS failed,
             count(*) FILTER (WHERE e.event_type = 'failed'
               AND json_extract(e.metadata, '$.error') = 'hard_bounce') AS bounced,
             count(*) FILTER (WHERE e.event_type = 'failed'
               AND json_extract(e.metadata, '$.error') = 'complaint') AS complaints
           FROM email_lifecycle_campaigns c LEFT JOIN email_lifecycle_events e
             ON e.campaign_key = c.key AND e.occurred_at >= ?1 GROUP BY c.priority
         ), totals AS (
           SELECT count(*) FILTER (WHERE e.event_type = 'sent' AND c.email_type = 'marketing') AS sent,
             count(*) FILTER (WHERE e.event_type = 'unsubscribed') AS unsubscribed,
             count(*) FILTER (WHERE e.event_type = 'failed'
               AND json_extract(e.metadata, '$.classification') = 'provider_blocked') AS blocked
           FROM email_lifecycle_events e LEFT JOIN email_lifecycle_campaigns c ON c.key = e.campaign_key
           WHERE e.occurred_at >= ?1
         )
         SELECT (totals.blocked > 0 OR EXISTS (
           SELECT 1 FROM metrics m WHERE m.sent + m.failed >= 500 AND (
             1.0 * m.bounced / m.sent > 0.02 OR 1.0 * totals.unsubscribed / totals.sent > 0.03
             OR 1.0 * m.complaints / m.sent > 0.001 OR 1.0 * m.failed / (m.sent + m.failed) > 0.05
           )
         )) AS stop FROM totals`
      )
      .bind(since),
  ]);
  return (query.results[0] as { stop: number } | undefined)?.stop === 1;
}

export async function retryLifecycleDelivery(
  database: IAccountDatabase,
  queueId: string,
  claimId: string,
  reason: string,
  now: Date
): Promise<boolean> {
  const retryAt = new Date(now.getTime() + 10 * 60_000).toISOString();
  const [rescheduled] = await database.batch([
    database
      .prepare(
        `UPDATE email_lifecycle_queue SET reason = ?, scheduled_for = ?, updated_at = ?,
           processing_claim_id = NULL, processing_claimed_at = NULL, delivery_started_at = NULL
         WHERE id = ? AND status = 'pending' AND processing_claim_id = ? RETURNING id`
      )
      .bind(reason, retryAt, now.toISOString(), queueId, claimId),
  ]);
  return rescheduled.results.length > 0;
}

export async function readLifecycleSuppressionHistory(
  database: IAccountDatabase,
  userId: string,
  campaignKey: string,
  queueId: string | undefined,
  timestamps: { cooldown: string; sevenDays: string; seventyTwoHours: string; ninetyDays: string }
): Promise<{
  same_campaign: number;
  pending_campaign: number;
  all_marketing: number;
  revenue_recent: number;
  revenue_total: number;
  lifecycle_total: number;
  failures: unknown[];
}> {
  const [history, failures] = await database.batch([
    database
      .prepare(
        `SELECT count(*) FILTER (WHERE q.campaign_key = ?1 AND julianday(q.created_at) >= julianday(?2)) AS same_campaign,
         EXISTS (SELECT 1 FROM email_lifecycle_queue pending
                 WHERE pending.user_id = ?5 AND pending.campaign_key = ?1 AND pending.status = 'pending'
                   AND (?6 IS NULL OR pending.id <> ?6)) AS pending_campaign,
         count(*) FILTER (WHERE c.email_type = 'marketing' AND julianday(q.created_at) >= julianday(?3)) AS all_marketing,
         count(*) FILTER (WHERE c.email_type = 'marketing' AND c.priority = 'revenue_critical'
           AND julianday(q.created_at) >= julianday(?4)) AS revenue_recent,
         count(*) FILTER (WHERE c.email_type = 'marketing' AND c.priority = 'revenue_critical'
           AND julianday(q.created_at) >= julianday(?3)) AS revenue_total,
         count(*) FILTER (WHERE c.email_type = 'marketing' AND c.priority IN ('lifecycle', 'education')
           AND julianday(q.created_at) >= julianday(?3)) AS lifecycle_total
       FROM email_lifecycle_queue q JOIN email_lifecycle_campaigns c ON c.key = q.campaign_key
       WHERE q.user_id = ?5 AND q.status = 'sent'
         AND julianday(q.created_at) >= min(julianday(?2), julianday(?3))
         AND (?6 IS NULL OR q.id <> ?6)`
      )
      .bind(
        campaignKey,
        timestamps.cooldown,
        timestamps.sevenDays,
        timestamps.seventyTwoHours,
        userId,
        queueId ?? null
      ),
    database
      .prepare(
        `SELECT provider_response FROM email_logs WHERE user_id = ? AND status = 'failed'
       AND julianday(sent_at) >= julianday(?) ORDER BY sent_at DESC LIMIT 20`
      )
      .bind(userId, timestamps.ninetyDays),
  ]);
  const counts = history.results[0] as Record<string, number>;
  return {
    same_campaign: counts.same_campaign,
    pending_campaign: counts.pending_campaign,
    all_marketing: counts.all_marketing,
    revenue_recent: counts.revenue_recent,
    revenue_total: counts.revenue_total,
    lifecycle_total: counts.lifecycle_total,
    failures: (failures.results as { provider_response: string | null }[]).map(row =>
      row.provider_response === null ? null : JSON.parse(row.provider_response)
    ),
  };
}

interface ILifecycleRecipientSignals {
  customer: {
    signup_country: string | null;
    subscription_status: string | null;
    marketing_emails: number | null;
    product_updates: number | null;
    low_credit_alerts: number | null;
    prior_pack_purchase: number;
    prior_subscription_transaction: number;
    credits_consumed: number;
    email_engaged: number;
  };
  intents: Array<{ audience_key: string; status: string; last_seen_at: string }>;
  failures: Array<{ provider_response: string | null }>;
}

export async function readLifecycleRecipientSignals(
  database: IAccountDatabase,
  userId: string,
  now: Date
): Promise<ILifecycleRecipientSignals | null> {
  const cutoff = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const [customers, intents, failures] = await database.batch([
    database
      .prepare(
        `WITH charges AS (
           SELECT COALESCE(max(type = 'purchase'), 0) AS prior_pack_purchase,
             COALESCE(max(type = 'subscription'), 0) AS prior_subscription_transaction,
             COALESCE(sum(-amount) FILTER (WHERE type = 'usage' AND amount < 0), 0) AS credits_consumed
           FROM credit_transactions WHERE user_id = ?1
         )
         SELECT u.signup_country, u.subscription_status, p.marketing_emails, p.product_updates,
           p.low_credit_alerts, charges.*, EXISTS (
             SELECT 1 FROM email_lifecycle_events WHERE user_id = ?1
               AND event_type IN ('clicked', 'returned') AND occurred_at >= ?2
           ) AS email_engaged
         FROM profiles u CROSS JOIN charges LEFT JOIN email_preferences p ON p.user_id = u.id
         WHERE u.id = ?1`
      )
      .bind(userId, cutoff(90)),
    database
      .prepare(
        `SELECT audience_key, status, last_seen_at FROM revenue_recovery_intents
         WHERE user_id = ? AND status IN ('active', 'queued') AND last_seen_at >= ?
         ORDER BY last_seen_at DESC LIMIT 100`
      )
      .bind(userId, cutoff(14)),
    database
      .prepare(
        `SELECT provider_response FROM email_logs WHERE user_id = ? AND status = 'failed' AND sent_at >= ?
         ORDER BY sent_at DESC LIMIT 100`
      )
      .bind(userId, cutoff(90)),
  ]);
  const customer = customers.results[0] as ILifecycleRecipientSignals['customer'] | undefined;
  if (!customer) return null;
  return {
    customer,
    intents: intents.results as ILifecycleRecipientSignals['intents'],
    failures: failures.results as ILifecycleRecipientSignals['failures'],
  };
}

interface ILifecycleEnqueueInput {
  userId: string;
  recipient: string;
  campaign: string;
  scheduledFor: Date;
  templateData: Record<string, unknown>;
  metadata: Record<string, unknown>;
  subscriptionId?: string;
  recoveryAudience?: string;
  reason: string | null;
  classification: {
    score: number;
    band: string;
    decision: string;
    reasons: readonly string[];
    policyVersion: string;
  } | null;
}

interface ILifecycleEnqueueRow {
  id: string;
  status: 'pending' | 'skipped';
  reason: string | null;
}

export async function enqueueLifecycleDelivery(
  database: IAccountDatabase,
  input: ILifecycleEnqueueInput,
  now: Date
): Promise<(ILifecycleEnqueueRow & { created: boolean }) | null> {
  const id = crypto.randomUUID();
  const timestamp = now.toISOString();
  const classification = input.classification;
  const recoveryAudience = input.recoveryAudience ?? null;
  const decision = `WITH decision AS (
    SELECT CASE WHEN c.email_type = 'marketing' AND (
      p.marketing_emails = 0 OR (CASE c.preference_key
        WHEN 'product_updates' THEN p.product_updates
        WHEN 'low_credit_alerts' THEN p.low_credit_alerts
      END) = 0
    ) THEN 'suppressed_preference' ELSE ?3 END AS reason
    FROM email_lifecycle_campaigns c
    JOIN "user" u ON u.id = ?2 AND u.email = ?5 AND u.emailVerified = 1
    LEFT JOIN email_preferences p ON p.user_id = u.id
    WHERE c.key = ?1 AND c.enabled = 1
      AND (?6 IS NULL OR (
        p.marketing_emails = 1 AND EXISTS (
          SELECT 1 FROM revenue_recovery_intents r
          WHERE r.user_id = u.id AND r.audience_key = ?6 AND r.status = 'active'
            AND r.identity_verified_at IS NOT NULL AND r.consent_basis = 'email_preferences.marketing_emails'
            AND julianday(r.expires_at) > julianday(?4)
        ) AND NOT EXISTS (
          SELECT 1 FROM credit_transactions t
          WHERE t.user_id = u.id AND t.type IN ('purchase', 'subscription')
        )
      ))
  )`;
  const existing = `SELECT q.id, q.status, q.reason FROM email_lifecycle_queue q CROSS JOIN decision d
    WHERE q.user_id = ?2 AND q.campaign_key = ?1 AND (
      (d.reason IS NULL AND q.status = 'pending') OR
      (d.reason IS NOT NULL AND q.status = 'skipped' AND q.reason = d.reason
       AND julianday(q.created_at) >= julianday(?4, '-1 day'))
    )`;
  const [inserted, , previous] = await database.batch([
    database
      .prepare(
        decision +
          ` INSERT INTO email_lifecycle_queue (
            id, campaign_key, user_id, recipient_email, status, reason, scheduled_for, created_at,
            updated_at, template_data, metadata, subscription_id, recipient_value_score,
            recipient_value_band, recipient_value_decision, recipient_value_reasons,
            recipient_value_policy_version, recipient_value_classified_at
          )
          SELECT ?7, ?1, ?2, ?5, CASE WHEN d.reason IS NULL THEN 'pending' ELSE 'skipped' END,
            d.reason, ?8, ?4, ?4, ?9, ?10, ?11, CASE WHEN d.reason IS NULL THEN ?12 END,
            CASE WHEN d.reason IS NULL THEN ?13 END, CASE WHEN d.reason IS NULL THEN ?14 END,
            CASE WHEN d.reason IS NULL THEN ?15 ELSE '[]' END, CASE WHEN d.reason IS NULL THEN ?16 END,
            CASE WHEN d.reason IS NULL AND ?16 IS NOT NULL THEN ?4 END
          FROM decision d WHERE NOT EXISTS (${existing})
          ON CONFLICT(user_id, campaign_key) WHERE status = 'pending' DO NOTHING
          RETURNING id, status, reason`
      )
      .bind(
        input.campaign,
        input.userId,
        input.reason,
        timestamp,
        input.recipient,
        recoveryAudience,
        id,
        input.scheduledFor.toISOString(),
        JSON.stringify(input.templateData),
        JSON.stringify(input.metadata),
        input.subscriptionId ?? null,
        classification?.score ?? null,
        classification?.band ?? null,
        classification?.decision ?? null,
        JSON.stringify(classification?.reasons ?? []),
        classification?.policyVersion ?? null
      ),
    database
      .prepare(
        `INSERT INTO email_lifecycle_events (id, queue_id, user_id, event_type, campaign_key, metadata, occurred_at)
         SELECT ?, id, user_id,
           CASE WHEN status = 'pending' THEN 'queued'
                WHEN reason = 'suppressed_preference' THEN 'suppressed_preference'
                ELSE 'suppressed_frequency_cap' END,
           campaign_key,
           CASE WHEN status = 'pending' THEN json_object('scheduledFor', scheduled_for)
                ELSE json_object('reason', reason) END, ?
         FROM email_lifecycle_queue WHERE id = ?`
      )
      .bind(crypto.randomUUID(), timestamp, id),
    database
      .prepare(decision + ' ' + existing + ' ORDER BY q.created_at DESC, q.id DESC LIMIT 1')
      .bind(
        input.campaign,
        input.userId,
        input.reason,
        timestamp,
        input.recipient,
        recoveryAudience
      ),
    ...(recoveryAudience
      ? [
          database
            .prepare(
              `UPDATE revenue_recovery_intents SET status = 'queued', queued_at = ?1, updated_at = ?1
               WHERE user_id = ?2 AND audience_key = ?3 AND status = 'active'
                 AND EXISTS (SELECT 1 FROM email_lifecycle_queue WHERE id = ?4 AND status = 'pending')`
            )
            .bind(timestamp, input.userId, recoveryAudience, id),
        ]
      : []),
  ]);
  const created = inserted.results[0] as ILifecycleEnqueueRow | undefined;
  if (created) return { ...created, created: true };
  const duplicate = previous.results[0] as ILifecycleEnqueueRow | undefined;
  return duplicate ? { ...duplicate, created: false } : null;
}
