import { atCheckpoint } from './replication-checkpoint.mjs';

export function normalizeGalleryAuthActivity(value) {
  if (typeof value !== 'string') return null;
  const match =
    /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d(?::?\d\d)?)?$/.exec(value);
  if (!match) return null;
  const [, date, time, fraction = '', offset = 'Z'] = match;
  const timezone = offset.length === 3 ? offset + ':00' : offset;
  const timestamp = new Date(date + 'T' + time + timezone);
  if (!Number.isFinite(timestamp.valueOf())) return null;
  return timestamp.toISOString().replace(/\.\d{3}Z$/, '.' + fraction.padEnd(6, '0') + 'Z');
}

export function advanceGalleryAuthActivity(database, userId, observedAt, checkpoint) {
  const statement = database.prepare(
    `INSERT INTO gallery_auth_activity (user_id, observed_at)
     SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM "user" WHERE id = ?1)
       ${checkpoint ? 'AND ' + atCheckpoint : ''}
     ON CONFLICT(user_id) DO UPDATE SET observed_at = excluded.observed_at
     WHERE excluded.observed_at > gallery_auth_activity.observed_at`
  );
  return statement.bind(userId, observedAt, ...(checkpoint ?? []));
}
