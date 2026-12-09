// App state, saving (browser storage + Google Drive), and live market data.
import { api, GOOGLE_CLIENT_ID } from './api.js';
import { SYMBOL_RE } from './format.js';
import { computePositions, EPS } from './portfolio.js';
import { confirmDialog } from './ui.js';

export const MARKET = [
  { symbol: '^GSPC', label: 'S&P 500' },
  { symbol: '^DJI', label: 'Dow Jones' },
  { symbol: '^IXIC', label: 'Nasdaq' },
  { symbol: '^RUT', label: 'Russell 2000' },
  { symbol: '^VIX', label: 'VIX' },
  { symbol: '^TNX', label: '10Y Yield', suffix: '%' },
  { symbol: 'GC=F', label: 'Gold' },
  { symbol: 'BTC-USD', label: 'Bitcoin' },
];
export const SECTORS = [
  ['XLK', 'Technology'], ['XLF', 'Financials'], ['XLV', 'Health Care'], ['XLY', 'Consumer Disc.'],
  ['XLC', 'Communication'], ['XLI', 'Industrials'], ['XLP', 'Consumer Staples'], ['XLE', 'Energy'],
  ['XLU', 'Utilities'], ['XLRE', 'Real Estate'], ['XLB', 'Materials'],
];
export const BENCHMARK = '^GSPC';
const DEFAULT_WATCHLIST = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL'];

export const state = {
  transactions: [], // {id, symbol, type, shares, price, fees, date, note?}
  watchlist: [...DEFAULT_WATCHLIST],
  alerts: [],       // {id, symbol, op: 'above'|'below', price, createdAt, triggeredAt?}
  quotes: {},       // symbol -> quote
  splits: {},       // symbol -> [[date, ratio]]
  dividends: {},    // symbol -> [[exDate, amount]]
  profiles: {},     // symbol -> {sector, industry, type}
  user: null,       // {email, name, picture} when signed in
  sync: 'offline',  // 'offline' | 'syncing' | 'saved' | 'error'
  syncError: '',
  lastUpdated: null,
  quoteError: '',
};

// ---- events -------------------------------------------------------------------
const bus = new EventTarget();
export const on = (type, fn) => { const h = (e) => fn(e.detail); bus.addEventListener(type, h); return () => bus.removeEventListener(type, h); };
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));

// ---- derived --------------------------------------------------------------------
let posCache = null;
export function positions() {
  if (!posCache) posCache = computePositions(state.transactions, state.splits);
  return posCache;
}
export const openPositions = () => positions().filter((p) => p.shares > EPS);
const invalidate = () => { posCache = null; };

export function marketStatus() {
  const q = state.quotes['^GSPC'];
  return q?.marketState || null;
}

// ---- local storage ----------------------------------------------------------------
//   Guests: portfolio in GUEST_KEY.
//   Signed in: account in ACCOUNT_KEY, plus a cached copy of their portfolio
//   (so the app opens instantly and works offline); Google Drive is the master.
const GUEST_KEY = 'stockapp.v1';
const ACCOUNT_KEY = 'stockapp.account';
const cacheKey = (email) => `stockapp.acct.${email}`;
const EVENTS_KEY = 'stockapp.events';

