// Run with: npm test
// Tests the market-data Worker (worker/market-worker.mjs) and the local server
// with Yahoo Finance replaced by canned responses.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const yahooCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = new URL(String(url));
  if (u.hostname !== 'query1.finance.yahoo.com') return realFetch(url, opts);
  yahooCalls.push(u.pathname + u.search);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  if (u.pathname.startsWith('/v8/finance/chart/')) {
    const sym = decodeURIComponent(u.pathname.split('/').pop());
    if (sym === 'BAD') return json({ chart: { result: null, error: { description: 'No data found' } } }, 404);
    return json({ chart: { result: [{
      meta: { symbol: sym, longName: `${sym} Corp`, currency: 'USD', regularMarketPrice: 110, chartPreviousClose: 100,
        regularMarketDayHigh: 111, regularMarketDayLow: 99, regularMarketVolume: 5000, regularMarketTime: 1700000000 },
      timestamp: [1, 2, 3],
      indicators: { quote: [{ close: [100, null, 110] }] },
    }] } });
  }
  if (u.pathname === '/v1/finance/search') {
    return json({ quotes: [{ symbol: 'AAPL', longname: 'Apple Inc.', exchDisp: 'NASDAQ', typeDisp: 'Equity' }, { name: 'no symbol' }] });
  }
  return json({}, 404);
};

let worker;
before(async () => { worker = await import('../worker/market-worker.mjs'); });

const call = (path, { origin, method = 'GET', env } = {}) =>
  worker.default.fetch(new Request(`https://w.example${path}`, { method, headers: origin ? { Origin: origin } : {} }), env || {});

test('quotes: parses price and change, reports per-symbol errors', async () => {
  const res = await call('/api/quotes?symbols=aapl,BAD,../x,AAPL');
  assert.equal(res.status, 200);
  const { quotes } = await res.json();
  assert.equal(quotes.length, 2); // de-duplicated, invalid symbol dropped
  const [a, bad] = quotes;
  assert.equal(a.symbol, 'AAPL');
  assert.equal(a.price, 110);
  assert.equal(a.change, 10);
  assert.equal(a.changePercent, 10);
  assert.deepEqual(a.spark, [100, 110]);
  assert.match(bad.error, /404/);
});

test('history: returns points and validates input', async () => {
  const res = await call('/api/history?symbol=MSFT&range=1y');
  const body = await res.json();
  assert.deepEqual(body.points, [[1000, 100], [3000, 110]]);
  assert.equal((await call('/api/history?symbol=MSFT&range=99y')).status, 400);
  assert.equal((await call('/api/history?symbol=%3Cx%3E')).status, 400);
});

test('search: maps results', async () => {
  const { results } = await (await call('/api/search?q=apple')).json();
  assert.deepEqual(results, [{ symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', type: 'Equity' }]);
});

test('responses are cached', async () => {
  const count = yahooCalls.length;
  await call('/api/search?q=apple');
  assert.equal(yahooCalls.length, count);
});

test('CORS: open by default', async () => {
  const res = await call('/api/quotes?symbols=AAPL', { origin: 'https://anyone.example' });
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});

test('CORS: ALLOWED_ORIGINS restricts browser callers', async () => {
  const env = { ALLOWED_ORIGINS: 'https://me.github.io, http://localhost:3000' };
  const ok = await call('/api/quotes?symbols=AAPL', { origin: 'https://me.github.io', env });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://me.github.io');
  const blocked = await call('/api/quotes?symbols=AAPL', { origin: 'https://evil.example', env });
  assert.equal(blocked.status, 403);
});

test('CORS preflight and method checks', async () => {
  const pre = await call('/api/quotes', { method: 'OPTIONS', origin: 'https://x.example' });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-methods'), /GET/);
  assert.equal((await call('/api/quotes', { method: 'POST' })).status, 405);
  assert.equal((await call('/api/nope')).status, 404);
});

// ---- local server ----------------------------------------------------------
let server, base;
before(async () => {
  const { createApp } = require('../server');
  server = createApp();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('server: serves the app, config and the worker API', async () => {
  const html = await (await realFetch(`${base}/`)).text();
  assert.match(html, /<title>Stock App<\/title>/);
  const cfg = await (await realFetch(`${base}/config.js`)).text();
  assert.match(cfg, /"apiBase":""/);
  const q = await (await realFetch(`${base}/api/quotes?symbols=AAPL`)).json();
  assert.equal(q.quotes[0].price, 110);
  assert.equal((await realFetch(`${base}/..%2fserver.js`)).status, 403);
});

test('CORS: restricted mode still allows requests without an Origin (same-site / server)', async () => {
  const res = await call('/api/quotes?symbols=AAPL', { env: { ALLOWED_ORIGINS: 'https://me.example' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

// ---- Netlify function -------------------------------------------------------
test('netlify function: serves the API and only allows its own site cross-origin', async () => {
  globalThis.Netlify = { env: { get: () => undefined } };
  const fn = await import('../netlify/functions/market.mjs');
  assert.equal(fn.config.path, '/api/*');
  const ctx = { site: { url: 'https://stocks.netlify.app' } };
  const req = (origin) => new Request('https://stocks.netlify.app/api/quotes?symbols=AAPL', { headers: origin ? { Origin: origin } : {} });
  const same = await fn.default(req(), ctx);
  assert.equal((await same.json()).quotes[0].price, 110);
  assert.equal((await fn.default(req('https://stocks.netlify.app'), ctx)).status, 200);
  assert.equal((await fn.default(req('https://other.example'), ctx)).status, 403);
});

test('write-config: builds public/config.js from env vars', async () => {
  const { execFileSync } = require('child_process');
  const fs = require('fs');
  const path = require('path');
  const file = path.join(__dirname, '../public/config.js');
  const original = fs.readFileSync(file, 'utf8');
  try {
    execFileSync(process.execPath, [path.join(__dirname, '../scripts/write-config.mjs')], {
      env: { ...process.env, GOOGLE_CLIENT_ID: 'abc.apps.googleusercontent.com', STOCK_API_BASE: '' },
    });
    const sandbox = { window: {} };
    require('vm').runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
    assert.deepEqual(JSON.parse(JSON.stringify(sandbox.window.STOCK_APP_CONFIG)), { apiBase: '', googleClientId: 'abc.apps.googleusercontent.com' });
  } finally {
    fs.writeFileSync(file, original);
  }
});
