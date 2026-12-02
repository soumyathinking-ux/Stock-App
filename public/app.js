'use strict';

// ---------------------------------------------------------------------------
// Config & state
// ---------------------------------------------------------------------------
const CONFIG = window.STOCK_APP_CONFIG || {};
const API_BASE = String(CONFIG.apiBase || '').trim().replace(/\/+$/, '');
const GOOGLE_CLIENT_ID = String(CONFIG.googleClientId || '').trim();

const MARKET = [
  { symbol: '^GSPC', label: 'S&P 500' },
  { symbol: '^DJI', label: 'Dow Jones' },
  { symbol: '^IXIC', label: 'Nasdaq' },
  { symbol: '^RUT', label: 'Russell 2000' },
  { symbol: '^VIX', label: 'VIX' },
  { symbol: '^TNX', label: '10Y Yield' },
  { symbol: 'GC=F', label: 'Gold' },
  { symbol: 'BTC-USD', label: 'Bitcoin' },
];
const REFRESH_MS = 60_000;
const DEFAULT_WATCHLIST = ['AAPL', 'MSFT', 'NVDA'];
const SYMBOL_RE = /^[A-Z0-9.^=\-]{1,20}$/;

const state = {
  transactions: [], // {id, symbol, type: 'buy'|'sell', shares, price, fees, date}
  watchlist: [...DEFAULT_WATCHLIST],
  quotes: {},       // symbol -> quote
  chart: { symbol: '^GSPC', range: '1mo', data: null },
  user: null,       // {email, name, picture} when signed in, else null (guest)
  // 'offline' (signed in, not connected to Google right now), 'syncing', 'saved', 'error'
  sync: 'offline',
  syncError: '',
};

// ---------------------------------------------------------------------------
// Local storage
//   Guests: portfolio in GUEST_KEY.
//   Signed in: account in ACCOUNT_KEY, plus a cached copy of their portfolio
//   (so the app opens instantly and works offline); Google Drive is the master.
// ---------------------------------------------------------------------------
const GUEST_KEY = 'stockapp.v1';
const ACCOUNT_KEY = 'stockapp.account';
const cacheKey = (email) => `stockapp.acct.${email}`;

function storageGet(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function storageSet(key, value) {
  try {
    if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode / storage full: keep going in memory */ }
}

function normalize(p) {
  return {
    transactions: Array.isArray(p?.transactions) ? p.transactions.filter((t) => t && SYMBOL_RE.test(t.symbol)) : [],
    watchlist: Array.isArray(p?.watchlist) ? p.watchlist.filter((s) => SYMBOL_RE.test(s)) : [...DEFAULT_WATCHLIST],
  };
}
const readGuest = () => normalize(storageGet(GUEST_KEY));
function applyPortfolio(p) {
  const n = normalize(p);
  state.transactions = n.transactions;
  state.watchlist = n.watchlist;
}

// Account cache: { transactions, watchlist, updatedAt, syncedAt, dirty }
//   updatedAt - when this copy last changed
//   syncedAt  - updatedAt of the Drive copy we last matched (detects edits elsewhere)
//   dirty     - has changes not yet saved to Drive
const readCache = (email) => storageGet(cacheKey(email));
function writeCache(fields) {
  if (!state.user) return;
  const prev = readCache(state.user.email) || {};
  storageSet(cacheKey(state.user.email), {
    ...prev, transactions: state.transactions, watchlist: state.watchlist, ...fields,
  });
}

let saveTimer = null;
/** Call after any change to transactions/watchlist. */
function save() {
  if (!state.user) {
    storageSet(GUEST_KEY, { transactions: state.transactions, watchlist: state.watchlist });
    return;
  }
  writeCache({ updatedAt: Date.now(), dirty: true });
  if (Drive.connected()) {
    state.sync = 'syncing';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(pushToDrive, 600);
  } else {
    state.sync = 'offline';
  }
  renderAccount();
}

async function pushToDrive() {
  saveTimer = null;
  const cache = readCache(state.user.email);
  if (!cache) return;
  const snapshot = { transactions: cache.transactions, watchlist: cache.watchlist, updatedAt: cache.updatedAt };
  state.sync = 'syncing';
  renderAccount();
  try {
    await Drive.write(snapshot);
    // Only clear `dirty` if nothing changed while we were uploading.
    const now = readCache(state.user.email);
    if (now && now.updatedAt === snapshot.updatedAt) writeCache({ dirty: false, syncedAt: snapshot.updatedAt });
    else writeCache({ syncedAt: snapshot.updatedAt });
    state.sync = saveTimer ? 'syncing' : 'saved';
  } catch (e) {
    state.sync = e.needsAuth ? 'offline' : 'error';
    state.syncError = e.message;
  }
  renderAccount();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');
const sign = (n) => (n > 0 ? '+' : '');

function money(n, currency = 'USD') {
  if (n == null || !isFinite(n)) return '—';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);
  } catch {
    return n.toFixed(2);
  }
}
function num(n, d = 2) {
  if (n == null || !isFinite(n)) return '—';
  return n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
}
const shares = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 6 });
function pct(n) {
  if (n == null || !isFinite(n)) return '—';
  return `${sign(n)}${n.toFixed(2)}%`;
}
function compact(n) {
  if (n == null) return '—';
  return Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 }).format(n);
}
const isMobile = () => matchMedia('(max-width: 640px)').matches;

