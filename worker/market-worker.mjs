// Stock App market-data proxy.
//
// Fetches quotes, price history, fundamentals, news, market movers and ticker
// search from Yahoo Finance and adds CORS headers so the browser app (e.g. on
// GitHub Pages) can call it.
//
// Deploy as a Cloudflare Worker: paste this whole file into a new Worker in
// the Cloudflare dashboard (see README). Optional variable:
//   ALLOWED_ORIGINS  comma-separated origins allowed to call it, e.g.
//                    "https://you.github.io,http://localhost:3000". Default "*".
//
// Netlify (netlify/functions/market.mjs) and the local Node server (server.js)
// also use this file for their /api routes.
//
// Endpoints (all GET):
//   /api/quotes?symbols=A,B         price, day change, sparkline, market state, extended hours
//   /api/history?symbol=A&range=1y  OHLCV bars plus dividends and splits
//   /api/summary?symbol=A           key stats, analyst ratings, earnings, profile, ETF holdings
//   /api/events?symbols=A,B         full dividend and split history (for portfolio math)
//   /api/profiles?symbols=A,B       sector / industry / type (for allocation)
//   /api/news?symbols=A,B           recent headlines (no symbols: general market news)
//   /api/movers?type=gainers        top gainers | losers | active
//   /api/search?q=apple             ticker search

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const SYMBOL_RE = /^[A-Za-z0-9.^=\-]{1,20}$/;
const YAHOO = 'https://query1.finance.yahoo.com';

// Chart range -> default bar interval.
export const RANGES = {
  '1d': '5m', '5d': '15m', '1mo': '1d', '3mo': '1d', '6mo': '1d', 'ytd': '1d',
  '1y': '1d', '2y': '1wk', '5y': '1wk', '10y': '1mo', 'max': '1mo',
};
const INTERVALS = new Set(['5m', '15m', '30m', '60m', '1d', '1wk', '1mo']);
const MOVERS = { gainers: 'day_gainers', losers: 'day_losers', active: 'most_actives' };
const GENERAL_NEWS = ['SPY', 'QQQ', 'DIA'];

// Small in-memory cache (per Worker instance), so many visitors don't each hit Yahoo.
// Concurrent requests for the same key share one upstream call.
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (hit?.pending) return hit.pending;
  const pending = fn();
  cache.set(key, { pending, expires: 0 });
  try {
    const value = await pending;
    if (cache.size > 2000) cache.clear();
    cache.set(key, { value, expires: Date.now() + ttlMs });
    return value;
  } catch (e) {
    cache.delete(key);
    throw e;
  }
}

const raw = (v) => (v == null ? null : typeof v === 'object' ? (v.raw ?? null) : v);
const secToMs = (v) => (raw(v) ? raw(v) * 1000 : null);
const dateStr = (sec, gmtoffset = 0) => new Date((sec + gmtoffset) * 1000).toISOString().slice(0, 10);

async function getJSON(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg = body?.chart?.error?.description || body?.quoteSummary?.error?.description || body?.finance?.error?.description;
    throw Object.assign(new Error(msg || `Yahoo Finance returned ${res.status}`), { status: res.status });
  }
  return res.json();
}

// ---- Yahoo session (cookie + crumb) ----------------------------------------
// Fundamentals and screeners need a "crumb" tied to a cookie. Get one once and
// reuse it; if Yahoo rejects it, fetch a new one and retry once.
let session = null;
let sessionPending = null;
function getSession(force = false) {
  if (!force && session && session.expires > Date.now()) return Promise.resolve(session);
  if (sessionPending) return sessionPending;
  sessionPending = (async () => {
    const r1 = await fetch('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual' });
    const setCookies = typeof r1.headers.getSetCookie === 'function'
      ? r1.headers.getSetCookie()
      : [r1.headers.get('set-cookie')].filter(Boolean);
    const cookie = setCookies.map((c) => c.split(';')[0].trim()).filter((c) => c.includes('=')).join('; ');
    if (!cookie) throw new Error('Could not start a Yahoo Finance session');
    const r2 = await fetch(`${YAHOO}/v1/test/getcrumb`, { headers: { 'User-Agent': UA, Cookie: cookie } });
    const crumb = (await r2.text()).trim();
    if (!r2.ok || !crumb || crumb.length > 64 || /[<\s{]/.test(crumb)) throw new Error('Could not get a Yahoo Finance crumb');
    session = { cookie, crumb, expires: Date.now() + 6 * 3600_000 };
    return session;
  })().finally(() => { sessionPending = null; });
  return sessionPending;
}

