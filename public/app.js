'use strict';

// ---------------------------------------------------------------------------
// Config & state
// ---------------------------------------------------------------------------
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
const STORE_KEY = 'stockapp.v1';

const state = {
  transactions: [], // {id, symbol, type: 'buy'|'sell', shares, price, fees, date}
  watchlist: ['AAPL', 'MSFT', 'NVDA'],
  quotes: {},       // symbol -> quote
  chart: { symbol: '^GSPC', range: '1mo', data: null },
  googleClientId: null, // set when the server has Google sign-in configured
  user: null,           // signed-in user, or null for a guest
  sync: 'idle',         // 'idle' | 'saving' | 'saved' | 'error'
  syncError: '',
};
const DEFAULT_WATCHLIST = ['AAPL', 'MSFT', 'NVDA'];

// Guests keep their portfolio in localStorage; signed-in users on the server.
function readLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return {
      transactions: Array.isArray(saved?.transactions) ? saved.transactions : [],
      watchlist: Array.isArray(saved?.watchlist) ? saved.watchlist : [...DEFAULT_WATCHLIST],
    };
  } catch {
    return { transactions: [], watchlist: [...DEFAULT_WATCHLIST] };
  }
}
function applyPortfolio(p) {
  state.transactions = p.transactions;
  state.watchlist = p.watchlist;
}
function load() {
  applyPortfolio(readLocal());
}

