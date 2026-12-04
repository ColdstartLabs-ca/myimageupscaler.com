import { Buffer } from 'node:buffer';

export const uploadPath = '/__preview/r2-upload/';
const inputPattern =
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(jpg|png|webp|heic)$/;
const encoder = new TextEncoder();

async function signatureKey(secret, usage) {
  if (!secret) throw new Error('Preview upload signing key is unavailable');
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  );
}

const signedData = (path, size, mime, expires) =>
  encoder.encode(JSON.stringify(['preview-r2-put', path, size, mime, expires]));

export async function issuePreviewUpload(origin, path, { sizeBytes, mimeType }, secret) {
  if (!inputPattern.test(path)) throw new Error('Invalid preview upload path');
  const expires = Date.now() + 15 * 60 * 1000;
  const signature = await crypto.subtle.sign(
    'HMAC',
    await signatureKey(secret, 'sign'),
    signedData(path, sizeBytes, mimeType, expires)
  );
  const url = new URL(uploadPath + path, origin);
  url.searchParams.set('expires', String(expires));
  url.searchParams.set('signature', Buffer.from(signature).toString('base64url'));
  return url.href;
}

export async function acceptPreviewUpload(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.slice(uploadPath.length);
  const size = Number(request.headers.get('content-length'));
  const mime = request.headers.get('content-type');
  const expires = Number(url.searchParams.get('expires'));
  const signature = url.searchParams.get('signature') ?? '';
  if (
    !inputPattern.test(path) ||
    !request.body ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 25 * 1024 * 1024 ||
    !['image/jpeg', 'image/png', 'image/webp', 'image/heic'].includes(mime) ||
    !Number.isSafeInteger(expires) ||
    expires <= Date.now() ||
    request.headers.get('if-none-match') !== '*' ||
    !/^[\w-]{43}$/.test(signature)
  )
    return new Response(null, { status: 403 });
  const valid = await crypto.subtle.verify(
    'HMAC',
    await signatureKey(env.PREVIEW_SESSION_KEY, 'verify'),
    Buffer.from(signature, 'base64url'),
    signedData(path, size, mime, expires)
  );
  if (!valid) return new Response(null, { status: 403 });
  const stored = await env.PREVIEW_R2.put('inputs/' + path, request.body, {
    onlyIf: new Headers({ 'if-none-match': '*' }),
    httpMetadata: { contentType: mime },
  });
  return new Response(null, { status: stored ? 204 : 412 });
}

export async function readPreviewInput(request, bucket, path, fallbackKey) {
  if (!inputPattern.test(path)) return new Response(null, { status: 404 });
  const key = fallbackKey ?? 'inputs/' + path;
  if (request.method === 'DELETE') {
    if (!fallbackKey) await bucket.delete(key);
    return new Response(null, { status: 204 });
  }
  const head = await bucket.head(key);
  if (!head) return new Response(null, { status: 404 });
  const headers = new Headers({ 'content-length': String(head.size) });
  head.writeHttpMetadata(headers);
  if (request.method === 'HEAD') return new Response(null, { headers });
  if (request.method !== 'GET' || request.headers.get('range') !== 'bytes=0-65535') {
    return new Response(null, { status: 416 });
  }
  const length = Math.min(head.size, 65536);
  const object = await bucket.get(key, { range: { offset: 0, length } });
  if (!object) return new Response(null, { status: 404 });
  headers.set('content-length', String(length));
  headers.set('content-range', 'bytes 0-' + (length - 1) + '/' + head.size);
  return new Response(object.body, { status: 206, headers });
}
