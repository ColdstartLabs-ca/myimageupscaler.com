import { z } from 'zod';
import {
  advanceGalleryAuthActivity,
  normalizeGalleryAuthActivity,
} from './gallery-auth-activity.mjs';

const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const timestamp = z
  .string()
  .datetime({ offset: true })
  .transform(value => new Date(value).toISOString());
const identity = z.object({
  id: uuid,
  provider: z.string(),
  provider_id: z.string().min(1).max(255),
  created_at: timestamp,
  updated_at: timestamp,
});
const user = z.object({
  id: uuid,
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform(value => value.toLowerCase()),
  email_confirmed_at: timestamp.nullable(),
  encrypted_password: z
    .union([z.literal(''), z.string().regex(/^\$2[aby]\$10\$[./0-9A-Za-z]{53}$/)])
    .nullable(),
  banned_until: timestamp.nullable(),
  deleted_at: timestamp.nullable(),
  created_at: timestamp,
  updated_at: timestamp,
  name: z.string().max(1024).nullable(),
  auth_activity_at: z
    .string()
    .datetime({ offset: true })
    .refine(value => normalizeGalleryAuthActivity(value) !== null)
    .transform(normalizeGalleryAuthActivity)
    .optional(),
  identities: z.array(identity).max(16),
});
const page = z.array(user).min(1).max(64);

export async function readAuthSnapshotPage(connection, afterId = null) {
  const { rows } = await connection.query(
    `SELECT jsonb_build_object(
       'id', u.id,
       'email', u.email,
       'email_confirmed_at', u.email_confirmed_at,
       'encrypted_password', u.encrypted_password,
       'banned_until', u.banned_until,
       'deleted_at', u.deleted_at,
       'created_at', u.created_at,
       'updated_at', coalesce(u.updated_at, u.created_at),
       'name', coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
       'auth_activity_at', greatest(u.created_at, u.last_sign_in_at, (
         SELECT max(greatest(s.created_at, s.updated_at, s.refreshed_at AT TIME ZONE 'UTC'))
         FROM auth.sessions s WHERE s.user_id = u.id
       )),
       'identities', coalesce((
         SELECT jsonb_agg(jsonb_build_object(
           'id', i.id,
           'provider', i.provider,
           'provider_id', i.provider_id,
           'created_at', i.created_at,
           'updated_at', coalesce(i.updated_at, i.created_at)
         ) ORDER BY i.id)
         FROM auth.identities i WHERE i.user_id = u.id
       ), '[]'::jsonb)
     ) AS source_user
     FROM auth.users u
     WHERE ($1::uuid IS NULL OR u.id > $1)
     ORDER BY u.id
     LIMIT 64`,
    [afterId]
  );
  return rows.map(row => row.source_user);
}

const insertUser = `
  INSERT INTO "user" (id, email, name, emailVerified, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET email = CASE WHEN
    "user".email = excluded.email AND "user".name = excluded.name
      AND "user".emailVerified = excluded.emailVerified
      AND "user".createdAt = excluded.createdAt AND "user".updatedAt = excluded.updatedAt
    THEN "user".email ELSE NULL END`;
const insertAccount = `
  INSERT INTO account (id, userId, accountId, providerId, password, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET accountId = CASE WHEN
    account.userId = excluded.userId AND account.accountId = excluded.accountId
      AND account.providerId = excluded.providerId AND account.password IS excluded.password
      AND account.createdAt = excluded.createdAt AND account.updatedAt = excluded.updatedAt
    THEN account.accountId ELSE NULL END`;

export async function importAuthSnapshotPage(db, rows) {
  const parsed = page.safeParse(rows);
  if (!parsed.success) throw new Error('Invalid source auth snapshot page');

  const statements = [];
  const seen = new Set();
  for (const row of parsed.data) {
    if (seen.has(row.id)) throw new Error('Repeated source user in auth snapshot page');
    seen.add(row.id);
    if (row.deleted_at || (row.banned_until && Date.parse(row.banned_until) > Date.now())) {
      throw new Error('Auth snapshot contains a blocked source user');
    }
    statements.push(
      db
        .prepare(insertUser)
        .bind(
          row.id,
          row.email,
          row.name ?? '',
          Number(row.email_confirmed_at !== null),
          row.created_at,
          row.updated_at
        )
    );

    if (row.auth_activity_at) {
      statements.push(advanceGalleryAuthActivity(db, row.id, row.auth_activity_at));
    }

    let emailIdentity;
    for (const source of row.identities) {
      if (source.provider === 'email') {
        if (emailIdentity || source.provider_id !== row.id)
          throw new Error('Invalid source email identity');
        emailIdentity = source;
      } else if (source.provider === 'google' || source.provider === 'facebook') {
        statements.push(
          db
            .prepare(insertAccount)
            .bind(
              source.id,
              row.id,
              source.provider_id,
              source.provider,
              null,
              source.created_at,
              source.updated_at
            )
        );
      } else {
        throw new Error('Auth snapshot contains an unsupported source identity');
      }
    }
    if (row.encrypted_password || emailIdentity) {
      statements.push(
        db
          .prepare(insertAccount)
          .bind(
            emailIdentity?.id ?? row.id,
            row.id,
            row.id,
            'credential',
            row.encrypted_password || null,
            emailIdentity?.created_at ?? row.created_at,
            emailIdentity?.updated_at ?? row.updated_at
          )
      );
    }
  }
  // shortcut: apply the initial snapshot before target auth writes, use change replication for subsequent source updates.
  await db.batch(statements);
}
