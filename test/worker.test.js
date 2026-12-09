// Run with: npm test
// Tests the market-data Worker (worker/market-worker.mjs) and the local server
// with Yahoo Finance replaced by canned responses.
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const yahooCalls = [];
let crumbValid = 'crumb1';
let crumbsIssued = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  if (u.hostname === 'fc.yahoo.com') {
    return new Response('', { status: 404, headers: { 'Set-Cookie': 'A3=cookieval; Domain=.yahoo.com; Path=/; Secure' } });
  }
  if (u.hostname !== 'query1.finance.yahoo.com') return realFetch(url, opts);
  yahooCalls.push(u.pathname + u.search);
  if (u.pathname === '/v1/test/getcrumb') {
    crumbsIssued++;
    return new Response(opts.headers?.Cookie === 'A3=cookieval' ? crumbValid : 'no', { status: 200 });
  }
  if (u.pathname.startsWith('/v8/finance/chart/')) {
    const sym = decodeURIComponent(u.pathname.split('/').pop());
    if (sym === 'BAD') return json({ chart: { result: null, error: { description: 'No data found' } } }, 404);
    const now = Math.floor(Date.now() / 1000);
    return json({ chart: { result: [{
      meta: { symbol: sym, longName: `${sym} Corp`, currency: 'USD', regularMarketPrice: 110, chartPreviousClose: 100, instrumentType: 'EQUITY',
        regularMarketDayHigh: 111, regularMarketDayLow: 99, regularMarketVolume: 5000, regularMarketTime: 1700000000, gmtoffset: -18000,
        // The regular session has closed; we're in after-hours trading.
        currentTradingPeriod: { pre: { start: now - 50000, end: now - 30000 }, regular: { start: now - 30000, end: now - 100 }, post: { start: now - 100, end: now + 10000 } } },
      timestamp: [now - 29000, now - 20000, now - 10000, now - 50],
      indicators: { quote: [{ open: [99, 100, 101, 110], high: [101, 102, 112, 111], low: [98, 99, 100, 109], close: [100, null, 110, 111], volume: [10, 20, 30, 5] }] },
      events: {
        dividends: { 1700000000: { amount: 0.25, date: 1700000000 } },
        splits: { 1600000000: { date: 1600000000, numerator: 4, denominator: 1, splitRatio: '4:1' } },
      },
    }] } });
  }
  if (u.pathname === '/v1/finance/search') {
    if (u.searchParams.get('newsCount') !== '0') {
      return json({ news: [
        { uuid: 'n1', title: 'Big news', publisher: 'Wire', link: 'https://news.example/1', providerPublishTime: 1700000000, relatedTickers: ['AAPL', '<bad>'],
          thumbnail: { resolutions: [{ url: 'https://img.example/big.jpg', width: 800 }, { url: 'https://img.example/small.jpg', width: 140 }] } },
        { uuid: 'n2', title: 'Unsafe link', publisher: 'X', link: 'javascript:alert(1)', providerPublishTime: 1700000500 },
      ] });
    }
    return json({ quotes: [{ symbol: 'AAPL', longname: 'Apple Inc.', exchDisp: 'NASDAQ', typeDisp: 'Equity' }, { name: 'no symbol' }] });
  }
  if (u.pathname.startsWith('/v10/finance/quoteSummary/')) {
    if (u.searchParams.get('crumb') !== crumbValid) return json({ finance: { error: { description: 'Invalid Crumb' } } }, 401);
    const sym = decodeURIComponent(u.pathname.split('/').pop());
    return json({ quoteSummary: { result: [{
      price: { symbol: sym, longName: 'Apple Inc.', quoteType: 'EQUITY', currency: 'USD', exchangeName: 'NasdaqGS', marketState: 'POST' },
      summaryDetail: { open: { raw: 101, fmt: '101' }, trailingPE: { raw: 30.5 }, marketCap: { raw: 3e12 }, dividendYield: { raw: 0.005 }, exDividendDate: { raw: 1700000000 } },
      defaultKeyStatistics: { trailingEps: { raw: 6.1 } },
      financialData: { recommendationKey: 'buy', recommendationMean: { raw: 1.9 }, numberOfAnalystOpinions: { raw: 40 }, targetLowPrice: { raw: 150 }, targetMeanPrice: { raw: 250 }, targetHighPrice: { raw: 300 } },
      assetProfile: { sector: 'Technology', industry: 'Consumer Electronics', website: 'https://www.apple.com', longBusinessSummary: 'Makes phones.', companyOfficers: [{ name: 'Tim', title: 'CEO' }] },
      calendarEvents: { earnings: { earningsDate: [{ raw: 1800000000 }] } },
      recommendationTrend: { trend: [{ period: '0m', strongBuy: 10, buy: 20, hold: 5, sell: 1, strongSell: 0 }] },
      earnings: { earningsChart: { quarterly: [{ date: '3Q2025', actual: { raw: 1.5 }, estimate: { raw: 1.4 } }], currentQuarterEstimate: { raw: 1.6 }, currentQuarterEstimateDate: '4Q', currentQuarterEstimateYear: 2025 },
        financialsChart: { yearly: [{ date: 2024, revenue: { raw: 4e11 }, earnings: { raw: 1e11 } }], quarterly: [] } },
    }], error: null } });
  }
  if (u.pathname === '/v1/finance/screener/predefined/saved') {
    if (u.searchParams.get('crumb') !== crumbValid) return json({ finance: { error: { description: 'Unauthorized' } } }, 401);
    return json({ finance: { result: [{ quotes: [{ symbol: 'PLTR', shortName: 'Palantir', regularMarketPrice: 70, regularMarketChange: 7, regularMarketChangePercent: 11.1, regularMarketVolume: 9e7 }] }] } });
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
  assert.deepEqual(a.spark, [100, 110]); // regular session only
  assert.equal(a.marketState, 'POST');
  assert.equal(a.extended.session, 'post');
  assert.equal(a.extended.price, 111);
  assert.equal(a.extended.change, 1);
  assert.equal(a.type, 'EQUITY');
  assert.match(bad.error, /No data found/);
});