export function storageGet(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
export function storageSet(key, value) {
  try {
    if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode / storage full: keep going in memory */ }
}

const validTx = (t) => t && SYMBOL_RE.test(t.symbol) && (t.type === 'buy' || t.type === 'sell') &&
  t.shares > 0 && t.price >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(t.date);
const validAlert = (a) => a && SYMBOL_RE.test(a.symbol) && (a.op === 'above' || a.op === 'below') && a.price > 0;

export function normalize(p) {
  return {
    transactions: Array.isArray(p?.transactions) ? p.transactions.filter(validTx).map((t) => ({
      id: Number(t.id) || Math.random() * 1e12, symbol: t.symbol, type: t.type, date: t.date,
      shares: Number(t.shares), price: Number(t.price), fees: Number(t.fees) || 0, ...(t.note ? { note: String(t.note).slice(0, 200) } : {}),
    })) : [],
    watchlist: Array.isArray(p?.watchlist) ? [...new Set(p.watchlist.filter((s) => SYMBOL_RE.test(s)))] : [...DEFAULT_WATCHLIST],
    alerts: Array.isArray(p?.alerts) ? p.alerts.filter(validAlert) : [],
  };
}
const snapshot = () => ({ transactions: state.transactions, watchlist: state.watchlist, alerts: state.alerts });
export const readGuest = () => normalize(storageGet(GUEST_KEY));
export function applyPortfolio(p) {
  Object.assign(state, normalize(p));
  invalidate();
}

// Account cache: { transactions, watchlist, alerts, updatedAt, syncedAt, dirty }
//   updatedAt - when this copy last changed
//   syncedAt  - updatedAt of the Drive copy we last matched (detects edits elsewhere)
//   dirty     - has changes not yet saved to Drive
const readCache = (email) => storageGet(cacheKey(email));
function writeCache(fields) {
  if (!state.user) return;
  const prev = readCache(state.user.email) || {};
  storageSet(cacheKey(state.user.email), { ...prev, ...snapshot(), ...fields });
}
export const hasUnsaved = () => Boolean(state.user && readCache(state.user.email)?.dirty);

let saveTimer = null;
/** Call after any change to transactions / watchlist / alerts. */
export function save() {
  invalidate();
  emit('portfolio');
  if (!state.user) {
    storageSet(GUEST_KEY, snapshot());
    return;
  }
  writeCache({ updatedAt: Date.now(), dirty: true });
  if (window.Drive?.connected()) {
    state.sync = 'syncing';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(pushToDrive, 600);
  } else {
    state.sync = 'offline';
  }
  emit('account');
}

async function pushToDrive() {
  saveTimer = null;
  const cache = readCache(state.user.email);
  if (!cache) return;
  const data = { transactions: cache.transactions, watchlist: cache.watchlist, alerts: cache.alerts || [], updatedAt: cache.updatedAt };
  state.sync = 'syncing';
  emit('account');
  try {
    await Drive.write(data);
    // Only clear `dirty` if nothing changed while we were uploading.
    const now = readCache(state.user.email);
    if (now && now.updatedAt === data.updatedAt) writeCache({ dirty: false, syncedAt: data.updatedAt });
    else writeCache({ syncedAt: data.updatedAt });
    state.sync = saveTimer ? 'syncing' : 'saved';
  } catch (e) {
    state.sync = e.needsAuth ? 'offline' : 'error';
    state.syncError = e.message;
  }
  emit('account');
}

// ---- mutations ---------------------------------------------------------------------
let lastId = 0;
export const newId = () => (lastId = Math.max(Date.now(), lastId + 1));

export function upsertTransaction(t) {
  const i = state.transactions.findIndex((x) => x.id === t.id);
  if (i >= 0) state.transactions[i] = t; else state.transactions.push(t);
  save();
  ensureEvents([t.symbol]);
  if (!state.quotes[t.symbol]) refreshQuotes();
}
export function deleteTransaction(id) {
  state.transactions = state.transactions.filter((x) => x.id !== id);
  save();
}
export const inWatchlist = (s) => state.watchlist.includes(s);
export function toggleWatch(symbol) {
  if (inWatchlist(symbol)) state.watchlist = state.watchlist.filter((x) => x !== symbol);
  else { state.watchlist = [...state.watchlist, symbol]; if (!state.quotes[symbol]) refreshQuotes(); }
  save();
  return inWatchlist(symbol);
}
export function moveWatch(symbol, delta) {
  const i = state.watchlist.indexOf(symbol), j = i + delta;
  if (i < 0 || j < 0 || j >= state.watchlist.length) return;
  const list = [...state.watchlist];
  [list[i], list[j]] = [list[j], list[i]];
  state.watchlist = list;
  save();
}
export function addAlert(a) {
  state.alerts = [...state.alerts, { id: newId(), createdAt: Date.now(), ...a }];
  save();
}
export function removeAlert(id) {
  state.alerts = state.alerts.filter((a) => a.id !== id);
  save();
}

// ---- market data ----------------------------------------------------------------------
const viewSymbols = new Set();
/** The current page asks for extra symbols to be kept up to date. */
export function setViewSymbols(list) {
  viewSymbols.clear();
  for (const s of list) viewSymbols.add(s);
}

export function trackedSymbols() {
  return [...new Set([
    ...MARKET.map((m) => m.symbol),
    ...openPositions().map((p) => p.symbol),
    ...state.watchlist,
    ...state.alerts.filter((a) => !a.triggeredAt).map((a) => a.symbol),
    ...viewSymbols,
  ])];
}

let refreshing = null;
export function refreshQuotes() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const symbols = trackedSymbols();
    const chunks = [];
    for (let i = 0; i < symbols.length; i += 50) chunks.push(symbols.slice(i, i + 50));
    try {
      const results = await Promise.all(chunks.map((c) => api(`/api/quotes?symbols=${encodeURIComponent(c.join(','))}`)));
      let errors = 0;
      for (const { quotes } of results) {
        for (const q of quotes) {
          if (q.error) { errors++; continue; }
          state.quotes[q.symbol] = q;
        }
      }
      state.lastUpdated = Date.now();
      state.quoteError = errors ? `${errors} symbol${errors === 1 ? '' : 's'} failed to load` : '';
      checkAlerts();
    } catch (e) {
      state.quoteError = e.message || 'Couldn\'t load prices';
    } finally {
      refreshing = null;
    }
    emit('quotes');
  })();
  return refreshing;
}

