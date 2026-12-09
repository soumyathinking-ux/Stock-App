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

// ---- mock data (MOCK=1): see mock/market-mock.js ---------------------------
const { mockApi } = require('./mock/market-mock.js');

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