async function api(path) {
  const res = await fetch(API_BASE + path);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------------------------------------------------------------------------
// Portfolio math (average-cost method)
// ---------------------------------------------------------------------------
function computePositions() {
  const pos = {};
  const sorted = [...state.transactions].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  for (const t of sorted) {
    const p = (pos[t.symbol] ||= { symbol: t.symbol, shares: 0, cost: 0, realized: 0 });
    if (t.type === 'buy') {
      p.shares += t.shares;
      p.cost += t.shares * t.price + (t.fees || 0);
    } else {
      const sellShares = Math.min(t.shares, p.shares);
      const avg = p.shares ? p.cost / p.shares : 0;
      p.realized += sellShares * t.price - (t.fees || 0) - sellShares * avg;
      p.cost -= sellShares * avg;
      p.shares -= sellShares;
    }
  }
  return Object.values(pos);
}

function sharesHeld(symbol, excludeId) {
  return state.transactions
    .filter((t) => t.symbol === symbol && t.id !== excludeId)
    .reduce((s, t) => s + (t.type === 'buy' ? t.shares : -t.shares), 0);
}

// ---------------------------------------------------------------------------
// Market data
// ---------------------------------------------------------------------------
function allSymbols() {
  const held = computePositions().filter((p) => p.shares > 1e-9).map((p) => p.symbol);
  return [...new Set([...MARKET.map((m) => m.symbol), ...held, ...state.watchlist])];
}

function setStatus(text, isError) {
  const el = $('#status');
  el.textContent = text;
  el.className = isError ? 'status error' : 'status muted';
}

async function refreshQuotes() {
  setStatus('Updating…');
  try {
    const { quotes } = await api(`/api/quotes?symbols=${encodeURIComponent(allSymbols().join(','))}`);
    let errors = 0;
    for (const q of quotes) {
      if (q.error) { errors++; continue; }
      state.quotes[q.symbol] = q;
    }
    setStatus(`Updated ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      + (errors ? ` · ${errors} failed` : ''), errors > 0);
    $('#setupNotice').hidden = true;
  } catch (e) {
    setStatus("Couldn't load prices", true);
    // On the hosted site, explain the likely cause (Worker URL not set / not reachable).
    const notice = $('#setupNotice');
    notice.hidden = !isStaticHost() || !navigator.onLine;
    if (!notice.hidden) notice.innerHTML = setupNoticeHtml();
  }
  renderAll();
}
const isStaticHost = () => !/^(localhost|127\.|\[::1\])/.test(location.hostname);
function setupNoticeHtml() {
  return API_BASE
    ? `Couldn't reach the market-data service at <code>${esc(API_BASE)}</code>. Check the Worker is deployed and its <code>ALLOWED_ORIGINS</code> includes <code>${esc(location.origin)}</code>.`
    : 'Market data isn\'t set up yet. Deploy the Cloudflare Worker and set the <code>STOCK_API_BASE</code> repository variable — see the README.';
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function drawSpark(canvas, values, up) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  if (!values || values.length < 2) return;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue(up ? '--up' : '--down');
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - 2 - ((v - min) / span) * (h - 4);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}

function renderMarket() {
  const el = $('#market');
  el.innerHTML = MARKET.map((m) => {
    const q = state.quotes[m.symbol];
    const isYield = m.symbol === '^TNX';
    const price = q ? (isYield ? `${num(q.price)}%` : num(q.price)) : '—';
    return `<button type="button" class="card" data-symbol="${esc(m.symbol)}">
      <div class="label">${esc(m.label)}</div>
      <div class="price">${price}</div>
      <div class="chg ${cls(q?.change)}">${q ? `${sign(q.change)}${num(q.change)} (${pct(q.changePercent)})` : '&nbsp;'}</div>
      <canvas aria-hidden="true"></canvas>
    </button>`;
  }).join('');
  el.querySelectorAll('.card').forEach((card) => {
    const q = state.quotes[card.dataset.symbol];
    drawSpark(card.querySelector('canvas'), q?.spark, (q?.change ?? 0) >= 0);
    card.onclick = () => selectChart(card.dataset.symbol, undefined, true);
  });
}

function renderPortfolio() {
  const positions = computePositions();
  const open = positions.filter((p) => p.shares > 1e-9).sort((a, b) => a.symbol.localeCompare(b.symbol));
  let value = 0, cost = 0, day = 0, missing = 0;
  const realized = positions.reduce((s, p) => s + p.realized, 0);

  const rows = open.map((p) => {
    const q = state.quotes[p.symbol];
    const avg = p.cost / p.shares;
    const price = q?.price;
    const mv = price != null ? price * p.shares : null;
    const pl = mv != null ? mv - p.cost : null;
    const plPct = pl != null && p.cost ? (pl / p.cost) * 100 : null;
    const dayChg = q?.change != null ? q.change * p.shares : null;
    if (mv != null) { value += mv; cost += p.cost; day += dayChg || 0; } else { missing++; }
    // Desktop shows the table columns; phones show a two-line card (c-sym/c-value
    // on top, c-meta/c-pl below) — see the mobile CSS.
    return `<tr class="clickable" data-symbol="${esc(p.symbol)}">
      <td class="c-sym"><strong>${esc(p.symbol)}</strong><span class="sub">${esc(q?.name || '')}</span></td>
      <td class="num c-shares">${shares(p.shares)}</td>
      <td class="num c-avg">${money(avg)}</td>
      <td class="num c-price">${money(price, q?.currency)}</td>
      <td class="num c-day ${cls(q?.change)}">${pct(q?.changePercent)}<span class="sub">${dayChg != null ? sign(dayChg) + money(dayChg) : ''}</span></td>
      <td class="num c-value">${money(mv)}</td>
      <td class="num c-pl ${cls(pl)}">${pl != null ? sign(pl) + money(pl) : '—'}<span class="sub">${pct(plPct)}</span></td>
      <td class="c-meta">${shares(p.shares)} @ ${money(avg)} · <span class="${cls(q?.change)}">Today ${pct(q?.changePercent)}</span></td>
    </tr>`;
  });
  $('#holdings tbody').innerHTML = rows.join('');
  $('#holdingsEmpty').hidden = open.length > 0;
  $('#holdings tbody').querySelectorAll('tr').forEach((tr) => { tr.onclick = () => selectChart(tr.dataset.symbol, undefined, true); });

  const unrealized = value - cost;
  const prevValue = value - day;
  $('#summary').innerHTML = `
    <div class="stat"><div class="k">Market value</div><div class="v">${money(value)}</div>
      <div class="s muted">${open.length} position${open.length === 1 ? '' : 's'}${missing ? ` · ${missing} without price` : ''}</div></div>
    <div class="stat"><div class="k">Today</div><div class="v ${cls(day)}">${sign(day)}${money(day)}</div>
      <div class="s ${cls(day)}">${pct(prevValue ? (day / prevValue) * 100 : null)}</div></div>
    <div class="stat"><div class="k">Unrealized P/L</div><div class="v ${cls(unrealized)}">${sign(unrealized)}${money(unrealized)}</div>
      <div class="s ${cls(unrealized)}">${pct(cost ? (unrealized / cost) * 100 : null)}</div></div>
    <div class="stat"><div class="k">Cost basis</div><div class="v">${money(cost)}</div>
      <div class="s muted">Realized <span class="${cls(realized)}">${sign(realized)}${money(realized)}</span></div></div>`;
}

function renderTransactions() {
  const list = [...state.transactions].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  $('#transactions tbody').innerHTML = list.map((t) => {
    const total = t.shares * t.price + (t.type === 'buy' ? 1 : -1) * (t.fees || 0);
    const type = `<span class="${t.type === 'buy' ? 'up' : 'down'}">${t.type === 'buy' ? 'Buy' : 'Sell'}</span>`;
    return `<tr>
      <td class="c-date">${esc(t.date)}</td>
      <td class="c-type">${type}</td>
      <td class="c-sym"><strong>${esc(t.symbol)}</strong></td>
      <td class="num c-shares">${shares(t.shares)}</td>
      <td class="num c-price">${money(t.price)}</td>
      <td class="num c-fees">${money(t.fees || 0)}</td>
      <td class="num c-total">${money(total)}</td>
      <td class="c-tx-main">${type} <strong>${esc(t.symbol)}</strong><span class="sub">${esc(t.date)} · ${shares(t.shares)} @ ${money(t.price)}${t.fees ? ` + ${money(t.fees)} fees` : ''}</span></td>
      <td class="num c-del"><button class="icon-btn" data-del="${t.id}" title="Delete" aria-label="Delete transaction">✕</button></td>
    </tr>`;
  }).join('');
  $('#txEmpty').hidden = list.length > 0;
  $('#transactions tbody').querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = () => {
      const id = Number(b.dataset.del);
      const t = state.transactions.find((x) => x.id === id);
      if (t?.type === 'buy' && sharesHeld(t.symbol, id) < -1e-9) {
        alert(`Can't delete: later sells of ${t.symbol} depend on this purchase. Delete those sells first.`);
        return;
      }
      if (!confirm('Delete this transaction?')) return;
      state.transactions = state.transactions.filter((x) => x.id !== id);
      save(); renderAll();
    };
  });
}

function renderWatchlist() {
  $('#watchlist').innerHTML = state.watchlist.map((s) => {
    const q = state.quotes[s];
    return `<li data-symbol="${esc(s)}">
      <div class="w-name"><strong>${esc(s)}</strong><span class="sub">${esc(q?.name || '')}</span></div>
      <div class="w-price">${money(q?.price, q?.currency)}<small class="${cls(q?.change)}">${pct(q?.changePercent)}</small></div>
      <button class="icon-btn" data-rm="${esc(s)}" title="Remove" aria-label="Remove ${esc(s)}">✕</button>
    </li>`;
  }).join('') || '<p class="empty">Watchlist is empty.</p>';
  $('#watchlist').querySelectorAll('li').forEach((li) => {
    li.onclick = (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm) {
        state.watchlist = state.watchlist.filter((x) => x !== rm.dataset.rm);
        save(); renderWatchlist();
        return;
      }
      selectChart(li.dataset.symbol, undefined, true);
    };
  });
}