/** Load (once) split and dividend history for the given symbols. */
export async function ensureEvents(symbols = state.transactions.map((t) => t.symbol)) {
  const cached = storageGet(EVENTS_KEY) || {};
  const fresh = Date.now() - 12 * 3600_000;
  const need = [...new Set(symbols)].filter((s) => {
    if (state.splits[s]) return false;
    const c = cached[s];
    if (c && c.at > fresh) { state.splits[s] = c.splits; state.dividends[s] = c.dividends; return false; }
    return true;
  });
  invalidate();
  if (!need.length) { emit('portfolio'); return; }
  try {
    for (let i = 0; i < need.length; i += 40) {
      const { events } = await api(`/api/events?symbols=${encodeURIComponent(need.slice(i, i + 40).join(','))}`);
      for (const e of events) {
        if (e.error) continue;
        state.splits[e.symbol] = e.splits || [];
        state.dividends[e.symbol] = e.dividends || [];
        cached[e.symbol] = { at: Date.now(), splits: state.splits[e.symbol], dividends: state.dividends[e.symbol] };
      }
    }
    storageSet(EVENTS_KEY, cached);
  } catch { /* offline: positions use the raw share counts */ }
  invalidate();
  emit('portfolio');
  if (openPositions().some((p) => !state.quotes[p.symbol])) refreshQuotes();
}

/** Sector / type for allocation (best effort). */
export async function ensureProfiles(symbols) {
  const need = symbols.filter((s) => !state.profiles[s]);
  if (!need.length) return;
  try {
    const { profiles } = await api(`/api/profiles?symbols=${encodeURIComponent(need.join(','))}`);
    for (const p of profiles) state.profiles[p.symbol] = p.error ? { sector: '', type: '' } : p;
    emit('profiles');
  } catch { /* ignore */ }
}

// ---- price alerts ---------------------------------------------------------------------
function checkAlerts() {
  let fired = false;
  for (const a of state.alerts) {
    if (a.triggeredAt) continue;
    const p = state.quotes[a.symbol]?.price;
    if (p == null) continue;
    if ((a.op === 'above' && p >= a.price) || (a.op === 'below' && p <= a.price)) {
      a.triggeredAt = Date.now();
      a.triggeredPrice = p;
      fired = true;
      emit('alert', a);
    }
  }
  if (fired) save();
}

// ---- account: Google sign-in + Drive sync -----------------------------------------------
// Must run directly in a click handler: it opens Google's sign-in popup.
export function connect() {
  if (!window.Drive?.ready()) return Promise.reject(new Error('Google sign-in is still loading — try again in a moment.'));
  return Drive.authorize({ hint: state.user?.email })
    .then(afterConnect)
    .catch((e) => {
      state.sync = state.user ? 'offline' : state.sync;
      emit('account');
      if (!e.cancelled) throw e;
    });
}