let saveTimer = null;
function save() {
  if (state.sessionExpired) return; // will be pushed after the user signs back in
  if (state.user) {
    clearTimeout(saveTimer);
    state.sync = 'saving';
    renderAccount();
    saveTimer = setTimeout(saveToServer, 400);
    return;
  }
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      transactions: state.transactions, watchlist: state.watchlist,
    }));
  } catch { /* ignore */ }
}
async function saveToServer() {
  saveTimer = null;
  try {
    await api('/api/portfolio', {
      method: 'PUT',
      body: { transactions: state.transactions, watchlist: state.watchlist },
    });
    if (!saveTimer) state.sync = 'saved';
  } catch (e) {
    state.sync = 'error';
    state.syncError = e.status === 401 ? 'Session expired — sign in again to save' : `Save failed: ${e.message}`;
    if (e.status === 401) {
      // Keep the unsaved edits in memory (not in guest storage) until they sign in again.
      state.sessionExpired = true;
      state.user = null;
    }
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
function shares(n) {
  return n.toLocaleString(undefined, { maximumFractionDigits: 6 });
}
function pct(n) {
  if (n == null || !isFinite(n)) return '—';
  return `${sign(n)}${n.toFixed(2)}%`;
}
function compact(n) {
  if (n == null) return '—';
  return Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 }).format(n);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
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
// Data fetching
// ---------------------------------------------------------------------------
function allSymbols() {
  const held = computePositions().filter((p) => p.shares > 1e-9).map((p) => p.symbol);
  return [...new Set([...MARKET.map((m) => m.symbol), ...held, ...state.watchlist])];
}

async function refreshQuotes() {
  const status = $('#status');
  status.textContent = 'Updating…';
  try {
    const { quotes } = await api(`/api/quotes?symbols=${encodeURIComponent(allSymbols().join(','))}`);
    let errors = 0;
    for (const q of quotes) {
      if (q.error) { errors++; continue; }
      state.quotes[q.symbol] = q;
    }
    status.textContent = `Updated ${new Date().toLocaleTimeString()}` + (errors ? ` · ${errors} symbol(s) failed` : '');
    status.className = errors ? 'error' : 'muted';
  } catch (e) {
    status.textContent = `Couldn't load quotes: ${e.message}`;
    status.className = 'error';
  }
  renderAll();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function drawSpark(canvas, values, up) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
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
    return `<div class="card" data-symbol="${esc(m.symbol)}">
      <div class="label">${esc(m.label)}</div>
      <div class="price">${price}</div>
      <div class="chg ${cls(q?.change)}">${q ? `${sign(q.change)}${num(q.change)} (${pct(q.changePercent)})` : '&nbsp;'}</div>
      <canvas></canvas>
    </div>`;
  }).join('');
  el.querySelectorAll('.card').forEach((card) => {
    const q = state.quotes[card.dataset.symbol];
    drawSpark(card.querySelector('canvas'), q?.spark, (q?.change ?? 0) >= 0);
    card.onclick = () => selectChart(card.dataset.symbol);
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
    return `<tr class="clickable" data-symbol="${esc(p.symbol)}">
      <td><strong>${esc(p.symbol)}</strong><span class="sub">${esc(q?.name || '')}</span></td>
      <td class="num">${shares(p.shares)}</td>
      <td class="num">${money(avg)}</td>
      <td class="num">${money(price, q?.currency)}</td>
      <td class="num ${cls(q?.change)}">${pct(q?.changePercent)}<span class="sub">${dayChg != null ? sign(dayChg) + money(dayChg) : ''}</span></td>
      <td class="num">${money(mv)}</td>
      <td class="num ${cls(pl)}">${pl != null ? sign(pl) + money(pl) : '—'}<span class="sub">${pct(plPct)}</span></td>
    </tr>`;
  });
  $('#holdings tbody').innerHTML = rows.join('');
  $('#holdingsEmpty').hidden = open.length > 0;
  $('#holdings tbody').querySelectorAll('tr').forEach((tr) => { tr.onclick = () => selectChart(tr.dataset.symbol); });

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
      <div class="s muted">Realized P/L: <span class="${cls(realized)}">${sign(realized)}${money(realized)}</span></div></div>`;
}

function renderTransactions() {
  const list = [...state.transactions].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  $('#transactions tbody').innerHTML = list.map((t) => {
    const total = t.shares * t.price + (t.type === 'buy' ? 1 : -1) * (t.fees || 0);
    return `<tr>
      <td>${esc(t.date)}</td>
      <td class="${t.type === 'buy' ? 'up' : 'down'}">${t.type === 'buy' ? 'Buy' : 'Sell'}</td>
      <td><strong>${esc(t.symbol)}</strong></td>
      <td class="num">${shares(t.shares)}</td>
      <td class="num">${money(t.price)}</td>
      <td class="num">${money(t.fees || 0)}</td>
      <td class="num">${money(total)}</td>
      <td class="num"><button class="icon-btn" data-del="${t.id}" title="Delete">✕</button></td>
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
      <div><strong>${esc(s)}</strong><span class="sub muted" style="display:block;font-size:12px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(q?.name || '')}</span></div>
      <div class="w-price">${money(q?.price, q?.currency)}<small class="${cls(q?.change)}">${pct(q?.changePercent)}</small></div>
      <button class="icon-btn" data-rm="${esc(s)}" title="Remove">✕</button>
    </li>`;
  }).join('') || '<p class="empty">Watchlist is empty.</p>';
  $('#watchlist').querySelectorAll('li').forEach((li) => {
    li.onclick = (e) => {
      if (e.target.dataset.rm) {
        state.watchlist = state.watchlist.filter((x) => x !== e.target.dataset.rm);
        save(); renderWatchlist();
        return;
      }
      selectChart(li.dataset.symbol);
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
    parts.push(`<span class="${cls(ch)}">${sign(ch)}${num(ch)} (${pct((ch / first) * 100)}) over range</span>`);
  }
  if (q) {
    parts.push(`Day ${num(q.dayLow)} – ${num(q.dayHigh)}`);
    parts.push(`52w ${num(q.fiftyTwoWeekLow)} – ${num(q.fiftyTwoWeekHigh)}`);
    if (q.volume) parts.push(`Vol ${compact(q.volume)}`);
  }
  $('#chartInfo').innerHTML = parts.join(' <span class="muted">·</span> ');
}

async function selectChart(symbol, range = state.chart.range) {
  state.chart = { symbol, range, data: null };
  document.querySelectorAll('#ranges button').forEach((b) => b.classList.toggle('active', b.dataset.range === range));
  renderChartInfo();
  drawChart();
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
    ctx.fillText(state.chart.error ? `Couldn't load chart: ${state.chart.error}` : 'Loading…', w / 2, h / 2);
    $('#tooltip').hidden = true;
    return;
  }

  const pad = { l: 8, r: 58, t: 10, b: 22 };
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
    ctx.fillText(num(v), w - pad.r + 6, y + 4);
  }
  // x labels
  const intraday = state.chart.range === '1d' || state.chart.range === '5d';
  const fmt = (t) => new Date(t).toLocaleString(undefined, intraday
    ? (state.chart.range === '1d' ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric' })
    : (state.chart.range === '5y' ? { year: 'numeric', month: 'short' } : { month: 'short', day: 'numeric' }));
  ctx.textAlign = 'center';
  const ticks = Math.max(2, Math.min(6, Math.floor(w / 110)));
  for (let i = 0; i < ticks; i++) {
    const idx = Math.round((i / (ticks - 1)) * (pts.length - 1));
    ctx.fillText(fmt(pts[idx][0]), Math.min(Math.max(X(idx), 30), w - pad.r - 20), h - 6);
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

  // hover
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
  tip.style.top = `${Math.max(y - 36, 0)}px`;
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------
function setupTxForm() {
  const form = $('#txForm'), input = $('#txSymbol'), list = $('#suggestions'), err = $('#txError');
  $('#txDate').value = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD local
  let timer, active = -1, items = [];

  const hide = () => { list.hidden = true; active = -1; };
  const pick = (s) => {
    input.value = s.symbol; hide();
    api(`/api/quotes?symbols=${encodeURIComponent(s.symbol)}`).then(({ quotes }) => {
      const q = quotes[0];
      if (q && !q.error) {
        state.quotes[q.symbol] = q;
        if (!$('#txPrice').value) $('#txPrice').value = q.price.toFixed(2);
      }
    }).catch(() => {});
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
      list.querySelectorAll('li').forEach((li) => li.onmousedown = (e) => { e.preventDefault(); pick(items[li.dataset.i]); });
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
  input.addEventListener('blur', () => setTimeout(hide, 100));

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
    if (!/^[A-Z0-9.^=\-]{1,20}$/.test(t.symbol)) return fail('Enter a valid ticker symbol.');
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
    $('#txDate').value = new Date().toLocaleDateString('en-CA');
    $('#txFees').value = 0;
    renderAll();
    if (!state.quotes[t.symbol]) refreshQuotes();
  });
}

function setupWatchForm() {
  $('#watchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const s = $('#watchSymbol').value.trim().toUpperCase();
    if (!/^[A-Z0-9.^=\-]{1,20}$/.test(s) || state.watchlist.includes(s)) return;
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
    a.download = `portfolio-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('#importFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.transactions)) throw new Error('missing "transactions" array');
      if (!confirm(`Replace current data with ${data.transactions.length} imported transactions?`)) return;
      state.transactions = data.transactions;
      if (Array.isArray(data.watchlist)) state.watchlist = data.watchlist;
      save(); refreshQuotes();
    } catch (err) {
      alert(`Import failed: ${err.message}`);
    } finally {
      e.target.value = '';
    }
  };
}

// ---------------------------------------------------------------------------
// Google sign-in
// ---------------------------------------------------------------------------
function renderAccount() {
  const el = $('#account');
  $('#storageNote').textContent = state.user
    ? `Your portfolio is saved to your Google account (${state.user.email}).`
    : 'Your portfolio is stored only in this browser (use Export to back it up)'
      + (state.googleClientId ? ' — sign in with Google to save it to your account.' : '.');
  if (!state.googleClientId) { el.innerHTML = ''; return; }

  if (state.user) {
    const sync = {
      saving: '<span class="sync muted">Saving…</span>',
      saved: '<span class="sync muted">✓ Saved</span>',
      error: `<span class="sync error">${esc(state.syncError)}</span>`,
    }[state.sync] || '';
    const u = state.user;
    const avatar = u.picture
      ? `<img class="avatar" src="${esc(u.picture)}" alt="" referrerpolicy="no-referrer" />`
      : `<span class="avatar"></span>`;
    el.innerHTML = `${sync}<div class="who" title="${esc(u.email)}">${avatar}<span class="name">${esc(u.name)}</span></div>
      <button id="signOutBtn" class="btn ghost small">Sign out</button>`;
    $('#signOutBtn').onclick = signOut;
  } else {
    el.innerHTML = (state.sync === 'error' ? `<span class="sync error">${esc(state.syncError)}</span>` : '')
      + '<div id="gsiButton"></div>';
    renderGoogleButton();
  }
}

function renderGoogleButton() {
  const el = document.getElementById('gsiButton');
  if (!el || !window.google?.accounts?.id) return;
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  google.accounts.id.renderButton(el, {
    theme: dark ? 'filled_black' : 'outline', size: 'medium', text: 'signin_with', shape: 'pill',
  });
}

function loadGoogleScript() {
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.async = true;
  s.onload = () => {
    google.accounts.id.initialize({ client_id: state.googleClientId, callback: onGoogleCredential });
    renderGoogleButton();
  };
  s.onerror = () => {
    state.sync = 'error';
    state.syncError = "Couldn't load Google sign-in";
    renderAccount();
  };
  document.head.appendChild(s);
}

async function onGoogleCredential({ credential }) {
  try {
    const { user } = await api('/api/auth/google', { method: 'POST', body: { credential } });
    await enterAccount(user);
    renderAll();
    refreshQuotes();
  } catch (e) {
    alert(`Sign-in failed: ${e.message}`);
  }
}

// Switch the app over to the signed-in user's saved portfolio.
async function enterAccount(user) {
  const { portfolio } = await api('/api/portfolio');
  const resumeUnsaved = state.sessionExpired && state.lastUserId === user.id;
  state.sessionExpired = false;
  state.user = user;
  state.lastUserId = user.id;
  state.sync = 'idle';

  if (resumeUnsaved) {
    save(); // push edits made after the session expired
  } else if (portfolio) {
    applyPortfolio({
      transactions: portfolio.transactions || [],
      watchlist: portfolio.watchlist || [...DEFAULT_WATCHLIST],
    });
  } else {
    // First sign-in: offer to move this browser's guest portfolio into the account.
    const local = readLocal();
    const n = local.transactions.length;
    if (n && confirm(`Copy the ${n} transaction${n === 1 ? '' : 's'} saved in this browser to your account?`)) {
      applyPortfolio(local);
      save();
    } else {
      applyPortfolio({ transactions: [], watchlist: [...DEFAULT_WATCHLIST] });
    }
  }
  renderAccount();
}

async function signOut() {
  if (saveTimer) { clearTimeout(saveTimer); await saveToServer(); }
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  window.google?.accounts?.id?.disableAutoSelect();
  state.user = null;
  state.sync = 'idle';
  state.sessionExpired = false;
  load();
  renderAccount();
  renderAll();
  refreshQuotes();
}

// Pick up changes made on another device when coming back to this tab.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !state.user || saveTimer || state.sync === 'saving') return;
  try {
    const { portfolio } = await api('/api/portfolio');
    if (portfolio && state.user && !saveTimer) {
      applyPortfolio({ transactions: portfolio.transactions || [], watchlist: portfolio.watchlist || [] });
      renderAll();
    }
  } catch { /* offline or signed out — keep what we have */ }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  setupTxForm();
  setupWatchForm();
  setupImportExport();
  $('#refreshBtn').onclick = () => { refreshQuotes(); selectChart(state.chart.symbol); };
  document.querySelectorAll('#ranges button').forEach((b) => b.onclick = () => selectChart(state.chart.symbol, b.dataset.range));
  const chartCanvas = $('#chart');
  chartCanvas.addEventListener('mousemove', (e) => drawChart(e.offsetX));
  chartCanvas.addEventListener('mouseleave', () => drawChart());
  window.addEventListener('resize', () => { renderMarket(); drawChart(); });

  try {
    const [{ googleClientId }, { user }] = await Promise.all([api('/api/config'), api('/api/me')]);
    state.googleClientId = googleClientId;
    if (user) await enterAccount(user); else load();
    if (googleClientId) loadGoogleScript();
  } catch {
    load(); // server without account support, or offline: guest mode
  }
  renderAccount();
  renderAll();
  refreshQuotes();
  selectChart(state.chart.symbol);
  setInterval(() => { if (!document.hidden) refreshQuotes(); }, REFRESH_MS);
}

boot();