function renderAll() {
  renderMarket();
  renderPortfolio();
  renderTransactions();
  renderWatchlist();
  renderChartInfo();
}

// ---------------------------------------------------------------------------
// Chart
// ---------------------------------------------------------------------------
function labelFor(symbol) {
  return MARKET.find((m) => m.symbol === symbol)?.label || state.quotes[symbol]?.name || symbol;
}

function renderChartInfo() {
  const { symbol, data } = state.chart;
  const q = state.quotes[symbol];
  $('#chartTitle').textContent = `${symbol} · ${labelFor(symbol)}`;
  const parts = [];
  if (data?.points?.length > 1) {
    const first = data.points[0][1], last = data.points[data.points.length - 1][1];
    const ch = last - first;
    parts.push(`<span class="${cls(ch)}">${sign(ch)}${num(ch)} (${pct((ch / first) * 100)})</span>`);
  }
  if (q) {
    parts.push(`Day ${num(q.dayLow)}–${num(q.dayHigh)}`);
    parts.push(`52w ${num(q.fiftyTwoWeekLow)}–${num(q.fiftyTwoWeekHigh)}`);
    if (q.volume) parts.push(`Vol ${compact(q.volume)}`);
  }
  $('#chartInfo').innerHTML = parts.join(' <span class="muted">·</span> ');
}

