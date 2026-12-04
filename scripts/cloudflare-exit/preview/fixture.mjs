const prefix = '/__preview/supabase';
const authPassword = 'PreviewOnly2026!';
const previewId = '66666666-6666-4666-8666-666666666666';
const alternateId = '77777777-7777-4777-8777-777777777777';
const outputOwnerId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const created = '2026-12-04T04:00:00.000Z';
const imageId = 'aaaabbbb-cccc-4ddd-8eee-ffffffffffff';
const storagePath = 'preview/gallery.webp';
const accounts = new Map([
  ['9de0ff2c-5199-46f8-96b6-b97c76cad61a', 'preview-delete-account@example.test'],
  ['187278d3-8695-46d1-8d34-bce2ff95def2', 'preview-change-retention@example.test'],
  ['d4202ca2-b1b2-4359-acbd-cd69d6432801', 'preview-retention-holdout@example.test'],
  ['34167593-fff6-4792-9df1-91123f9afbd0', 'preview-change-downgrade@example.test'],
  ['c17137bf-5a10-46ad-8a24-6528523996d3', 'preview-change-upgrade@example.test'],
  [previewId, 'preview@example.test'],
  [alternateId, 'preview-alt@example.test'],
  [outputOwnerId, 'preview-output@example.test'],
  ['61333333-3333-4333-8333-333333333333', 'preview-signup@example.test'],
  ['62333333-3333-4333-8333-333333333333', 'preview-signup-paywalled@example.test'],
  ['63333333-3333-4333-8333-333333333333', 'preview-admin@example.test'],
  ['64333333-3333-4333-8333-333333333333', 'preview-reset@example.test'],
  ['65333333-3333-4333-8333-333333333333', 'preview-discount@example.test'],
  ['66333333-3333-4333-8333-333333333333', 'preview-prefs@example.test'],
  ['69333333-3333-4333-8333-333333333333', 'preview-plan-change@example.test'],
  ['76333333-3333-4333-8333-333333333333', 'preview-auto-top-up@example.test'],
  ['77333333-3333-4333-8333-333333333333', 'preview-cancel-plan@example.test'],
]);

const textEncoder = new TextEncoder();
const unknown = () =>
  Response.json({ message: 'Preview fixture route unavailable' }, { status: 404 });
const unauthorized = () =>
  Response.json({ message: 'Preview authentication required' }, { status: 401 });
function base64(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/=+$/, '')
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}
function encode(value) {
  return base64(textEncoder.encode(JSON.stringify(value)));
}
async function signature(value, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return base64(new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(value))));
}
function user(id) {
  return {
    id,
    email: accounts.get(id),
    aud: 'authenticated',
    role: 'authenticated',
    created_at: created,
    email_confirmed_at: created,
    confirmed_at: created,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
  };
}
async function session(id, env, legacySessionId = crypto.randomUUID()) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: id,
    email: accounts.get(id),
    aud: 'authenticated',
    role: 'authenticated',
    exp: now + 3600,
    iat: now,
    session_id: legacySessionId,
  };
  const unsigned = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode(payload);
  return {
    access_token: unsigned + '.' + (await signature(unsigned, env.PREVIEW_SESSION_KEY)),
    refresh_token:
      id +
      '.' +
      legacySessionId +
      '.' +
      (await signature('refresh:' + id + ':' + legacySessionId, env.PREVIEW_SESSION_KEY)),
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: now + 3600,
    user: user(id),
  };
}
function isRevokedFixtureSession(id, env) {
  return env.APP_DB.prepare(
    'SELECT session_id FROM legacy_session_revocations WHERE session_id = ?'
  )
    .bind(id)
    .first();
}

async function getFixtureSession(request, env) {
  const token = request.headers.get('authorization')?.replace(/^Bearer /i, '') ?? '';
  const [header, payload, mac] = token.split('.');
  if (!mac || mac !== (await signature(header + '.' + payload, env.PREVIEW_SESSION_KEY)))
    return null;
  try {
    const decoded = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/')));
    if (decoded.exp <= Date.now() / 1000 || !accounts.has(decoded.sub)) return null;
    if (decoded.session_id && (await isRevokedFixtureSession(decoded.session_id, env))) return null;
    return { user: user(decoded.sub), legacySessionId: decoded.session_id };
  } catch {
    return null;
  }
}