async function getJSONAuth(path) {
  for (const force of [false, true]) {
    const s = await getSession(force);
    try {
      return await getJSON(`${YAHOO}${path}${path.includes('?') ? '&' : '?'}crumb=${encodeURIComponent(s.crumb)}`, { Cookie: s.cookie });
    } catch (e) {
      if (!force && (e.status === 401 || e.status === 403)) { session = null; continue; }
      throw e;
    }
  }
  throw new Error('Yahoo Finance rejected the request');
}

// ---- charts / quotes -------------------------------------------------------
async function yahooChart(symbol, range, interval = RANGES[range], { prePost = false, events = false } = {}) {
  const url = `${YAHOO}/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?range=${range}&interval=${interval}&includePrePost=${prePost}${events ? '&events=div%2Csplit' : ''}`;
  const data = await getJSON(url);
  const r = data?.chart?.result?.[0];
  if (!r) throw new Error(data?.chart?.error?.description || `No data for ${symbol}`);
  return r;
}

function marketState(period, nowSec) {
  if (!period?.regular) return null;
  const { pre, regular, post } = period;
  if (nowSec >= regular.start && nowSec < regular.end) return 'REGULAR';
  if (pre && nowSec >= pre.start && nowSec < pre.end) return 'PRE';
  if (post && nowSec >= post.start && nowSec < post.end) return 'POST';
  return 'CLOSED';
}

export function toQuote(symbol, r, nowSec = Date.now() / 1000) {
  const m = r.meta || {};
  const price = m.regularMarketPrice ?? null;
  const prev = m.chartPreviousClose ?? m.previousClose ?? null;
  const ts = r.timestamp || [];
  const closes = r.indicators?.quote?.[0]?.close || [];
  const reg = m.currentTradingPeriod?.regular;
  const state = marketState(m.currentTradingPeriod, nowSec);

  // Bars outside the regular session are pre-/post-market trading.
  const spark = [];
  let ext = null;
  ts.forEach((t, i) => {
    const c = closes[i];
    if (c == null) return;
    if (reg && (t < reg.start || t >= reg.end)) ext = { t, c, session: t < reg.start ? 'pre' : 'post' };
    else spark.push(c);
  });
  let extended = null;
  if (ext && price != null && (state === 'PRE' ? ext.session === 'pre' : ext.session === 'post')) {
    extended = {
      session: ext.session,
      price: ext.c,
      change: ext.c - price,
      changePercent: price ? ((ext.c - price) / price) * 100 : null,
      time: ext.t * 1000,
    };
  }

  return {
    symbol: m.symbol || symbol,
    name: m.longName || m.shortName || symbol,
    shortName: m.shortName || m.longName || symbol,
    type: m.instrumentType || '',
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
    marketState: state,
    extended,
    spark,
  };
}

const getQuote = (symbol) =>
  cached(`q:${symbol}`, 30_000, async () => toQuote(symbol, await yahooChart(symbol, '1d', '5m', { prePost: true })));

export function toHistory(symbol, range, interval, r) {
  const m = r.meta || {};
  const ts = r.timestamp || [];
  const q = r.indicators?.quote?.[0] || {};
  const points = [];
  ts.forEach((t, i) => {
    const c = q.close?.[i];
    if (c == null) return;
    const o = q.open?.[i] ?? c, h = q.high?.[i] ?? c, l = q.low?.[i] ?? c;
    points.push([t * 1000, o, h, l, c, q.volume?.[i] ?? 0]);
  });
  const reg = m.currentTradingPeriod?.regular;
  return {
    symbol: m.symbol || symbol,
    range,
    interval,
    currency: m.currency || 'USD',
    gmtoffset: m.gmtoffset || 0,
    previousClose: m.chartPreviousClose ?? m.previousClose ?? null,
    regular: range === '1d' && reg ? { start: reg.start * 1000, end: reg.end * 1000 } : null,
    points,
    ...toEvents(r),
  };
}

