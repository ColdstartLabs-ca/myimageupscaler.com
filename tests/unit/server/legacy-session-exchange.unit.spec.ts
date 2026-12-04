import { describe, expect, it } from 'vitest';
import {
  hashRefreshToken,
  readLegacyAuthCookie,
  verifyLegacyJwt,
} from '@server/cloudflare/legacy-session-exchange';

const SECRET = 'a-synthetic-jwt-secret-for-tests-only';
const NOW = 1_800_000_000;
const SUB = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';

const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');

async function sign(
  payload: Record<string, unknown>,
  { alg = 'HS256', secret = SECRET }: { alg?: string; secret?: string } = {}
): Promise<string> {
  const signingInput = `${b64(JSON.stringify({ alg, typ: 'JWT' }))}.${b64(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))
  );
  return `${signingInput}.${alg === 'none' ? '' : b64(signature)}`;
}

const claims = {
  sub: SUB,
  session_id: SESSION,
  email: 'customer@example.test',
  aud: 'authenticated',
  exp: NOW + 600,
};

describe('verifyLegacyJwt', () => {
  it('accepts an unexpired HS256 token and returns its identity', async () => {
    await expect(verifyLegacyJwt(await sign(claims), SECRET, NOW)).resolves.toEqual({
      sub: SUB,
      sessionId: SESSION,
      email: 'customer@example.test',
    });
  });

  it('rejects a tampered payload', async () => {
    const [header, , signature] = (await sign(claims)).split('.');
    const forged = b64(JSON.stringify({ ...claims, sub: '33333333-3333-4333-8333-333333333333' }));
    await expect(
      verifyLegacyJwt(`${header}.${forged}.${signature}`, SECRET, NOW)
    ).resolves.toBeNull();
  });

  it('rejects a tampered signature', async () => {
    const token = await sign(claims);
    const flipped = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    await expect(verifyLegacyJwt(flipped, SECRET, NOW)).resolves.toBeNull();
  });

  it('rejects the wrong secret', async () => {
    await expect(
      verifyLegacyJwt(await sign(claims, { secret: 'another-secret' }), SECRET, NOW)
    ).resolves.toBeNull();
  });

  it.each(['none', 'RS256', 'HS384', 'HS512', 'ES256'])('rejects the %s algorithm', async alg => {
    await expect(verifyLegacyJwt(await sign(claims, { alg }), SECRET, NOW)).resolves.toBeNull();
  });

  it('rejects an expired token, including one that expires this second', async () => {
    await expect(
      verifyLegacyJwt(await sign({ ...claims, exp: NOW - 1 }), SECRET, NOW)
    ).resolves.toBeNull();
    await expect(
      verifyLegacyJwt(await sign({ ...claims, exp: NOW }), SECRET, NOW)
    ).resolves.toBeNull();
  });

  it.each([
    ['a missing session', { session_id: undefined }],
    ['the nil session', { session_id: '00000000-0000-0000-0000-000000000000' }],
    ['a non-UUID subject', { sub: 'not-a-uuid' }],
    ['the anon audience', { aud: 'anon' }],
    ['a missing email', { email: undefined }],
  ])('rejects %s', async (_label, patch) => {
    await expect(
      verifyLegacyJwt(await sign({ ...claims, ...patch }), SECRET, NOW)
    ).resolves.toBeNull();
  });

  it('rejects garbage and an empty secret', async () => {
    await expect(verifyLegacyJwt('a.b.c', SECRET, NOW)).resolves.toBeNull();
    await expect(verifyLegacyJwt('not-a-jwt', SECRET, NOW)).resolves.toBeNull();
    await expect(verifyLegacyJwt(await sign(claims), '', NOW)).resolves.toBeNull();
  });
});

describe('readLegacyAuthCookie', () => {
  const session = { access_token: 'access.jwt.value', refresh_token: 'abcdef123456' };

  it('reads a base64 cookie split in chunks, in numeric order', async () => {
    const text = 'base64-' + b64(JSON.stringify(session));
    const mid = Math.floor(text.length / 2);
    const cookies = [
      { name: 'sb-project-auth-token.1', value: text.slice(mid) },
      { name: 'sb-project-auth-token.0', value: text.slice(0, mid) },
      { name: 'unrelated', value: 'x' },
    ];
    expect(readLegacyAuthCookie(cookies)).toEqual({
      accessToken: 'access.jwt.value',
      refreshToken: 'abcdef123456',
    });
  });

  it('reads a plain JSON cookie and returns null for none or junk', () => {
    expect(
      readLegacyAuthCookie([
        { name: 'sb-project-auth-token', value: encodeURIComponent(JSON.stringify(session)) },
      ])?.refreshToken
    ).toBe('abcdef123456');
    expect(readLegacyAuthCookie([])).toBeNull();
    expect(readLegacyAuthCookie([{ name: 'sb-project-auth-token', value: 'junk' }])).toBeNull();
  });
});

describe('hashRefreshToken', () => {
  it('is the lowercase hex SHA-256 of the token', async () => {
    await expect(hashRefreshToken('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });
});
