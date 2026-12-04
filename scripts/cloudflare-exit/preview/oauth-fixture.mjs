import { Buffer } from 'node:buffer';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
export const tenant = '4410a886-dbbc-4da6-8100-6c9a5f78227d';
export const identities = {
  google: {
    id: '01886185-9945-4ca3-ad72-3278e23ab51c',
    subject: '001761993752138991182',
    code: 'google',
  },
  facebook: {
    id: '8e658275-6a3c-41d4-8867-c733e856ca2e',
    subject: '00196255296359841',
    code: 'facebook',
  },
  microsoft: {
    id: 'e1b6888f-900d-4551-bff6-fd20b7435717',
    subject: 'd4d3b6f4-2619-4ee4-9f02-c3672480ce19',
    code: 'microsoft',
  },
};
let keyPair;
const keys = () =>
  (keyPair ??= crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  ));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const encoder = new TextEncoder();
const kid = 'miu-preview-oauth';

export const fixtureEmail = provider => `preview-oauth-${provider}@example.test`;
export const fixtureCredentials = provider => [
  'preview-oauth-' + provider,
  'fixture-only-' + provider,
];

export async function oauthFixture(request, url) {
  const microsoft = url.hostname === 'login.microsoftonline.com';
  const google = url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token';
  const facebook = url.hostname === 'graph.facebook.com';
  if (
    url.href === 'https://www.googleapis.com/oauth2/v3/certs' ||
    (microsoft && url.pathname === '/' + tenant + '/discovery/v2.0/keys')
  ) {
    const publicKey = await crypto.subtle.exportKey('jwk', (await keys()).publicKey);
    return Response.json({ keys: [{ ...publicKey, kid, alg: 'RS256', use: 'sig' }] });
  }
  const facebookToken = 'preview-facebook-access';
  if (facebook && url.pathname === '/debug_token') {
    const [id, secret] = fixtureCredentials('facebook');
    const valid =
      url.searchParams.get('input_token') === facebookToken &&
      url.searchParams.get('access_token') === id + '|' + secret;
    return Response.json({
      data: { is_valid: valid, app_id: id, user_id: identities.facebook.subject },
    });
  }
  if (facebook && url.pathname === '/me') {
    if (request.headers.get('Authorization') !== 'Bearer ' + facebookToken)
      return new Response(null, { status: 401 });
    return Response.json({
      id: identities.facebook.subject,
      name: 'Preview OAuth Facebook',
      email: fixtureEmail('facebook'),
      picture: { data: { url: 'https://example.test/preview-oauth-facebook.png' } },
    });
  }
  const variant = google
    ? 'google'
    : microsoft && url.pathname === '/' + tenant + '/oauth2/v2.0/token'
      ? 'microsoft'
      : facebook && url.pathname === '/v24.0/oauth/access_token'
        ? 'facebook'
        : undefined;
  if (!variant || request.method !== 'POST') return;
  const body = new URLSearchParams(await request.clone().text());
  if (body.get('grant_type') !== 'authorization_code') return;

  const [clientId, secret] = fixtureCredentials(variant);
  const code = body.get('code') ?? '';
  const [marker, challenge, suffix] = code.split('.');
  // Real Google authorization codes go to Google; only fixture codes stay synthetic.
  if (variant === 'google' && !marker.startsWith('fixture-')) return;
  const verifier = body.get('code_verifier');
  const validChallenge =
    variant === 'facebook' ||
    (verifier &&
      Buffer.from(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))).toString(
        'base64url'
      ) === challenge);
  const newGoogleAccount =
    variant === 'google' &&
    ['fixture-new', 'fixture-unverified'].includes(marker) &&
    /^[a-f0-9]{32}$/.test(suffix ?? '');
  const valid =
    (newGoogleAccount || ['fixture-allow', 'fixture-wrong-subject'].includes(marker)) &&
    validChallenge &&
    body.get('client_id') === clientId &&
    body.get('client_secret') === secret &&
    body.get('redirect_uri') === origin + '/api/auth/callback/' + variant;
  if (!valid) return Response.json({ error: 'invalid_grant' }, { status: 400 });
  if (facebook)
    return Response.json({ access_token: facebookToken, token_type: 'Bearer', expires_in: 300 });

  const { subject } = identities[variant];
  const claims = {
    iss: microsoft
      ? 'https://login.microsoftonline.com/' + tenant + '/v2.0'
      : 'https://accounts.google.com',
    aud: clientId,
    sub: microsoft ? 'preview-microsoft-legacy-subject' : subject,
    email: fixtureEmail(variant),
    email_verified: true,
    name: 'Preview OAuth Account',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
    ...(microsoft && { tid: tenant, oid: subject }),
  };
  if (marker === 'fixture-wrong-subject') {
    if (microsoft) claims.oid = 'dbb28642-9252-46e1-8d03-10e1da5450cc';
    else claims.sub = '007055555555555555555';
  }
  if (newGoogleAccount) {
    claims.email = `preview-oauth-${marker}-${suffix}@example.test`;
    claims.sub = 'preview-google-' + marker + '-' + suffix;
    claims.email_verified = marker === 'fixture-new';
  }
  const signed = encode({ alg: 'RS256', typ: 'JWT', kid }) + '.' + encode(claims);
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    (await keys()).privateKey,
    encoder.encode(signed)
  );
  return Response.json({
    access_token: 'preview-oauth-access-' + variant,
    token_type: 'Bearer',
    expires_in: 300,
    id_token: signed + '.' + Buffer.from(signature).toString('base64url'),
  });
}
