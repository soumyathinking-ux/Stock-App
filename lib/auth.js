// Google ID-token verification and signed session cookies, using only node:crypto.
'use strict';

const crypto = require('crypto');

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const CLOCK_SKEW_S = 60;

// ---- Google signing keys (JWKS), cached per Google's Cache-Control ----------
let jwks = { keys: new Map(), expires: 0, fetchedAt: 0 };

async function fetchKeys() {
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) throw new Error(`Could not fetch Google signing keys (${res.status})`);
  const body = await res.json();
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1]) || 3600;
  const keys = new Map();
  for (const k of body.keys || []) {
    if (k.kty === 'RSA' && k.kid) keys.set(k.kid, crypto.createPublicKey({ key: k, format: 'jwk' }));
  }
  jwks = { keys, expires: Date.now() + maxAge * 1000, fetchedAt: Date.now() };
}

async function getKey(kid) {
  const stale = jwks.expires < Date.now();
  // Refetch when the cache is stale, or when an unknown kid shows up (Google
  // rotated keys) — but at most once a minute so bad tokens can't hammer Google.
  if (stale || (!jwks.keys.has(kid) && Date.now() - jwks.fetchedAt > 60_000)) await fetchKeys();
  const key = jwks.keys.get(kid);
  if (!key) throw new Error('Token signed with an unknown key');
  return key;
}

function decodePart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/** Verifies a Google Sign-In ID token and returns the user's profile. Throws if invalid. */
async function verifyGoogleIdToken(token, clientId) {
  if (typeof token !== 'string' || token.length > 4096) throw new Error('Malformed token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  let header, payload;
  try { header = decodePart(parts[0]); payload = decodePart(parts[1]); } catch { throw new Error('Malformed token'); }
  if (header.alg !== 'RS256') throw new Error('Unexpected token algorithm');

  const key = await getKey(header.kid);
  const valid = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  if (!valid) throw new Error('Bad token signature');

  const now = Math.floor(Date.now() / 1000);
  if (!GOOGLE_ISSUERS.has(payload.iss)) throw new Error('Wrong token issuer');
  if (payload.aud !== clientId) throw new Error('Token is for a different app');
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_S < now) throw new Error('Token expired');
  if (typeof payload.iat === 'number' && payload.iat - CLOCK_SKEW_S > now) throw new Error('Token issued in the future');
  if (typeof payload.sub !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(payload.sub)) throw new Error('Bad subject');
  if (payload.email && payload.email_verified === false) throw new Error('Email not verified');

  return {
    id: payload.sub,
    email: payload.email || '',
    name: payload.name || payload.email || 'Google user',
    picture: payload.picture || '',
  };
}

// ---- session cookie: base64url(JSON).HMAC ----------------------------------
const SESSION_COOKIE = 'sid';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

function hmac(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

function createSession(user, secret) {
  const body = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  return `${body}.${hmac(secret, body)}`;
}

function readSession(value, secret) {
  if (!value) return null;
  const [body, sig] = value.split('.');
  if (!body || !sig) return null;
  const expected = Buffer.from(hmac(secret, body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!s.exp || s.exp < Date.now()) return null;
    const { exp, ...user } = s;
    return user;
  } catch {
    return null;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(value, { secure, clear = false } = {}) {
  const attrs = [
    `${SESSION_COOKIE}=${clear ? '' : encodeURIComponent(value)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${clear ? 0 : Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

module.exports = {
  verifyGoogleIdToken, createSession, readSession, parseCookies, sessionCookie,
  SESSION_COOKIE, GOOGLE_CERTS_URL,
  _resetKeyCache: () => { jwks = { keys: new Map(), expires: 0, fetchedAt: 0 }; },
};