async function selectChart(symbol, range = state.chart.range, scroll = false) {
  state.chart = { symbol, range, data: null };
  document.querySelectorAll('#ranges button').forEach((b) => b.classList.toggle('active', b.dataset.range === range));
  renderChartInfo();
  drawChart();
  if (scroll && isMobile()) $('#chartPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const data = await api(`/api/history?symbol=${encodeURIComponent(symbol)}&range=${range}`);
    if (state.chart.symbol !== symbol || state.chart.range !== range) return; // superseded
    state.chart.data = data;
  } catch (e) {
    state.chart.error = e.message;
  }
  renderChartInfo();
  drawChart();
}

function drawChart(hoverX) {
  const canvas = $('#chart');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const muted = css.getPropertyValue('--muted'), border = css.getPropertyValue('--border');
  ctx.font = '11px system-ui, sans-serif';

  const pts = state.chart.data?.points;
  if (!pts || pts.length < 2) {
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    ctx.fillText(state.chart.error ? "Couldn't load chart" : 'Loading…', w / 2, h / 2);
    $('#tooltip').hidden = true;
    return;
  }

  const pad = { l: 4, r: w < 400 ? 48 : 58, t: 10, b: 22 };
  const vals = pts.map((p) => p[1]);
  let min = Math.min(...vals), max = Math.max(...vals);
  const m = (max - min) * 0.08 || 1; min -= m; max += m;
  const X = (i) => pad.l + (i / (pts.length - 1)) * (w - pad.l - pad.r);
  const Y = (v) => pad.t + (1 - (v - min) / (max - min)) * (h - pad.t - pad.b);

  // grid + y labels
  ctx.strokeStyle = border; ctx.fillStyle = muted; ctx.lineWidth = 1; ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const v = min + ((max - min) * i) / 4, y = Math.round(Y(v)) + 0.5;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillText(num(v, v >= 10000 ? 0 : 2), w - pad.r + 6, y + 4);
  }
  // x labels
  const range = state.chart.range;
  const intraday = range === '1d' || range === '5d';
  const fmt = (t) => new Date(t).toLocaleString(undefined, intraday
    ? (range === '1d' ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short' })
    : (range === '5y' || range === '1y' ? { year: '2-digit', month: 'short' } : { month: 'short', day: 'numeric' }));
  ctx.textAlign = 'center';
  const ticks = Math.max(2, Math.min(6, Math.floor(w / 90)));
  for (let i = 0; i < ticks; i++) {
    const idx = Math.round((i / (ticks - 1)) * (pts.length - 1));
    ctx.fillText(fmt(pts[idx][0]), Math.min(Math.max(X(idx), 26), w - pad.r - 22), h - 6);
  }

  // line + fill
  const up = vals[vals.length - 1] >= vals[0];
  const color = css.getPropertyValue(up ? '--up' : '--down').trim();
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(X(i), Y(p[1])) : ctx.moveTo(X(i), Y(p[1]))));
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  ctx.lineTo(X(pts.length - 1), h - pad.b); ctx.lineTo(X(0), h - pad.b); ctx.closePath();
  const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  grad.addColorStop(0, color + '40'); grad.addColorStop(1, color + '00');
  ctx.fillStyle = grad; ctx.fill();

  // hover / touch scrub
  const tip = $('#tooltip');
  if (hoverX == null) { tip.hidden = true; return; }
  const i = Math.round(((hoverX - pad.l) / (w - pad.l - pad.r)) * (pts.length - 1));
  if (i < 0 || i >= pts.length) { tip.hidden = true; return; }
  const x = X(i), y = Y(pts[i][1]);
  ctx.strokeStyle = muted; ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
  tip.hidden = false;
  tip.innerHTML = `<strong>${num(pts[i][1])}</strong> <span class="muted">${new Date(pts[i][0]).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: intraday ? 'short' : undefined })}</span>`;
  const tw = tip.offsetWidth;
  tip.style.left = `${Math.min(Math.max(x - tw / 2, 0), w - tw)}px`;
  tip.style.top = `${Math.max(y - 40, 0)}px`;
}