// Dividends as [date, amountPerShare], splits as [date, ratio], dates in the
// exchange's local time (YYYY-MM-DD).
function toEvents(r) {
  const off = r.meta?.gmtoffset || 0;
  const dividends = Object.values(r.events?.dividends || {})
    .filter((d) => d && d.date && d.amount != null)
    .map((d) => [dateStr(d.date, off), d.amount])
    .sort((a, b) => a[0].localeCompare(b[0]));
  const splits = Object.values(r.events?.splits || {})
    .filter((s) => s && s.date && s.numerator && s.denominator)
    .map((s) => [dateStr(s.date, off), s.numerator / s.denominator])
    .sort((a, b) => a[0].localeCompare(b[0]));
  return { dividends, splits };
}

const getHistory = (symbol, range, interval) =>
  cached(`h:${symbol}:${range}:${interval}`, range === '1d' ? 60_000 : 5 * 60_000, async () =>
    toHistory(symbol, range, interval, await yahooChart(symbol, range, interval, { prePost: range === '1d', events: true })));

const getEvents = (symbol) =>
  cached(`e:${symbol}`, 12 * 3600_000, async () => {
    const r = await yahooChart(symbol, 'max', '1mo', { events: true });
    return { symbol, ...toEvents(r) };
  });

// ---- fundamentals ----------------------------------------------------------
const SUMMARY_MODULES = 'price,summaryDetail,defaultKeyStatistics,financialData,assetProfile,calendarEvents,recommendationTrend,earnings,topHoldings,fundProfile';

