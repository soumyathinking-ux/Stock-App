// Local development server for Stock App. Zero dependencies.
//
//   node server.js            -> http://localhost:3000 with live Yahoo Finance data
//   MOCK=1 node server.js     -> fake prices (works offline)
//   GOOGLE_CLIENT_ID=... node server.js  -> enables "Sign in with Google" locally
//
// It serves the static site in public/ and answers /api/* using the same code
// as the Cloudflare Worker (worker/market-worker.mjs). On GitHub Pages this
// server isn't used: the site calls the Worker directly.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const MOCK = process.env.MOCK === '1';
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
const SYMBOL_RE = /^[A-Za-z0-9.^=\-]{1,20}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

const workerModule = import('./worker/market-worker.mjs');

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
const mockBase = (symbol) => 20 + seeded(symbol)() * 480;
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
function mockApi(url) {
  if (url.pathname === '/api/quotes') {
    const symbols = (url.searchParams.get('symbols') || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s));
    return { status: 200, body: { quotes: symbols.map(mockQuote) } };
  }
  if (url.pathname === '/api/history') {
    return { status: 200, body: mockHistory((url.searchParams.get('symbol') || 'X').toUpperCase(), url.searchParams.get('range') || '1mo') };
  }
  if (url.pathname === '/api/search') {
    const s = (url.searchParams.get('q') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5) || 'DEMO';
    return { status: 200, body: { results: [{ symbol: s, name: `${s} Inc. (demo)`, exchange: 'DEMO', type: 'Equity' }] } };
  }
  return { status: 404, body: { error: 'Not found' } };
}

// ---- HTTP -----------------------------------------------------------------
async function handleApi(req, url, res) {
  if (MOCK) {
    const { status, body } = mockApi(url);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(body));
  }
  const { handleApi: workerHandle } = await workerModule;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const response = await workerHandle(new Request(new URL(req.url, 'http://localhost'), { method: req.method, headers }), {});
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

function serveConfig(res) {
  // Locally the API is this same server, so apiBase is empty.
  res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
  res.end(`window.STOCK_APP_CONFIG = ${JSON.stringify({ apiBase: '', googleClientId: GOOGLE_CLIENT_ID })};\n`);
}

function serveStatic(url, res) {
  let rel;
  try { rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, ''); } catch {
    res.writeHead(400); return res.end();
  }
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

function createApp() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      return handleApi(req, url, res).catch((e) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      });
    }
    if (url.pathname === '/config.js') return serveConfig(res);
    serveStatic(url, res);
  });
}

module.exports = { createApp };

if (require.main === module) {
  createApp().listen(PORT, () => {
    console.log(`Stock App running at http://localhost:${PORT}${MOCK ? '  (MOCK data)' : ''}`);
    console.log(GOOGLE_CLIENT_ID ? 'Google sign-in enabled.' : 'Google sign-in disabled (set GOOGLE_CLIENT_ID to enable).');
  });
}