function setupChart() {
  const canvas = $('#chart');
  // Pointer events cover mouse, touch and pen. touch-action: pan-y (CSS) keeps
  // vertical page scrolling working while a horizontal drag scrubs the chart.
  const at = (e) => e.clientX - canvas.getBoundingClientRect().left;
  canvas.addEventListener('pointermove', (e) => drawChart(at(e)));
  canvas.addEventListener('pointerdown', (e) => drawChart(at(e)));
  // Touch fires pointerleave right after pointerup; only hide immediately for a mouse.
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') drawChart(); });
  canvas.addEventListener('pointercancel', () => drawChart());
  canvas.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') setTimeout(() => drawChart(), 1500); });
  document.querySelectorAll('#ranges button').forEach((b) => b.onclick = () => selectChart(state.chart.symbol, b.dataset.range));
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

function setupTxForm() {
  const form = $('#txForm'), input = $('#txSymbol'), list = $('#suggestions'), err = $('#txError');
  $('#txDate').value = today();
  let timer, active = -1, items = [];

  const hide = () => { list.hidden = true; active = -1; };
  const pick = (s) => {
    input.value = s.symbol; hide();
    api(`/api/quotes?symbols=${encodeURIComponent(s.symbol)}`).then(({ quotes }) => {
      const q = quotes[0];
      if (q && !q.error) {
        state.quotes[q.symbol] = q;
        if (!$('#txPrice').value && q.price != null) $('#txPrice').value = q.price.toFixed(2);
      }
    }).catch(() => {});
    $('#txShares').focus();
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 1) return hide();
    timer = setTimeout(async () => {
      try {
        ({ results: items } = await api(`/api/search?q=${encodeURIComponent(q)}`));
      } catch { items = []; }
      if (input.value.trim() !== q || !items.length) return hide();
      list.innerHTML = items.map((s, i) => `<li data-i="${i}"><span class="sym">${esc(s.symbol)}</span>
        <span class="nm">${esc(s.name)} · ${esc(s.exchange)}</span></li>`).join('');
      list.hidden = false; active = -1;
      list.querySelectorAll('li').forEach((li) => {
        // pointerdown fires before the input loses focus (works for mouse and touch)
        li.onpointerdown = (e) => { e.preventDefault(); pick(items[li.dataset.i]); };
      });
    }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    const lis = list.querySelectorAll('li');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length;
      lis.forEach((li, i) => li.classList.toggle('active', i === active));
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault(); pick(items[active]);
    } else if (e.key === 'Escape') hide();
  });
  input.addEventListener('blur', () => setTimeout(hide, 150));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    err.hidden = true;
    const t = {
      id: Date.now(),
      symbol: input.value.trim().toUpperCase(),
      type: $('#txType').value,
      date: $('#txDate').value,
      shares: parseFloat($('#txShares').value),
      price: parseFloat($('#txPrice').value),
      fees: parseFloat($('#txFees').value) || 0,
    };
    const fail = (m) => { err.textContent = m; err.hidden = false; };
    if (!SYMBOL_RE.test(t.symbol)) return fail('Enter a valid ticker symbol.');
    if (!(t.shares > 0)) return fail('Shares must be greater than 0.');
    if (!(t.price >= 0)) return fail('Enter a valid price.');
    if (!t.date) return fail('Pick a date.');
    if (t.type === 'sell') {
      const held = sharesHeld(t.symbol);
      if (t.shares > held + 1e-9) return fail(`You only hold ${shares(held)} shares of ${t.symbol}.`);
    }
    state.transactions.push(t);
    save();
    form.reset();
    $('#txDate').value = today();
    $('#txFees').value = 0;
    input.blur();
    renderAll();
    if (!state.quotes[t.symbol]) refreshQuotes();
    if (isMobile()) $('#holdingsPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // Floating "+" button on phones jumps to the form.
  $('#fab').onclick = () => {
    $('#txPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => input.focus({ preventScroll: true }), 350);
  };
}

function setupWatchForm() {
  $('#watchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const s = $('#watchSymbol').value.trim().toUpperCase();
    if (!SYMBOL_RE.test(s) || state.watchlist.includes(s)) return;
    state.watchlist.push(s);
    $('#watchSymbol').value = '';
    save(); renderWatchlist(); refreshQuotes();
  });
}