export function toSummary(symbol, r) {
  const p = r.price || {}, sd = r.summaryDetail || {}, ks = r.defaultKeyStatistics || {};
  const fd = r.financialData || {}, ap = r.assetProfile || r.summaryProfile || {}, ce = r.calendarEvents || {};
  const er = r.earnings || {}, th = r.topHoldings || {}, fp = r.fundProfile || {};
  const trend = (r.recommendationTrend?.trend || []).find((t) => t.period === '0m') || r.recommendationTrend?.trend?.[0];

  const stats = {
    open: raw(sd.open),
    previousClose: raw(sd.previousClose),
    dayLow: raw(sd.dayLow),
    dayHigh: raw(sd.dayHigh),
    volume: raw(sd.volume),
    avgVolume: raw(sd.averageVolume),
    marketCap: raw(sd.marketCap) ?? raw(p.marketCap),
    peRatio: raw(sd.trailingPE),
    forwardPE: raw(sd.forwardPE) ?? raw(ks.forwardPE),
    eps: raw(ks.trailingEps),
    forwardEps: raw(ks.forwardEps),
    pegRatio: raw(ks.pegRatio),
    priceToBook: raw(ks.priceToBook),
    priceToSales: raw(sd.priceToSalesTrailing12Months),
    dividendRate: raw(sd.dividendRate),
    dividendYield: raw(sd.dividendYield) ?? raw(sd.yield),
    exDividendDate: secToMs(sd.exDividendDate),
    payoutRatio: raw(sd.payoutRatio),
    beta: raw(sd.beta) ?? raw(ks.beta),
    fiftyTwoWeekLow: raw(sd.fiftyTwoWeekLow),
    fiftyTwoWeekHigh: raw(sd.fiftyTwoWeekHigh),
    fiftyDayAverage: raw(sd.fiftyDayAverage),
    twoHundredDayAverage: raw(sd.twoHundredDayAverage),
    sharesOutstanding: raw(ks.sharesOutstanding),
    shortPercentOfFloat: raw(ks.shortPercentOfFloat),
    heldByInstitutions: raw(ks.heldPercentInstitutions),
    enterpriseValue: raw(ks.enterpriseValue),
    revenue: raw(fd.totalRevenue),
    revenueGrowth: raw(fd.revenueGrowth),
    earningsGrowth: raw(fd.earningsGrowth),
    grossMargins: raw(fd.grossMargins),
    operatingMargins: raw(fd.operatingMargins),
    profitMargins: raw(fd.profitMargins) ?? raw(ks.profitMargins),
    returnOnEquity: raw(fd.returnOnEquity),
    totalCash: raw(fd.totalCash),
    totalDebt: raw(fd.totalDebt),
    freeCashflow: raw(fd.freeCashflow),
    totalAssets: raw(sd.totalAssets),
    expenseRatio: raw(fp.feesExpensesInvestment?.annualReportExpenseRatio) ?? raw(ks.annualReportExpenseRatio),
    ytdReturn: raw(ks.ytdReturn),
  };

  const ec = er.earningsChart || {};
  const fc = er.financialsChart || {};
  const hasAnalyst = raw(fd.numberOfAnalystOpinions) || trend;

  return {
    symbol: p.symbol || symbol,
    name: p.longName || p.shortName || symbol,
    type: p.quoteType || '',
    currency: p.currency || 'USD',
    exchange: p.exchangeName || '',
    marketState: p.marketState || null,
    stats,
    earningsDates: (ce.earnings?.earningsDate || []).map(secToMs).filter(Boolean),
    analyst: hasAnalyst ? {
      rating: fd.recommendationKey && fd.recommendationKey !== 'none' ? fd.recommendationKey : null,
      mean: raw(fd.recommendationMean),
      count: raw(fd.numberOfAnalystOpinions),
      targetLow: raw(fd.targetLowPrice),
      targetMean: raw(fd.targetMeanPrice),
      targetHigh: raw(fd.targetHighPrice),
      trend: trend ? {
        strongBuy: trend.strongBuy || 0, buy: trend.buy || 0, hold: trend.hold || 0,
        sell: trend.sell || 0, strongSell: trend.strongSell || 0,
      } : null,
    } : null,
    earnings: {
      quarterly: (ec.quarterly || []).map((q) => ({ period: q.date, actual: raw(q.actual), estimate: raw(q.estimate) })),
      nextEstimate: raw(ec.currentQuarterEstimate),
      nextPeriod: ec.currentQuarterEstimateDate ? `${ec.currentQuarterEstimateDate}${ec.currentQuarterEstimateYear || ''}` : null,
    },
    financials: {
      yearly: (fc.yearly || []).map((y) => ({ period: String(y.date), revenue: raw(y.revenue), earnings: raw(y.earnings) })),
      quarterly: (fc.quarterly || []).map((y) => ({ period: String(y.date), revenue: raw(y.revenue), earnings: raw(y.earnings) })),
    },
    profile: {
      summary: ap.longBusinessSummary || '',
      sector: ap.sector || '',
      industry: ap.industry || '',
      employees: ap.fullTimeEmployees || null,
      website: /^https?:\/\//.test(ap.website || '') ? ap.website : '',
      location: [ap.city, ap.state, ap.country].filter(Boolean).join(', '),
      officers: (ap.companyOfficers || []).slice(0, 4).map((o) => ({ name: o.name, title: o.title })),
      category: fp.categoryName || '',
      family: fp.family || '',
    },
    holdings: (th.holdings || []).map((h) => ({ symbol: h.symbol, name: h.holdingName, weight: raw(h.holdingPercent) })),
    sectorWeights: (th.sectorWeightings || []).map((o) => {
      const [k, v] = Object.entries(o)[0] || [];
      return { sector: k, weight: raw(v) };
    }).filter((s) => s.sector && s.weight > 0).sort((a, b) => b.weight - a.weight),
  };
}

async function quoteSummary(symbol, modules) {
  const data = await getJSONAuth(`/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}`);
  const r = data?.quoteSummary?.result?.[0];
  if (!r) throw new Error(data?.quoteSummary?.error?.description || `No data for ${symbol}`);
  return r;
}

const getSummary = (symbol) =>
  cached(`sum:${symbol}`, 30 * 60_000, async () => {
    let r;
    try {
      r = await quoteSummary(symbol, SUMMARY_MODULES);
    } catch (e) {
      // Some instruments (indices, crypto) reject modules they don't have.
      r = await quoteSummary(symbol, 'price,summaryDetail');
    }
    return toSummary(symbol, r);
  });

const getProfile = (symbol) =>
  cached(`p:${symbol}`, 24 * 3600_000, async () => {
    const r = await quoteSummary(symbol, 'price,assetProfile');
    return {
      symbol,
      type: r.price?.quoteType || '',
      sector: r.assetProfile?.sector || '',
      industry: r.assetProfile?.industry || '',
    };
  });

