import type { IAccountDatabase } from './account-database';

interface IUnrankedHoldout {
  id: string;
  cohort_key: string;
}

const candidates = `WITH candidates AS (
  SELECT q.id, q.scheduled_for, q.campaign_key, COALESCE(p.signup_country, 'UNKNOWN') AS country,
    q.user_id || '|' || COALESCE(p.signup_country, 'UNKNOWN') || '|' || q.campaign_key AS cohort_key
  FROM email_lifecycle_queue q
  JOIN email_lifecycle_campaigns c ON c.key = q.campaign_key
  LEFT JOIN profiles p ON p.id = q.user_id
  WHERE q.status = 'pending' AND c.enabled = 1 AND c.email_type = 'marketing'
    AND q.user_id IS NOT NULL AND q.recipient_value_decision = 'hold_experiment'
    AND q.recipient_value_policy_version = 'v1' AND q.recipient_value_holdout_released_at IS NULL
)`;

const fromCandidateRanks = `FROM candidates q
  LEFT JOIN email_lifecycle_holdout_ranks r
    ON r.release_day = ?1 AND r.queue_id = q.id AND r.cohort_key = q.cohort_key`;

const dayUnreleased = `NOT EXISTS (
  SELECT 1 FROM email_lifecycle_queue WHERE recipient_value_holdout_released_at >= ?1
    AND recipient_value_holdout_released_at < date(?1, '+1 day')
)`;

export async function releaseD1LifecycleHoldout(
  database: IAccountDatabase,
  now: Date,
  limit = 100
): Promise<number> {
  const timestamp = now.toISOString();
  const day = timestamp.slice(0, 10);
  const [unranked] = await database.batch([
    database
      .prepare(
        candidates +
          ` SELECT q.id, q.cohort_key ${fromCandidateRanks}
        WHERE r.digest IS NULL AND ${dayUnreleased} ORDER BY q.id LIMIT 64`
      )
      .bind(day),
  ]);
  const encoder = new TextEncoder();
  // Bound per-request hashing and keep completed ranks across repeated cron invocations.
  const ranks = await Promise.all(
    (unranked.results as IUnrankedHoldout[]).map(async row => {
      const bytes = await crypto.subtle.digest(
        'SHA-256',
        encoder.encode(`v1|${day}|${row.cohort_key}`)
      );
      const digest = Array.from(new Uint8Array(bytes), byte =>
        byte.toString(16).padStart(2, '0')
      ).join('');
      return { ...row, digest };
    })
  );
  const results = await database.batch([
    ...(ranks.length
      ? [
          database
            .prepare(
              `INSERT INTO email_lifecycle_holdout_ranks (release_day, queue_id, cohort_key, digest)
                 SELECT ?1, q.id, json_extract(r.value, '$.cohort_key'), json_extract(r.value, '$.digest')
                 FROM json_each(?2) r JOIN email_lifecycle_queue q ON q.id = json_extract(r.value, '$.id')
                 WHERE ${dayUnreleased}
                 ON CONFLICT(release_day, queue_id) DO UPDATE SET
                   cohort_key = excluded.cohort_key, digest = excluded.digest`
            )
            .bind(day, JSON.stringify(ranks)),
        ]
      : []),
    database
      .prepare(
        candidates +
          `, ranked AS (
            SELECT q.id, q.scheduled_for, count(*) OVER stratum AS stratum_count,
              row_number() OVER (PARTITION BY q.country, q.campaign_key ORDER BY r.digest, q.id) AS position
            ${fromCandidateRanks} WINDOW stratum AS (PARTITION BY q.country, q.campaign_key)
          ), selected AS (
            SELECT id FROM ranked WHERE position <= stratum_count / 10
            ORDER BY substr(scheduled_for, 1, 19),
              CAST('0.' || replace(substr(scheduled_for, 21), 'Z', '') AS REAL), position, id
            LIMIT ?2
          )
          UPDATE email_lifecycle_queue SET recipient_value_holdout_released_at = ?3, updated_at = ?4
          WHERE id IN (SELECT id FROM selected) AND ${dayUnreleased}
            AND NOT EXISTS (SELECT 1 ${fromCandidateRanks} WHERE r.digest IS NULL)
          RETURNING id`
      )
      .bind(day, Math.min(Math.max(1, Math.trunc(limit)), 100), day + 'T00:00:00.000Z', timestamp),
    database.prepare('DELETE FROM email_lifecycle_holdout_ranks WHERE release_day < ?').bind(day),
  ]);
  return results[ranks.length ? 1 : 0].results.length;
}