// After Google sign-in: reconcile this device's copy with the one in Drive.
async function afterConnect() {
  state.sync = 'syncing';
  emit('account');
  try {
    const account = await Drive.profile();
    if (state.user && state.user.email !== account.email) leaveAccount(); // switched accounts
    const remote = await Drive.read();
    const fromRemote = (r) => ({ ...normalize(r), updatedAt: r.updatedAt || 0, syncedAt: r.updatedAt || 0, dirty: false });
    let cache = readCache(account.email);

    if (!cache) {
      if (remote) {
        cache = fromRemote(remote);
      } else {
        // First time this account is used anywhere: offer to bring guest data along.
        const guest = readGuest();
        const n = guest.transactions.length;
        const copy = n > 0 && await confirmDialog({
          title: 'Copy your portfolio?',
          message: `Copy the ${n} transaction${n === 1 ? '' : 's'} saved in this browser to your Google account?`,
          ok: 'Copy', cancel: 'Start empty',
        });
        cache = { ...(copy ? guest : { transactions: [], watchlist: [...DEFAULT_WATCHLIST], alerts: [] }), updatedAt: Date.now(), syncedAt: null, dirty: true };
      }
    } else if (cache.dirty) {
      if (remote && remote.updatedAt !== cache.syncedAt) {
        const keepLocal = await confirmDialog({
          title: 'Changes on two devices',
          message: 'Your portfolio was changed on another device since this one last synced, and this device has unsaved changes too. Which version do you want to keep?',
          ok: 'Keep this device\'s', cancel: 'Use Google Drive\'s',
        });
        if (!keepLocal) cache = fromRemote(remote);
      }
    } else if (remote) {
      cache = fromRemote(remote);
    }

    state.user = account;
    storageSet(ACCOUNT_KEY, account);
    storageSet(cacheKey(account.email), cache);
    applyPortfolio(cache);
    emit('portfolio');
    if (cache.dirty) await pushToDrive(); else { state.sync = 'saved'; emit('account'); }
    ensureEvents();
    refreshQuotes();
  } catch (e) {
    state.sync = e.needsAuth ? 'offline' : 'error';
    state.syncError = e.message;
    emit('account');
  }
}

function leaveAccount() {
  if (state.user) storageSet(cacheKey(state.user.email), null); // don't leave data behind on shared devices
  storageSet(ACCOUNT_KEY, null);
  state.user = null;
}

export async function signOut() {
  if (saveTimer) { clearTimeout(saveTimer); await pushToDrive(); }
  if (hasUnsaved() && !await confirmDialog({
    title: 'Sign out?',
    message: 'Some changes on this device haven\'t been saved to Google Drive yet and will be lost.',
    ok: 'Sign out anyway', danger: true,
  })) return;
  leaveAccount();
  Drive.signOut();
  state.sync = 'offline';
  applyPortfolio(readGuest());
  emit('account');
  emit('portfolio');
  ensureEvents();
  refreshQuotes();
}

// Coming back to the tab: pick up changes made on another device.
export async function pullFromDrive() {
  if (!state.user || !window.Drive?.connected() || saveTimer || state.sync === 'syncing') return;
  const cache = readCache(state.user.email);
  if (!cache || cache.dirty) return;
  try {
    const remote = await Drive.read();
    if (remote && remote.updatedAt !== cache.syncedAt && state.user && !readCache(state.user.email)?.dirty) {
      storageSet(cacheKey(state.user.email), { ...normalize(remote), updatedAt: remote.updatedAt, syncedAt: remote.updatedAt, dirty: false });
      applyPortfolio(remote);
      emit('portfolio');
      ensureEvents();
    }
  } catch (e) {
    if (e.needsAuth) { state.sync = 'offline'; emit('account'); }
  }
}

/** Restore the signed-in account (if any) or the guest portfolio. */
export function restore() {
  const account = GOOGLE_CLIENT_ID ? storageGet(ACCOUNT_KEY) : null;
  if (account?.email) {
    state.user = account;
    applyPortfolio(readCache(account.email) || {});
  } else {
    applyPortfolio(readGuest());
  }
  if (GOOGLE_CLIENT_ID && window.Drive) {
    Drive.load(GOOGLE_CLIENT_ID).catch((e) => { state.sync = 'error'; state.syncError = e.message; emit('account'); });
  }
}

/** Replace all data (import). */
export function replaceAll(data) {
  applyPortfolio(data);
  save();
  ensureEvents();
  refreshQuotes();
}
export const exportData = () => ({ ...snapshot(), exportedAt: new Date().toISOString() });
