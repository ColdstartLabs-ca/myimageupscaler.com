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

// A refresh pass trusts the source. A destination row that holds the same email or provider identity under
// another id belongs to a user that was deleted and re-created, so it goes before the upsert.
const dropStaleUser = `DELETE FROM "user" WHERE email = ? AND id != ?`;
const dropStaleAccount = `DELETE FROM account WHERE providerId = ? AND accountId = ? AND id != ?`;
const refreshUser = `
  INSERT INTO "user" (id, email, name, emailVerified, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name,
    emailVerified = excluded.emailVerified, createdAt = excluded.createdAt, updatedAt = excluded.updatedAt`;
const insertUser = `
  INSERT INTO "user" (id, email, name, emailVerified, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET email = CASE WHEN
    "user".email = excluded.email AND "user".name = excluded.name
      AND "user".emailVerified = excluded.emailVerified
      AND "user".createdAt = excluded.createdAt AND "user".updatedAt = excluded.updatedAt
    THEN "user".email ELSE NULL END`;
const refreshAccount = `
  INSERT INTO account (id, userId, accountId, providerId, password, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET userId = excluded.userId, accountId = excluded.accountId,
    providerId = excluded.providerId, password = excluded.password, createdAt = excluded.createdAt,
    updatedAt = excluded.updatedAt`;
const insertAccount = `
  INSERT INTO account (id, userId, accountId, providerId, password, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET accountId = CASE WHEN
    account.userId = excluded.userId AND account.accountId = excluded.accountId
      AND account.providerId = excluded.providerId AND account.password IS excluded.password
      AND account.createdAt = excluded.createdAt AND account.updatedAt = excluded.updatedAt
    THEN account.accountId ELSE NULL END`;

// `refresh` is the post-fence rerun: PostgreSQL is still authoritative, so rows that changed since the
// first snapshot overwrite the destination instead of failing the page.
export async function importAuthSnapshotPage(db, rows, { refresh = false } = {}) {
  const parsed = page.safeParse(rows);
  if (!parsed.success) throw new Error('Invalid source auth snapshot page');

  const statements = [];
  const seen = new Set();
  for (const row of parsed.data) {
    if (seen.has(row.id)) throw new Error('Repeated source user in auth snapshot page');
    seen.add(row.id);
    if (refresh) statements.push(db.prepare(dropStaleUser).bind(row.email, row.id));
    statements.push(
      db
        .prepare(refresh ? refreshUser : insertUser)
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
        if (refresh)
          statements.push(
            db.prepare(dropStaleAccount).bind(source.provider, source.provider_id, source.id)
          );
        statements.push(
          db
            .prepare(refresh ? refreshAccount : insertAccount)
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
          .prepare(refresh ? refreshAccount : insertAccount)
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

// Session continuity after cutover: a returning browser may hold only an expired access token plus
// its Supabase refresh token. D1 keeps the SHA-256 hash of every unrevoked token on a live session,
// so the Worker can spend each one once without Supabase Auth. Raw tokens stay in memory here.
const refreshTokenRow = z.object({
  id: z.number().int().positive(),
  token_hash: z.string().regex(/^[0-9a-f]{64}$/),
  user_id: uuid,
  session_id: uuid,
});
const liveSession = `(s.not_after IS NULL OR s.not_after > now())`;
const livenessPredicate = `r.revoked = false AND ${liveSession}`;

export async function hashRefreshToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function readRefreshTokenSnapshotPage(connection, afterId = 0, size = 256) {
  const { rows } = await connection.query(
    `SELECT r.id, r.token, r.session_id, s.user_id
     FROM auth.refresh_tokens r JOIN auth.sessions s ON s.id = r.session_id
     WHERE ${livenessPredicate} AND r.id > $1
     ORDER BY r.id LIMIT $2`,
    [afterId, size]
  );
  return Promise.all(
    rows.map(async row => ({
      id: Number(row.id),
      token_hash: await hashRefreshToken(row.token),
      user_id: row.user_id,
      session_id: row.session_id,
    }))
  );
}

// `includeExpired` ignores `not_after`. A session can expire between two runs of a resumed snapshot,
// so the count with expired sessions is the upper bound a rerun can leave in the destination.
export async function countSourceRefreshTokens(connection, { includeExpired = false } = {}) {
  const { rows } = await connection.query(
    `SELECT count(*)::int AS n FROM auth.refresh_tokens r
     JOIN auth.sessions s ON s.id = r.session_id
     WHERE ${includeExpired ? 'r.revoked = false' : livenessPredicate}`
  );
  return rows[0].n;
}

const insertRefreshToken = `
  INSERT INTO legacy_refresh_token (token_hash, source_id, user_id, session_id, revoked)
  VALUES (?, ?, ?, ?, 0)
  ON CONFLICT(token_hash) DO UPDATE SET user_id = CASE WHEN
    legacy_refresh_token.user_id = excluded.user_id
      AND legacy_refresh_token.session_id = excluded.session_id
      AND legacy_refresh_token.source_id = excluded.source_id
    THEN legacy_refresh_token.user_id ELSE NULL END`;

export async function importRefreshTokenPage(db, rows) {
  const parsed = z.array(refreshTokenRow).min(1).max(256).safeParse(rows);
  if (!parsed.success) throw new Error('Invalid source refresh token page');
  if (new Set(parsed.data.map(row => row.token_hash)).size !== parsed.data.length) {
    throw new Error('Repeated source refresh token in snapshot page');
  }
  await db.batch(
    parsed.data.map(row =>
      db.prepare(insertRefreshToken).bind(row.token_hash, row.id, row.user_id, row.session_id)
    )
  );
}

/** At the snapshot's consistent point D1 must hold exactly the live tokens the source reported. */
export async function assertRefreshTokenParity(db, sourceCount) {
  const imported = await db
    .prepare('SELECT count(*) AS n FROM legacy_refresh_token WHERE revoked = 0')
    .first('n');
  if (imported !== sourceCount) {
    throw new Error(`Refresh token parity failed: source ${sourceCount}, D1 ${imported}`);
  }
}
