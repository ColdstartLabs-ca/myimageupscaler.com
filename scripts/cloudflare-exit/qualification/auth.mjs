import { Buffer } from 'node:buffer';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { compare } from 'bcryptjs';

const LEGACY_FIXTURE_HASH = '$2a$10$abcdefghijklmnopqrstuu.sl6VqUSCqd3XO4i6erG2URZlakVxXy';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const BCRYPT_COST_10 = /^\$2[aby]\$10\$[./0-9A-Za-z]{53}$/;
const SCRYPT_HASH = /^[0-9a-f]{32}:[0-9a-f]{128}$/;
const scryptAsync = promisify(scrypt);

// Match Better Auth's native encoding and parameters so it can verify the upgraded hash.
function deriveKey(password, salt) {
  return scryptAsync(password.normalize('NFKC'), salt, 64, {
    N: 16_384,
    r: 16,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
}

async function verifyScrypt(hash, password) {
  if (typeof hash !== 'string' || !SCRYPT_HASH.test(hash)) return false;
  const [salt, key] = hash.split(':');
  return timingSafeEqual(await deriveKey(password, salt), Buffer.from(key, 'hex'));
}

function findCredential(db, email) {
  return db
    .prepare(
      `
    SELECT account.id, account.userId, account.password
    FROM account JOIN "user" ON "user".id = account.userId
    WHERE "user".email = ? AND account.providerId = 'credential'
  `
    )
    .bind(email)
    .first();
}

export async function seedAuthFixture(db, request) {
  const { userId } = (await request.json().catch(() => null)) ?? {};
  if (typeof userId !== 'string' || !UUID.test(userId)) {
    return Response.json({ error: 'Expected a lowercase UUID' }, { status: 400 });
  }
  const email = `${userId}@example.test`;
  await db.batch([
    db
      .prepare(
        `
      INSERT INTO "user" (id, name, email, emailVerified) VALUES (?, 'Qualification fixture', ?, 1)
      ON CONFLICT (id) DO NOTHING
    `
      )
      .bind(userId, email),
    db
      .prepare(
        `
      INSERT INTO account (id, userId, providerId, accountId, password)
      VALUES (?, ?, 'credential', ?, ?)
      ON CONFLICT (userId, providerId) DO NOTHING
    `
      )
      .bind(crypto.randomUUID(), userId, userId, LEGACY_FIXTURE_HASH),
  ]);
  return Response.json({ userId, email });
}

export async function qualifyLogin(db, request) {
  const { email, password } = (await request.json().catch(() => null)) ?? {};
  if (
    typeof email !== 'string' ||
    email.length > 254 ||
    typeof password !== 'string' ||
    password.length === 0 ||
    password.length > 1024 ||
    password.includes('\0')
  ) {
    return Response.json({ error: 'Expected email and password' }, { status: 400 });
  }
  const denied = () => Response.json({ error: 'Invalid credentials' }, { status: 401 });
  const account = await findCredential(db, email);
  if (!account?.password) return denied();

  const { userId } = account;
  if (!BCRYPT_COST_10.test(account.password)) {
    return (await verifyScrypt(account.password, password))
      ? Response.json({ userId, algorithm: 'scrypt', upgraded: false })
      : denied();
  }

  if (!(await compare(password, account.password))) return denied();
  const salt = randomBytes(16).toString('hex');
  const hash = `${salt}:${(await deriveKey(password, salt)).toString('hex')}`;
  const { meta } = await db
    .prepare(
      `
    UPDATE account SET password = ?, updatedAt = unixepoch() * 1000
    WHERE id = ? AND userId = ? AND providerId = 'credential' AND password = ?
  `
    )
    .bind(hash, account.id, userId, account.password)
    .run();
  const upgraded = meta.changes === 1;
  if (!upgraded) {
    // A concurrent upgrade is safe only if the current credential still accepts this password.
    const current = await findCredential(db, email);
    if (
      current?.id !== account.id ||
      current.userId !== userId ||
      !(await verifyScrypt(current.password, password))
    )
      return denied();
  }
  return Response.json({ userId, algorithm: 'bcrypt', upgraded });
}
