import type { IAccountDatabase } from './account-database';
import type { IUpdatePreferencesInput } from '@shared/validation/email.schema';

const columns =
  'user_id, marketing_emails, product_updates, low_credit_alerts, created_at, updated_at';

interface IEmailPreferenceRow {
  user_id: string;
  marketing_emails: 0 | 1;
  product_updates: 0 | 1;
  low_credit_alerts: 0 | 1;
  created_at: string;
  updated_at: string;
}

interface IEmailPreferences extends Required<IUpdatePreferencesInput> {
  user_id: string;
  created_at: string;
  updated_at: string;
}

function decodePreferences(row: IEmailPreferenceRow): IEmailPreferences {
  return {
    ...row,
    marketing_emails: row.marketing_emails === 1,
    product_updates: row.product_updates === 1,
    low_credit_alerts: row.low_credit_alerts === 1,
  };
}

export async function readEmailPreferences(
  database: IAccountDatabase,
  userId: string
): Promise<IEmailPreferences | null> {
  const [query] = await database.batch([
    database.prepare(`SELECT ${columns} FROM email_preferences WHERE user_id = ?`).bind(userId),
  ]);
  const row = query.results[0] as IEmailPreferenceRow | undefined;
  return row ? decodePreferences(row) : null;
}

export async function readEmailPreferencesForUsers(
  database: IAccountDatabase,
  userIds: string[]
): Promise<IEmailPreferences[]> {
  const statements = [];
  for (let offset = 0; offset < userIds.length; offset += 90) {
    const ids = userIds.slice(offset, offset + 90);
    statements.push(
      database
        .prepare(
          `SELECT ${columns} FROM email_preferences WHERE user_id IN (${ids.map(() => '?').join(',')})`
        )
        .bind(...ids)
    );
  }
  if (!statements.length) return [];
  const pages = await database.batch(statements);
  return pages.flatMap(({ results }) => (results as IEmailPreferenceRow[]).map(decodePreferences));
}

export async function readMarketingPreferenceByEmail(
  database: IAccountDatabase,
  email: string
): Promise<boolean | null> {
  const [query] = await database.batch([
    database
      .prepare(
        `SELECT p.marketing_emails FROM "user" u JOIN email_preferences p ON p.user_id = u.id
         WHERE u.email = ?`
      )
      .bind(email.toLowerCase()),
  ]);
  const row = query.results[0] as Pick<IEmailPreferenceRow, 'marketing_emails'> | undefined;
  return row ? row.marketing_emails === 1 : null;
}

export async function patchEmailPreferences(
  database: IAccountDatabase,
  userId: string,
  changes: IUpdatePreferencesInput
): Promise<IEmailPreferences> {
  const optOut = Object.values(changes).includes(false);
  const now = new Date().toISOString();
  const values = [changes.marketing_emails, changes.product_updates, changes.low_credit_alerts].map(
    value => (value === undefined ? null : Number(value))
  );
  const statements = [
    database
      .prepare(
        `INSERT INTO email_preferences
           (user_id, marketing_emails, product_updates, low_credit_alerts, created_at, updated_at)
         VALUES (?, COALESCE(?, 1), COALESCE(?, 1), COALESCE(?, 1), ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           marketing_emails = COALESCE(?, email_preferences.marketing_emails),
           product_updates = COALESCE(?, email_preferences.product_updates),
           low_credit_alerts = COALESCE(?, email_preferences.low_credit_alerts),
           updated_at = excluded.updated_at
         RETURNING ${columns}`
      )
      .bind(userId, ...values, now, now, ...values),
  ];
  if (optOut) {
    statements.push(
      database
        .prepare(
          `UPDATE email_lifecycle_queue SET status = 'cancelled', reason = 'email_preference_opt_out',
                                             updated_at = ?
           WHERE user_id = ? AND status = 'pending' AND delivery_started_at IS NULL`
        )
        .bind(now, userId),
      database
        .prepare(
          `INSERT INTO email_lifecycle_events (id, user_id, event_type, metadata, occurred_at)
           VALUES (?, ?, 'unsubscribed', ?, ?)`
        )
        .bind(crypto.randomUUID(), userId, JSON.stringify(changes), now)
    );
  }

  const [updated] = await database.batch(statements);
  const row = updated.results[0] as IEmailPreferenceRow | undefined;
  if (!row) throw new Error('Email preference update did not return the account');
  return decodePreferences(row);
}