function setupImportExport() {
  $('#exportBtn').onclick = () => {
    const blob = new Blob([JSON.stringify({ transactions: state.transactions, watchlist: state.watchlist }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `portfolio-${today()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#importFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.transactions)) throw new Error('missing "transactions" array');
      if (!confirm(`Replace current data with ${data.transactions.length} imported transactions?`)) return;
      applyPortfolio(data);
      save(); refreshQuotes();
    } catch (err) {
      alert(`Import failed: ${err.message}`);
    } finally {
      e.target.value = '';
    }
  };
}

// ---------------------------------------------------------------------------
// Account: Google sign-in + Drive sync
// ---------------------------------------------------------------------------
const GOOGLE_G = '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';

function renderAccount() {
  const el = $('#account');
  const note = $('#storageNote');
  if (!GOOGLE_CLIENT_ID) {
    el.innerHTML = '';
    note.textContent = 'Your portfolio is stored only in this browser (use Export to back it up).';
    return;
  }
  if (!state.user) {
    el.innerHTML = `<button id="signInBtn" class="btn google">${GOOGLE_G}<span>Sign in</span></button>`;
    $('#signInBtn').onclick = connect;
    note.textContent = 'Your portfolio is stored only in this browser. Sign in with Google to save it to your Google Drive and use it on any device.';
    return;
  }

  const dirty = readCache(state.user.email)?.dirty;
  const sync = {
    syncing: { icon: '<span class="spinner"></span>', label: 'Saving…', cls: 'muted', tap: false },
    saved: { icon: '✓', label: 'Saved', cls: 'muted', tap: false },
    error: { icon: '!', label: 'Sync failed — retry', cls: 'error', tap: true },
    offline: dirty
      ? { icon: '⟳', label: 'Not saved — tap to sync', cls: 'warn', tap: true }
      : { icon: '⟳', label: 'Tap to sync', cls: 'muted', tap: true },
  }[state.sync];
  const u = state.user;
  const avatar = u.picture
    ? `<img class="avatar" src="${esc(u.picture)}" alt="" referrerpolicy="no-referrer" />`
    : `<span class="avatar">${esc((u.name || '?')[0].toUpperCase())}</span>`;
  el.innerHTML = `
    <button id="syncBtn" class="sync-btn ${sync.cls}" ${sync.tap ? '' : 'disabled'}
      title="${esc(state.sync === 'error' ? state.syncError : sync.label)}" aria-label="${esc(sync.label)}">
      <span class="sync-icon">${sync.icon}</span><span class="sync-label">${esc(sync.label)}</span>
    </button>
    <details class="menu">
      <summary aria-label="Account">${avatar}</summary>
      <div class="menu-body">
        <div class="menu-name">${esc(u.name)}</div>
        <div class="muted menu-email">${esc(u.email)}</div>
        <button id="signOutBtn" class="btn small">Sign out</button>
      </div>
    </details>`;
  $('#syncBtn').onclick = connect;
  $('#signOutBtn').onclick = signOut;
  note.textContent = `Your portfolio is saved to your Google Drive (${u.email}).`;
}

// Must run directly in a click handler: it opens Google's sign-in popup.
function connect() {
  if (!Drive.ready()) { alert('Google sign-in is still loading — try again in a moment.'); return; }
  Drive.authorize({ hint: state.user?.email })
    .then(afterConnect)
    .catch((e) => {
      if (!e.cancelled) alert(e.message);
      state.sync = state.user ? 'offline' : state.sync;
      renderAccount();
    });
}

// After Google sign-in: reconcile this device's copy with the one in Drive.
async function afterConnect() {
  state.sync = 'syncing';
  renderAccount();
  try {
    const account = await Drive.profile();
    if (state.user && state.user.email !== account.email) await leaveAccount(); // switched accounts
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
        const copy = n && confirm(`Copy the ${n} transaction${n === 1 ? '' : 's'} saved in this browser to your Google account?`);
        cache = { ...(copy ? guest : { transactions: [], watchlist: [...DEFAULT_WATCHLIST] }), updatedAt: Date.now(), syncedAt: null, dirty: true };
      }
    } else if (cache.dirty) {
      if (remote && remote.updatedAt !== cache.syncedAt) {
        const keepLocal = confirm(
          'Your portfolio was changed on another device since this one last synced, and this device has unsaved changes too.\n\n' +
          'OK = keep this device\'s version\nCancel = use the version saved in Google Drive');
        if (!keepLocal) cache = fromRemote(remote);
      }
    } else if (remote) {
      cache = fromRemote(remote);
    }

    state.user = account;
    storageSet(ACCOUNT_KEY, account);
    storageSet(cacheKey(account.email), cache);
    applyPortfolio(cache);
    renderAll();
    if (cache.dirty) await pushToDrive(); else { state.sync = 'saved'; renderAccount(); }
    refreshQuotes();
  } catch (e) {
    state.sync = e.needsAuth ? 'offline' : 'error';
    state.syncError = e.message;
    renderAccount();
  }
}

async function leaveAccount() {
  if (state.user) storageSet(cacheKey(state.user.email), null); // don't leave data behind on shared devices
  storageSet(ACCOUNT_KEY, null);
  state.user = null;
}

async function signOut() {
  if (saveTimer) { clearTimeout(saveTimer); await pushToDrive(); }
  if (readCache(state.user.email)?.dirty &&
    !confirm('Some changes on this device haven\'t been saved to Google Drive yet and will be lost. Sign out anyway?')) return;
  await leaveAccount();
  Drive.signOut();
  state.sync = 'offline';
  applyPortfolio(readGuest());
  renderAccount();
  renderAll();
  refreshQuotes();
}

// Coming back to the tab: pick up changes made on another device.
async function pullFromDrive() {
  if (!state.user || !Drive.connected() || saveTimer || state.sync === 'syncing') return;
  const cache = readCache(state.user.email);
  if (!cache || cache.dirty) return;
  try {
    const remote = await Drive.read();
    if (remote && remote.updatedAt !== cache.syncedAt && state.user && !readCache(state.user.email)?.dirty) {
      storageSet(cacheKey(state.user.email), { ...normalize(remote), updatedAt: remote.updatedAt, syncedAt: remote.updatedAt, dirty: false });
      applyPortfolio(remote);
      renderAll();
    }
  } catch (e) {
    if (e.needsAuth) { state.sync = 'offline'; renderAccount(); }
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function boot() {
  setupTxForm();
  setupWatchForm();
  setupImportExport();
  setupChart();
  $('#refreshBtn').onclick = () => { refreshQuotes(); selectChart(state.chart.symbol); };

  let lastWidth = innerWidth;
  window.addEventListener('resize', () => {
    if (innerWidth === lastWidth) return; // ignore mobile URL-bar show/hide
    lastWidth = innerWidth;
    renderMarket(); drawChart();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refreshQuotes();
    pullFromDrive();
  });

  // Restore the signed-in account (if any) from this device's cache; the
  // Drive copy is fetched once the user taps "sync" (Google requires a tap).
  const account = GOOGLE_CLIENT_ID ? storageGet(ACCOUNT_KEY) : null;
  if (account?.email) {
    state.user = account;
    applyPortfolio(readCache(account.email) || {});
  } else {
    applyPortfolio(readGuest());
  }
  if (GOOGLE_CLIENT_ID) {
    Drive.load(GOOGLE_CLIENT_ID).catch((e) => { state.sync = 'error'; state.syncError = e.message; renderAccount(); });
  }

  renderAccount();
  renderAll();
  refreshQuotes();
  selectChart(state.chart.symbol);
  setInterval(() => { if (!document.hidden) refreshQuotes(); }, REFRESH_MS);

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