// ---- news, movers, search --------------------------------------------------
function toNews(n) {
  const res = n.thumbnail?.resolutions || [];
  const thumb = res.filter((x) => x.width >= 120).sort((a, b) => a.width - b.width)[0] || res[0];
  return {
    id: n.uuid || n.link,
    title: n.title || '',
    publisher: n.publisher || '',
    link: /^https?:\/\//.test(n.link || '') ? n.link : '',
    time: n.providerPublishTime ? n.providerPublishTime * 1000 : null,
    thumbnail: thumb?.url && /^https:\/\//.test(thumb.url) ? thumb.url : '',
    tickers: (n.relatedTickers || []).filter((s) => SYMBOL_RE.test(s)).slice(0, 6),
  };
}

const newsFor = (term) =>
  cached(`n:${term}`, 10 * 60_000, async () => {
    const data = await getJSON(`${YAHOO}/v1/finance/search?q=${encodeURIComponent(term)}&quotesCount=0&newsCount=12`);
    return (data.news || []).map(toNews).filter((n) => n.title && n.link);
  });

async function getNews(terms) {
  const lists = await Promise.all(terms.map((t) => newsFor(t).catch(() => [])));
  const seen = new Set();
  const out = [];
  for (const n of lists.flat()) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
  }
  return out.sort((a, b) => (b.time || 0) - (a.time || 0)).slice(0, 40);
}

const getMovers = (type) =>
  cached(`m:${type}`, 2 * 60_000, async () => {
    const path = `/v1/finance/screener/predefined/saved?scrIds=${MOVERS[type]}&count=15&formatted=false`;
    let data;
    try { data = await getJSON(YAHOO + path); } catch { data = await getJSONAuth(path); }
    return (data?.finance?.result?.[0]?.quotes || []).filter((q) => q.symbol).map((q) => ({
      symbol: q.symbol,
      name: q.shortName || q.longName || q.symbol,
      price: raw(q.regularMarketPrice),
      change: raw(q.regularMarketChange),
      changePercent: raw(q.regularMarketChangePercent),
      volume: raw(q.regularMarketVolume),
      marketCap: raw(q.marketCap),
      currency: q.currency || 'USD',
    }));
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

function symbolList(url, max = 50) {
  return [...new Set((url.searchParams.get('symbols') || '')
    .split(',').map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s)))].slice(0, max);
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
        const quotes = await Promise.all(symbolList(url).map((s) =>
          getQuote(s).catch((e) => ({ symbol: s, error: e.message }))));
        return json(200, { quotes }, cors, 15);
      }
      case '/api/history': {
        const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
        const range = url.searchParams.get('range') || '1mo';
        const interval = url.searchParams.get('interval') || RANGES[range];
        if (!SYMBOL_RE.test(symbol) || !RANGES[range] || !INTERVALS.has(interval)) {
          return json(400, { error: 'Bad symbol, range or interval' }, cors);
        }
        return json(200, await getHistory(symbol, range, interval), cors, range === '1d' ? 60 : 300);
      }
      case '/api/summary': {
        const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
        if (!SYMBOL_RE.test(symbol)) return json(400, { error: 'Bad symbol' }, cors);
        return json(200, await getSummary(symbol), cors, 1800);
      }
      case '/api/events': {
        const events = await Promise.all(symbolList(url, 40).map((s) =>
          getEvents(s).catch((e) => ({ symbol: s, error: e.message, dividends: [], splits: [] }))));
        return json(200, { events }, cors, 3600);
      }
      case '/api/profiles': {
        const profiles = await Promise.all(symbolList(url, 40).map((s) =>
          getProfile(s).catch((e) => ({ symbol: s, error: e.message }))));
        return json(200, { profiles }, cors, 86400);
      }
      case '/api/news': {
        const symbols = symbolList(url, 8);
        return json(200, { news: await getNews(symbols.length ? symbols : GENERAL_NEWS) }, cors, 600);
      }
      case '/api/movers': {
        const type = url.searchParams.get('type') || 'gainers';
        if (!MOVERS[type]) return json(400, { error: 'Bad type' }, cors);
        return json(200, { type, quotes: await getMovers(type) }, cors, 120);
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
