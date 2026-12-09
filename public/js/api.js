// Market-data API client (talks to worker/market-worker.mjs).

const CONFIG = window.STOCK_APP_CONFIG || {};
export const API_BASE = String(CONFIG.apiBase || '').trim().replace(/\/+$/, '');
export const GOOGLE_CLIENT_ID = String(CONFIG.googleClientId || '').trim();

export async function api(path) {
  const res = await fetch(API_BASE + path);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Remembers responses for a while so moving between pages doesn't refetch.
// Concurrent calls for the same path share one request.
const memo = new Map();
export function cachedApi(path, ttlMs = 5 * 60_000) {
  const hit = memo.get(path);
  if (hit && (hit.pending || hit.expires > Date.now())) return hit.pending || Promise.resolve(hit.value);
  const pending = api(path).then((value) => {
    memo.set(path, { value, expires: Date.now() + ttlMs });
    return value;
  }, (e) => { memo.delete(path); throw e; });
  memo.set(path, { pending });
  if (memo.size > 300) memo.delete(memo.keys().next().value);
  return pending;
}
/** Synchronous peek at a cached response (or undefined). */
export function peek(path) {
  const hit = memo.get(path);
  return hit && !hit.pending ? hit.value : undefined;
}

export const searchSymbols = (q) => cachedApi(`/api/search?q=${encodeURIComponent(q)}`, 60 * 60_000).then((d) => d.results || []);
export const getHistory = (symbol, range, interval) =>
  cachedApi(`/api/history?symbol=${encodeURIComponent(symbol)}&range=${range}${interval ? `&interval=${interval}` : ''}`, range === '1d' ? 60_000 : 5 * 60_000);
export const getSummary = (symbol) => cachedApi(`/api/summary?symbol=${encodeURIComponent(symbol)}`, 30 * 60_000);
export const getNews = (symbols = []) => cachedApi(`/api/news${symbols.length ? `?symbols=${encodeURIComponent(symbols.join(','))}` : ''}`, 10 * 60_000).then((d) => d.news || []);
export const getMovers = (type) => cachedApi(`/api/movers?type=${type}`, 2 * 60_000).then((d) => d.quotes || []);
