// Run with: npm test
// Exercises Google sign-in and portfolio saving end to end against a real
// server instance. Google's signing keys are replaced with a locally generated
// key pair so we can mint test ID tokens.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const auth = require('../lib/auth');
const { createApp } = require('../server');

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const KID = 'test-kid';

// Stand in for https://www.googleapis.com/oauth2/v3/certs
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url) === auth.GOOGLE_CERTS_URL) {
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
    return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'cache-control': 'max-age=3600' } });
  }
  return realFetch(url, opts);
};

function makeToken(overrides = {}, { key = privateKey, kid = KID } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid, typ: 'JWT' };
  const payload = {
    iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '1234567890',
    email: 'pat@example.com', email_verified: true, name: 'Pat Example', picture: 'https://example.com/p.png',
    iat: now, exp: now + 3600, ...overrides,
  };
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${enc(header)}.${enc(payload)}`;
  return `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`;
}

let server, base, dataDir;
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockapp-test-'));
  server = createApp({ clientId: CLIENT_ID, dataDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function call(method, p, { body, cookie, headers = {} } = {}) {
  const res = await realFetch(base + p, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null), setCookie: res.headers.get('set-cookie') };
}

async function signIn(overrides) {
  const r = await call('POST', '/api/auth/google', { body: { credential: makeToken(overrides) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.setCookie.split(';')[0];
}

const portfolio = {
  transactions: [{ id: 1, symbol: 'aapl', type: 'buy', shares: 10, price: 150, fees: 1, date: '2026-01-05' }],
  watchlist: ['msft', 'NVDA'],
};

test('config exposes the client id', async () => {
  const r = await call('GET', '/api/config');
  assert.equal(r.body.googleClientId, CLIENT_ID);
});

test('valid Google token signs in and sets an HttpOnly session cookie', async () => {
  const r = await call('POST', '/api/auth/google', { body: { credential: makeToken() } });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.email, 'pat@example.com');
  assert.match(r.setCookie, /HttpOnly/);
  assert.match(r.setCookie, /SameSite=Lax/);
  const me = await call('GET', '/api/me', { cookie: r.setCookie.split(';')[0] });
  assert.equal(me.body.user.id, '1234567890');
});

for (const [name, overrides, opts] of [
  ['wrong audience', { aud: 'someone-else' }],
  ['wrong issuer', { iss: 'https://evil.example' }],
  ['expired token', { exp: Math.floor(Date.now() / 1000) - 3600 }],
  ['unverified email', { email_verified: false }],
  ['bad signature', {}, { key: otherKey }],
  ['unknown key id', {}, { kid: 'nope' }],
]) {
  test(`rejects token: ${name}`, async () => {
    const r = await call('POST', '/api/auth/google', { body: { credential: makeToken(overrides, opts) } });
    assert.equal(r.status, 401);
    assert.equal(r.setCookie, null);
  });
}

test('rejects garbage credential', async () => {
  const r = await call('POST', '/api/auth/google', { body: { credential: 'not.a.jwt' } });
  assert.equal(r.status, 401);
});

test('saves and loads a portfolio per user', async () => {
  const cookie = await signIn();
  assert.equal((await call('GET', '/api/portfolio', { cookie })).body.portfolio, null);

  const put = await call('PUT', '/api/portfolio', { cookie, body: portfolio });
  assert.equal(put.status, 200);

  const got = (await call('GET', '/api/portfolio', { cookie })).body.portfolio;
  assert.equal(got.transactions[0].symbol, 'AAPL');
  assert.deepEqual(got.watchlist, ['MSFT', 'NVDA']);

  // A different Google account sees its own (empty) portfolio.
  const other = await signIn({ sub: '999', email: 'sam@example.com' });
  assert.equal((await call('GET', '/api/portfolio', { cookie: other })).body.portfolio, null);
});

test('portfolio endpoints require a session', async () => {
  assert.equal((await call('GET', '/api/portfolio')).status, 401);
  assert.equal((await call('PUT', '/api/portfolio', { body: portfolio })).status, 401);
});

test('tampered session cookie is rejected', async () => {
  const cookie = await signIn();
  const [name, value] = cookie.split('=');
  const [body, sig] = decodeURIComponent(value).split('.');
  const forged = Buffer.from(JSON.stringify({ id: '999', email: 'x', exp: Date.now() + 1e9 })).toString('base64url');
  assert.equal((await call('GET', '/api/me', { cookie: `${name}=${forged}.${sig}` })).body.user, null);
  assert.equal((await call('GET', '/api/me', { cookie: `${name}=${body}.AAAA` })).body.user, null);
});

test('cross-site writes are blocked', async () => {
  const cookie = await signIn();
  const r = await call('PUT', '/api/portfolio', { cookie, body: portfolio, headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('invalid portfolio data is rejected', async () => {
  const cookie = await signIn();
  const bad = [
    { transactions: 'x', watchlist: [] },
    { transactions: [{ ...portfolio.transactions[0], shares: -1 }], watchlist: [] },
    { transactions: [{ ...portfolio.transactions[0], symbol: '../etc' }], watchlist: [] },
    { transactions: [], watchlist: ['<script>'] },
  ];
  for (const body of bad) {
    assert.equal((await call('PUT', '/api/portfolio', { cookie, body })).status, 400, JSON.stringify(body));
  }
});

test('logout clears the cookie', async () => {
  const r = await call('POST', '/api/auth/logout');
  assert.match(r.setCookie, /Max-Age=0/);
});

test('sign-in is disabled without a client id', async () => {
  const s = createApp({ clientId: '' });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}`;
  const cfg = await (await realFetch(`${url}/api/config`)).json();
  assert.equal(cfg.googleClientId, null);
  const res = await realFetch(`${url}/api/auth/google`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: makeToken() }),
  });
  assert.equal(res.status, 404);
  s.close();
});