export async function serveFixture(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
  if (path === '/auth/v1/token' && request.method === 'POST') {
    const body = await request.json();
    if (!env.PREVIEW_SESSION_KEY) return unauthorized();
    const grant = url.searchParams.get('grant_type');
    if (grant === 'password' && body.password === authPassword) {
      const id = [...accounts].find(([, email]) => email === body.email)?.[0];
      if (id) return Response.json(await session(id, env));
    }
    if (grant === 'refresh_token' && typeof body.refresh_token === 'string') {
      const [id, legacySessionId, proof] = body.refresh_token.split('.');
      if (
        accounts.has(id) &&
        proof ===
          (await signature('refresh:' + id + ':' + legacySessionId, env.PREVIEW_SESSION_KEY))
      ) {
        return (await isRevokedFixtureSession(legacySessionId, env))
          ? unauthorized()
          : Response.json(await session(id, env, legacySessionId));
      }
      if (
        accounts.has(id) &&
        !proof &&
        legacySessionId === (await signature('refresh:' + id, env.PREVIEW_SESSION_KEY))
      ) {
        return Response.json(await session(id, env));
      }
    }
    return unauthorized();
  }
  if (path === '/auth/v1/user' && request.method === 'GET') {
    if (!env.PREVIEW_SESSION_KEY) return unauthorized();
    const current = await getFixtureSession(request, env);
    return current ? Response.json(current.user) : unauthorized();
  }
  if (path === '/auth/v1/logout' && request.method === 'POST') {
    if (!env.PREVIEW_SESSION_KEY) return unauthorized();
    const current = await getFixtureSession(request, env);
    if (!current) return unauthorized();
    if (current.legacySessionId) {
      await env.APP_DB.prepare(
        'INSERT INTO legacy_session_revocations (session_id, revoked_at) VALUES (?, ?) ON CONFLICT DO NOTHING'
      )
        .bind(current.legacySessionId, new Date().toISOString())
        .run();
    }
    return new Response(null, { status: 204 });
  }
  if (path === '/rest/v1/rpc/reconcile_stale_credit_reservations' && request.method === 'POST') {
    if (request.headers.get('apikey') !== 'preview-fixture-service-key') return unauthorized();
    return Response.json([{ refunded_count: 0, quarantined_count: 0 }]);
  }
  if (!path.startsWith('/rest/v1/') || request.method !== 'GET') return unknown();
  if (request.headers.get('apikey') !== 'preview-fixture-service-key') return unauthorized();
  const row = value => url.searchParams.get('id') === 'eq.' + value;
  const owner = value => url.searchParams.get('user_id') === 'eq.' + value;
  const table = path.split('/').at(-1);
  let data = [];
  if (table === 'profiles') {
    const id = [...accounts.keys()].find(row);
    if (id)
      data = [
        {
          id,
          stripe_customer_id: null,
          subscription_credits_balance: id === previewId ? 25 : 0,
          purchased_credits_balance: id === previewId ? 40 : id === alternateId ? 8 : 100,
          region_tier: 'standard',
          signup_country: 'CA',
          subscription_status: null,
          subscription_tier: null,
          role: 'user',
          created_at: created,
          updated_at: created,
        },
      ];
  }
  if (table === 'free_credit_grants' && owner(outputOwnerId)) data = [{ user_id: outputOwnerId }];
  if (table === 'saved_images' && (row(imageId) || owner(previewId)))
    data = [
      {
        id: imageId,
        user_id: previewId,
        storage_path: storagePath,
        storage_backend: 'r2',
        name: 'Preview fixture',
        original_filename: 'preview.webp',
        mime_type: 'image/webp',
        width: 512,
        height: 512,
        created_at: created,
        updated_at: created,
        expires_at: '2027-01-04T04:00:00.000Z',
      },
    ];
  const headers = { 'cache-control': 'no-store', 'content-range': data.length ? '0-0/1' : '*/0' };
  if (request.headers.get('accept')?.includes('application/vnd.pgrst.object+json')) {
    return data.length === 1
      ? Response.json(data[0], { headers })
      : Response.json({ code: 'PGRST116', message: 'No rows' }, { status: 406, headers });
  }
  return Response.json(data, { headers });
}
