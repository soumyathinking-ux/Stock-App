// Stock App market-data proxy.
//
// Fetches quotes, price history and ticker search from Yahoo Finance and adds
// CORS headers so the browser app (e.g. on GitHub Pages) can call it.
//
// Deploy as a Cloudflare Worker: paste this whole file into a new Worker in
// the Cloudflare dashboard (see README). Optional variable:
//   ALLOWED_ORIGINS  comma-separated origins allowed to call it, e.g.
//                    "https://you.github.io,http://localhost:3000". Default "*".
//
// The local Node server (server.js) also uses this file for its /api routes.

const UA = 'Mozilla/5.0 (StockApp)';
const SYMBOL_RE = /^[A-Za-z0-9.^=\-]{1,20}$/;
const RANGE_INTERVAL = { '1d': '5m', '5d': '30m', '1mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk' };
const YAHOO = 'https://query1.finance.yahoo.com';

// Small in-memory cache (per Worker instance), so many visitors don't each hit Yahoo.
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await fn();
  if (cache.size > 1000) cache.clear();
  cache.set(key, { value, expires: Date.now() + ttlMs });
  return value;
}

async function getJSON(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Yahoo Finance returned ${res.status}`);
  return res.json();
}

async function yahooChart(symbol, range) {
  const url = `${YAHOO}/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?range=${range}&interval=${RANGE_INTERVAL[range]}&includePrePost=false`;
  const data = await getJSON(url);
  const r = data?.chart?.result?.[0];
  if (!r) throw new Error(data?.chart?.error?.description || `No data for ${symbol}`);
  return r;
}

function toQuote(symbol, r) {
  const m = r.meta || {};
  const price = m.regularMarketPrice ?? null;
  const prev = m.chartPreviousClose ?? m.previousClose ?? null;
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
    spark: (r.indicators?.quote?.[0]?.close || []).filter((v) => v != null),
  };
}

const getQuote = (symbol) =>
  cached(`q:${symbol}`, 30_000, async () => toQuote(symbol, await yahooChart(symbol, '1d')));

const getHistory = (symbol, range) =>
  cached(`h:${symbol}:${range}`, 5 * 60_000, async () => {
    const r = await yahooChart(symbol, range);
    const ts = r.timestamp || [];
    const closes = r.indicators?.quote?.[0]?.close || [];
    const points = [];
    ts.forEach((t, i) => { if (closes[i] != null) points.push([t * 1000, closes[i]]); });
    return { symbol, range, currency: r.meta?.currency || 'USD', points };
  });

const search = (q) =>
  cached(`s:${q.toLowerCase()}`, 60 * 60_000, async () => {
    const data = await getJSON(`${YAHOO}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`);
    return (data.quotes || []).filter((x) => x.symbol).map((x) => ({
      symbol: x.symbol,
      name: x.longname || x.shortname || x.symbol,
      exchange: x.exchDisp || x.exchange || '',
      type: x.typeDisp || x.quoteType || '',
    }));
  });

// ---- HTTP ------------------------------------------------------------------
function corsHeaders(request, env) {
  const allowed = String(env?.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.includes('*')) return { 'Access-Control-Allow-Origin': '*' };
  const origin = request.headers.get('Origin');
  // No Origin header: same-site page or a non-browser client — allowed, no CORS header needed.
  if (!origin) return {};
  return allowed.includes(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : null;
}

function json(status, body, headers, maxAge = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
      ...headers,
    },
  });
}

export async function handleApi(request, env = {}) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);
  if (!cors) return json(403, { error: 'Origin not allowed' }, {});

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '86400' },
    });
  }
  if (request.method !== 'GET') return json(405, { error: 'Method not allowed' }, cors);

  try {
    switch (url.pathname) {
      case '/api/quotes': {
        const symbols = [...new Set((url.searchParams.get('symbols') || '')
          .split(',').map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s)))].slice(0, 50);
        const quotes = await Promise.all(symbols.map((s) =>
          getQuote(s).catch((e) => ({ symbol: s, error: e.message }))));
        return json(200, { quotes }, cors, 15);
      }
      case '/api/history': {
        const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
        const range = url.searchParams.get('range') || '1mo';
        if (!SYMBOL_RE.test(symbol) || !RANGE_INTERVAL[range]) return json(400, { error: 'Bad symbol or range' }, cors);
        return json(200, await getHistory(symbol, range), cors, 300);
      }
      case '/api/search': {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
        return json(200, { results: q ? await search(q) : [] }, cors, 3600);
      }
      case '/':
      case '/api':
        return json(200, { ok: true, service: 'stock-app market data' }, cors);
      default:
        return json(404, { error: 'Not found' }, cors);
    }
  } catch (e) {
    return json(502, { error: e.message }, cors);
  }
}

export default {
  fetch: (request, env) => handleApi(request, env),
};
