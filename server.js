// Zero-dependency server: serves the web app and proxies market data from
// Yahoo Finance (browsers can't call it directly because of CORS).
// Usage: node server.js   (then open http://localhost:3000)
// Set MOCK=1 to serve fake data (handy offline).

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const MOCK = process.env.MOCK === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const UA = 'Mozilla/5.0 (StockApp)';
const SYMBOL_RE = /^[A-Za-z0-9.^=\-]{1,20}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

// ---- tiny TTL cache -------------------------------------------------------
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await fn();
  cache.set(key, { value, expires: Date.now() + ttlMs });
  return value;
}

async function getJSON(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Upstream ${res.status} for ${url}`);
  return res.json();
}

// ---- Yahoo Finance --------------------------------------------------------
const RANGE_INTERVAL = {
  '1d': '5m', '5d': '30m', '1mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk',
};

async function yahooChart(symbol, range) {
  const interval = RANGE_INTERVAL[range] || '1d';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?range=${range}&interval=${interval}&includePrePost=false`;
  const data = await getJSON(url);
  const r = data?.chart?.result?.[0];
  if (!r) throw new Error(data?.chart?.error?.description || `No data for ${symbol}`);
  return r;
}

function toQuote(symbol, r) {
  const m = r.meta || {};
  const price = m.regularMarketPrice;
  const prev = m.chartPreviousClose ?? m.previousClose;
  const closes = (r.indicators?.quote?.[0]?.close || []).filter((v) => v != null);
  return {
    symbol: m.symbol || symbol,
    name: m.longName || m.shortName || symbol,
    currency: m.currency || 'USD',
    exchange: m.fullExchangeName || m.exchangeName || '',
    price,
    previousClose: prev,
    change: price != null && prev != null ? price - prev : null,
    changePercent: price != null && prev ? ((price - prev) / prev) * 100 : null,
    dayHigh: m.regularMarketDayHigh ?? null,
    dayLow: m.regularMarketDayLow ?? null,
    volume: m.regularMarketVolume ?? null,
    fiftyTwoWeekHigh: m.fiftyTwoWeekHigh ?? null,
    fiftyTwoWeekLow: m.fiftyTwoWeekLow ?? null,
    marketTime: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now(),
    spark: closes,
  };
}

async function getQuote(symbol) {
  if (MOCK) return mockQuote(symbol);
  return cached(`q:${symbol}`, 30_000, async () => toQuote(symbol, await yahooChart(symbol, '1d')));
}

async function getHistory(symbol, range) {
  if (MOCK) return mockHistory(symbol, range);
  return cached(`h:${symbol}:${range}`, 5 * 60_000, async () => {
    const r = await yahooChart(symbol, range);
    const ts = r.timestamp || [];
    const closes = r.indicators?.quote?.[0]?.close || [];
    const points = [];
    ts.forEach((t, i) => { if (closes[i] != null) points.push([t * 1000, closes[i]]); });
    return { symbol, range, currency: r.meta?.currency || 'USD', points };
  });
}

async function search(q) {
  if (MOCK) return mockSearch(q);
  return cached(`s:${q.toLowerCase()}`, 60 * 60_000, async () => {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}` +
      `&quotesCount=8&newsCount=0`;
    const data = await getJSON(url);
    return (data.quotes || [])
      .filter((x) => x.symbol)
      .map((x) => ({
        symbol: x.symbol,
        name: x.longname || x.shortname || x.symbol,
        exchange: x.exchDisp || x.exchange || '',
        type: x.typeDisp || x.quoteType || '',
      }));
  });
}

// ---- mock data (MOCK=1) ---------------------------------------------------
function seeded(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 4294967296);
}
function mockSeries(symbol, n, base) {
  const rnd = seeded(symbol + n);
  const out = [];
  let p = base;
  for (let i = 0; i < n; i++) { p *= 1 + (rnd() - 0.49) * 0.02; out.push(+p.toFixed(2)); }
  return out;
}
function mockBase(symbol) { return 20 + seeded(symbol)() * 480; }
function mockQuote(symbol) {
  const base = mockBase(symbol);
  const spark = mockSeries(symbol, 78, base);
  const price = spark[spark.length - 1];
  return {
    symbol, name: `${symbol} (demo data)`, currency: 'USD', exchange: 'DEMO',
    price, previousClose: base, change: price - base, changePercent: ((price - base) / base) * 100,
    dayHigh: Math.max(...spark), dayLow: Math.min(...spark), volume: 1234567,
    fiftyTwoWeekHigh: base * 1.3, fiftyTwoWeekLow: base * 0.7, marketTime: Date.now(), spark,
  };
}
function mockHistory(symbol, range) {
  const n = { '1d': 78, '5d': 65, '1mo': 22, '6mo': 126, '1y': 252, '5y': 260 }[range] || 60;
  const step = { '1d': 3e5, '5d': 18e5, '5y': 6048e5 }[range] || 864e5;
  const vals = mockSeries(symbol + range, n, mockBase(symbol));
  const now = Date.now();
  return { symbol, range, currency: 'USD', points: vals.map((v, i) => [now - (n - 1 - i) * step, v]) };
}
function mockSearch(q) {
  const s = q.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5) || 'DEMO';
  return [{ symbol: s, name: `${s} Inc. (demo)`, exchange: 'DEMO', type: 'Equity' }];
}

// ---- HTTP -----------------------------------------------------------------
function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function handleApi(url, res) {
  try {
    if (url.pathname === '/api/quotes') {
      const symbols = (url.searchParams.get('symbols') || '')
        .split(',').map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s)).slice(0, 50);
      const results = await Promise.all(symbols.map(async (s) => {
        try { return await getQuote(s); } catch (e) { return { symbol: s, error: e.message }; }
      }));
      return sendJSON(res, 200, { quotes: results });
    }
    if (url.pathname === '/api/history') {
      const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
      const range = url.searchParams.get('range') || '1mo';
      if (!SYMBOL_RE.test(symbol) || !RANGE_INTERVAL[range]) return sendJSON(res, 400, { error: 'Bad symbol or range' });
      return sendJSON(res, 200, await getHistory(symbol, range));
    }
    if (url.pathname === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
      if (!q) return sendJSON(res, 200, { results: [] });
      return sendJSON(res, 200, { results: await search(q) });
    }
    sendJSON(res, 404, { error: 'Not found' });
  } catch (e) {
    sendJSON(res, 502, { error: e.message });
  }
}

function serveStatic(url, res) {
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) return handleApi(url, res);
  serveStatic(url, res);
}).listen(PORT, () => {
  console.log(`Stock App running at http://localhost:${PORT}${MOCK ? '  (MOCK data)' : ''}`);
});