test('history: OHLCV bars, dividends and splits; validates input', async () => {
  const res = await call('/api/history?symbol=MSFT&range=1y');
  const body = await res.json();
  assert.equal(body.points.length, 3); // the bar with no close is dropped
  assert.deepEqual(body.points[0].slice(1), [99, 101, 98, 100, 10]);
  assert.deepEqual(body.dividends, [['2023-11-14', 0.25]]);
  assert.deepEqual(body.splits, [['2020-09-13', 4]]);
  assert.equal(body.interval, '1d');
  assert.match(yahooCalls.at(-1), /events=div%2Csplit/);
  assert.equal((await call('/api/history?symbol=MSFT&range=5y&interval=1d')).status, 200);
  assert.equal((await call('/api/history?symbol=MSFT&range=99y')).status, 400);
  assert.equal((await call('/api/history?symbol=MSFT&range=1y&interval=7m')).status, 400);
  assert.equal((await call('/api/history?symbol=%3Cx%3E')).status, 400);
});

test('summary: uses a Yahoo session crumb and flattens the modules', async () => {
  const body = await (await call('/api/summary?symbol=AAPL')).json();
  assert.equal(body.name, 'Apple Inc.');
  assert.equal(body.stats.peRatio, 30.5);
  assert.equal(body.stats.open, 101);
  assert.equal(body.stats.eps, 6.1);
  assert.equal(body.stats.exDividendDate, 1700000000000);
  assert.equal(body.analyst.rating, 'buy');
  assert.deepEqual(body.analyst.trend, { strongBuy: 10, buy: 20, hold: 5, sell: 1, strongSell: 0 });
  assert.deepEqual(body.earnings.quarterly, [{ period: '3Q2025', actual: 1.5, estimate: 1.4 }]);
  assert.equal(body.earnings.nextPeriod, '4Q2025');
  assert.deepEqual(body.financials.yearly, [{ period: '2024', revenue: 4e11, earnings: 1e11 }]);
  assert.equal(body.profile.sector, 'Technology');
  assert.equal(body.profile.website, 'https://www.apple.com');
  assert.deepEqual(body.earningsDates, [1800000000000]);
});

test('summary: gets a fresh crumb when Yahoo rejects the old one', async () => {
  const before = crumbsIssued;
  crumbValid = 'crumb2';
  const res = await call('/api/summary?symbol=MSFT');
  assert.equal(res.status, 200);
  assert.equal(crumbsIssued, before + 1);
});

test('profiles: sector and type per symbol', async () => {
  const { profiles } = await (await call('/api/profiles?symbols=AAPL,MSFT')).json();
  assert.deepEqual(profiles[0], { symbol: 'AAPL', type: 'EQUITY', sector: 'Technology', industry: 'Consumer Electronics' });
});

test('events: dividend and split history per symbol', async () => {
  const { events } = await (await call('/api/events?symbols=NVDA,BAD')).json();
  assert.deepEqual(events[0], { symbol: 'NVDA', dividends: [['2023-11-14', 0.25]], splits: [['2020-09-13', 4]] });
  assert.ok(events[1].error);
});

test('news: merges, drops unsafe links and picks a small thumbnail', async () => {
  const { news } = await (await call('/api/news?symbols=AAPL')).json();
  assert.equal(news.length, 1);
  assert.equal(news[0].title, 'Big news');
  assert.equal(news[0].thumbnail, 'https://img.example/small.jpg');
  assert.deepEqual(news[0].tickers, ['AAPL']);
  assert.equal(news[0].time, 1700000000000);
  const general = await (await call('/api/news')).json();
  assert.equal(general.news.length, 1); // same story under SPY/QQQ/DIA, de-duplicated
});

test('movers: screener results; bad type rejected', async () => {
  const { quotes } = await (await call('/api/movers?type=gainers')).json();
  assert.deepEqual(quotes[0], { symbol: 'PLTR', name: 'Palantir', price: 70, change: 7, changePercent: 11.1, volume: 9e7, marketCap: null, currency: 'USD' });
  assert.equal((await call('/api/movers?type=meme')).status, 400);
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
  assert.match(html, /<title>Stocks<\/title>/);
  assert.match(html, /js\/main\.js/);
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
