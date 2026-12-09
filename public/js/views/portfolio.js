// Portfolio: value over time vs the S&P 500, allocation, holdings, dividends, transactions.
import { getHistory } from '../api.js';
import {
  esc, money, moneyCompact, moneyAxis, pct, shares as fmtShares, cls, changeHtml, date as fmtDate, today, ok,
} from '../format.js';
import { PriceChart, donutSvg, SERIES } from '../chart.js';
import {
  toDaily, unionDates, valueSeries, benchmarkSeries, periodReturn, dividendIncome, findOversell, toCSV, EPS,
} from '../portfolio.js';
import {
  state, on, positions, openPositions, ensureEvents, ensureProfiles, deleteTransaction, upsertTransaction, replaceAll, exportData, BENCHMARK,
} from '../store.js';
import { openTxDialog } from '../components.js';
import {
  toast, confirmDialog, alertDialog, settings, saveSettings,
} from '../ui.js';
import { link, logo, chip, emptyState } from './shared.js';

const RANGES = [['1d', '1D'], ['1mo', '1M'], ['3mo', '3M'], ['ytd', 'YTD'], ['1y', '1Y'], ['5y', '5Y'], ['all', 'All']];
const RANGE_LABEL = { '1d': 'Today', '1mo': 'Past month', '3mo': 'Past 3 months', ytd: 'Year to date', '1y': 'Past year', '5y': 'Past 5 years', all: 'All time' };
// History to fetch so daily closes reach back to `from`.
const COVER = [['1mo', 28], ['3mo', 88], ['6mo', 180], ['1y', 362], ['2y', 727], ['5y', 1822], ['10y', 3647]];
const COLS = [
  ['symbol', 'Symbol'], ['price', 'Price'], ['shares', 'Shares'], ['avg', 'Avg cost'], ['value', 'Value'],
  ['weight', 'Weight'], ['day', 'Today'], ['total', 'Total return'],
];

let range = '1y';
let allocBy = 'holding';

function startDate(r, first) {
  const d = new Date();
  if (r === 'all') return first;
  if (r === 'ytd') return `${d.getFullYear()}-01-01`;
  const months = { '1mo': 1, '3mo': 3, '1y': 12, '5y': 60 }[r];
  d.setMonth(d.getMonth() - months);
  const s = d.toLocaleDateString('en-CA');
  return s < first ? first : s;
}
function coverFor(from) {
  const days = (Date.now() - new Date(`${from}T00:00:00`).getTime()) / 86_400_000;
  const hit = COVER.find(([, n]) => days <= n);
  return hit ? [hit[0], '1d'] : ['max', '1wk'];
}

export function mount(root) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>Portfolio</h1><div class="page-sub muted" id="pfSub"></div></div>
      <div class="actions"><button class="btn primary" id="pfAdd">+ Add transaction</button></div>
    </div>
    <div id="pfBody"></div>`;
  root.querySelector('#pfAdd').onclick = () => openTxDialog();

  const body = root.querySelector('#pfBody');
  let chart = null, series = null, seriesKey = '';

  const layout = () => {
    body.innerHTML = `
      <section class="panel hero-panel">
        <div class="hero">
          <div>
            <div class="muted small" id="heroLabel">Total value</div>
            <div class="hero-num" id="heroValue">—</div>
            <div id="heroChange" class="hero-change"></div>
          </div>
          <label class="toggle"><input type="checkbox" id="benchToggle" ${settings.benchmark ? 'checked' : ''}/> <span>Compare with S&amp;P 500</span></label>
        </div>
        <div id="pfChart" class="chart-lg"></div>
        <div class="chart-foot">
          <div class="legend" id="pfLegend"></div>
          <div class="ranges" role="group" aria-label="Chart range">${RANGES.map(([k, l]) => `<button data-r="${k}" aria-pressed="${k === range}">${l}</button>`).join('')}</div>
        </div>
      </section>
      <div class="stats" id="pfStats"></div>
      <div class="cols pf-cols">
        <div class="col-main">
          <section class="panel">
            <div class="panel-head"><h2>Holdings</h2></div>
            <div class="table-wrap"><table class="data holdings-table" id="holdings"></table></div>
            <div id="closed"></div>
          </section>
          <section class="panel" id="txPanel">
            <div class="panel-head wrap">
              <h2>Transactions</h2>
              <div class="actions">
                <input id="txFilter" class="small-input" placeholder="Filter by symbol" aria-label="Filter transactions by symbol" autocapitalize="characters" />
                <details class="menu"><summary class="btn small">Export / import ▾</summary>
                  <div class="menu-body">
                    <button class="menu-item" id="exportCsv">Export CSV (spreadsheet)</button>
                    <button class="menu-item" id="exportJson">Export backup (JSON)</button>
                    <label class="menu-item">Import backup (JSON)<input id="importFile" type="file" accept="application/json,.json" hidden /></label>
                  </div>
                </details>
              </div>
            </div>
            <div class="table-wrap"><table class="data tx-table" id="txs"></table></div>
          </section>
        </div>
        <aside class="col-side">
          <section class="panel">
            <div class="panel-head"><h2>Allocation</h2>
              <div class="segmented small" id="allocTabs">${[['holding', 'Stock'], ['sector', 'Sector'], ['type', 'Type']].map(([k, l]) => `<button data-k="${k}">${l}</button>`).join('')}</div>
            </div>
            <div id="alloc" class="alloc"></div>
          </section>
          <section class="panel">
            <div class="panel-head"><h2>Dividends</h2><span class="muted small">Estimated</span></div>
            <div id="divs"></div>
          </section>
        </aside>
      </div>`;

    chart = new PriceChart(body.querySelector('#pfChart'), { onHover: hover });
    body.querySelectorAll('.ranges button').forEach((b) => b.onclick = () => {
      range = b.dataset.r;
      body.querySelectorAll('.ranges button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      loadSeries();
    });
    body.querySelector('#benchToggle').onchange = (e) => { saveSettings({ benchmark: e.target.checked }); drawSeries(); };
    body.querySelectorAll('#allocTabs button').forEach((b) => b.onclick = () => { allocBy = b.dataset.k; renderAlloc(); });
    body.querySelector('#txFilter').oninput = renderTxs;
    body.querySelector('#exportCsv').onclick = () => download(`transactions-${today()}.csv`, toCSV(state.transactions), 'text/csv');
    body.querySelector('#exportJson').onclick = () => download(`portfolio-${today()}.json`, JSON.stringify(exportData(), null, 2), 'application/json');
    body.querySelector('#importFile').onchange = importFile;
  };

  // ---- summary numbers ----
  const totals = () => {
    let value = 0, cost = 0, day = 0, missing = 0;
    const open = openPositions();
    for (const p of open) {
      const q = state.quotes[p.symbol];
      if (q?.price == null) { missing++; continue; }
      value += q.price * p.shares; cost += p.cost; day += (q.change || 0) * p.shares;
    }
    const realized = positions().reduce((s, p) => s + p.realized, 0);
    const divs = allDividends();
    const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    const annual = open.reduce((s, p) => s + (state.dividends[p.symbol] || []).filter(([d]) => d > yearAgo).reduce((a, [, amt]) => a + amt, 0) * p.shares, 0);
    return { value, cost, day, missing, realized, divTotal: divs.reduce((s, d) => s + d.amount, 0), annual, count: open.length };
  };
  const allDividends = () => [...new Set(state.transactions.map((t) => t.symbol))]
    .flatMap((s) => dividendIncome(state.transactions, s, state.dividends[s], state.splits[s]))
    .sort((a, b) => b.date.localeCompare(a.date));

  const renderHero = (t = totals()) => {
    if (chart?.hover != null && series) return;
    body.querySelector('#heroLabel').textContent = 'Total value';
    body.querySelector('#heroValue').textContent = money(t.value);
    const ret = series?.ret;
    const prev = t.value - t.day;
    body.querySelector('#heroChange').innerHTML =
      `<div>${changeHtml(t.day, prev ? (t.day / prev) * 100 : null, { money: true })} <span class="muted">Today</span></div>` +
      (ret && range !== '1d' ? `<div>${changeHtml(ret.gain, ret.percent, { money: true })} <span class="muted">${RANGE_LABEL[range]}</span></div>` : '');
  };

  const hover = (i) => {
    if (i == null || !series) return renderHero();
    const p = series.points[i];
    body.querySelector('#heroLabel').textContent = series.dateLabel(p.t);
    body.querySelector('#heroValue').textContent = money(p.c);
    const base = series.baseline;
    const r = base ? { gain: p.c - base, percent: ((p.c - base) / base) * 100 } : periodReturn(series.rows.slice(0, i + 1));
    const since = base ? 'since previous close' : `since ${series.dateLabel(series.points[0].t)}`;
    const bench = series.bench?.[i];
    body.querySelector('#heroChange').innerHTML = `<div>${changeHtml(r.gain, r.percent, { money: true })} <span class="muted">${esc(since)}</span></div>` +
      (settings.benchmark && ok(bench) ? `<div class="muted small">S&amp;P 500 with the same deposits: ${money(bench)}</div>` : '');
  };

  const renderStats = (t = totals()) => {
    const tile = (k, v, s = '') => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
    const unreal = t.value - t.cost;
    body.querySelector('#pfStats').innerHTML = [
      tile('Today', `<span class="${cls(t.day)}">${money(t.day, 'USD', { signed: true })}</span>`, changeHtml(null, t.value - t.day ? (t.day / (t.value - t.day)) * 100 : null)),
      tile('Total return', `<span class="${cls(unreal)}">${money(unreal, 'USD', { signed: true })}</span>`, changeHtml(null, t.cost ? (unreal / t.cost) * 100 : null)),
      tile('Cost basis', money(t.cost), `<span class="muted">${t.count} position${t.count === 1 ? '' : 's'}${t.missing ? ` · ${t.missing} without price` : ''}</span>`),
      tile('Realized gains', `<span class="${cls(t.realized)}">${money(t.realized, 'USD', { signed: true })}</span>`, '<span class="muted">From sales</span>'),
      tile('Dividends received', money(t.divTotal), `<span class="muted">Est. ${money(t.annual)} / year</span>`),
    ].join('');
    root.querySelector('#pfSub').textContent = t.value ? `${t.count} holding${t.count === 1 ? '' : 's'} · ${moneyCompact(t.value)}` : '';
  };

  // ---- holdings ----
  const renderHoldings = (t = totals()) => {
    const sort = settings.holdingsSort || 'value';
    const desc = settings.holdingsDesc !== false;
    const rows = openPositions().map((p) => {
      const q = state.quotes[p.symbol];
      const value = q?.price != null ? q.price * p.shares : null;
      return {
        p, q, value, avg: p.cost / p.shares,
        weight: value != null && t.value ? (value / t.value) * 100 : null,
        day: q?.change != null ? q.change * p.shares : null,
        total: value != null ? value - p.cost : null,
        totalPct: value != null && p.cost ? ((value - p.cost) / p.cost) * 100 : null,
      };
    });
    const key = {
      symbol: (r) => r.p.symbol, price: (r) => r.q?.changePercent ?? -1e9, shares: (r) => r.p.shares, avg: (r) => r.avg,
      value: (r) => r.value ?? -1e18, weight: (r) => r.weight ?? -1, day: (r) => r.day ?? -1e18, total: (r) => r.totalPct ?? -1e18,
    }[sort] || ((r) => r.value);
    rows.sort((a, b) => {
      const x = key(a), y = key(b);
      const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
      return desc ? -c : c;
    });
    const th = COLS.map(([k, l], i) => `<th class="${i ? 'num' : ''} ${['price', 'shares', 'avg', 'weight', 'day'].includes(k) ? 'hide-mobile' : ''}" aria-sort="${sort === k ? (desc ? 'descending' : 'ascending') : 'none'}">
      <button class="th-sort" data-k="${k}">${l}${sort === k ? (desc ? ' ↓' : ' ↑') : ''}</button></th>`).join('');
    body.querySelector('#holdings').innerHTML = rows.length ? `<thead><tr>${th}</tr></thead><tbody>${rows.map((r) => `
      <tr class="clickable" data-symbol="${esc(r.p.symbol)}">
        <td><a class="cell-link" href="${link(r.p.symbol)}">${logo(r.p.symbol)}<span><strong>${esc(r.p.symbol)}</strong><span class="sub">${esc(r.q?.name || '')}</span></span></a></td>
        <td class="num hide-mobile"><span>${money(r.q?.price, r.q?.currency)}</span><span class="sub">${chip(r.q?.changePercent)}</span></td>
        <td class="num hide-mobile">${fmtShares(r.p.shares)}</td>
        <td class="num hide-mobile">${money(r.avg)}</td>
        <td class="num"><strong>${money(r.value)}</strong><span class="sub show-mobile"><span class="${cls(r.q?.changePercent)}">${pct(r.q?.changePercent)}</span> today</span></td>
        <td class="num hide-mobile"><span class="weight"><i style="width:${Math.min(100, r.weight || 0).toFixed(1)}%"></i></span>${ok(r.weight) ? `${r.weight.toFixed(1)}%` : '—'}</td>
        <td class="num hide-mobile ${cls(r.day)}">${r.day != null ? money(r.day, 'USD', { signed: true }) : '—'}</td>
        <td class="num ${cls(r.total)}">${r.total != null ? money(r.total, 'USD', { signed: true }) : '—'}<span class="sub ${cls(r.total)}">${pct(r.totalPct)}</span></td>
      </tr>`).join('')}</tbody>` : '';
    body.querySelectorAll('#holdings .th-sort').forEach((b) => b.onclick = () => {
      const k = b.dataset.k;
      saveSettings(k === sort ? { holdingsDesc: !desc } : { holdingsSort: k, holdingsDesc: k !== 'symbol' });
      renderHoldings();
    });
    body.querySelectorAll('#holdings tbody tr').forEach((tr) => tr.onclick = (e) => {
      if (!e.target.closest('a')) location.hash = link(tr.dataset.symbol);
    });

    const closed = positions().filter((p) => p.shares <= EPS && p.sells > 0);
    body.querySelector('#closed').innerHTML = closed.length ? `<details class="closed"><summary>Closed positions (${closed.length})</summary>
      <ul class="plain-list">${closed.map((p) => `<li><a href="${link(p.symbol)}">${esc(p.symbol)}</a><span class="${cls(p.realized)}">${money(p.realized, 'USD', { signed: true })}</span></li>`).join('')}</ul></details>` : '';
  };

  // ---- allocation ----
  const renderAlloc = () => {
    body.querySelectorAll('#allocTabs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === allocBy)));
    const open = openPositions();
    if (allocBy !== 'holding') ensureProfiles(open.map((p) => p.symbol));
    const groups = new Map();
    for (const p of open) {
      const q = state.quotes[p.symbol];
      if (q?.price == null) continue;
      const prof = state.profiles[p.symbol];
      const typeName = { EQUITY: 'Stocks', ETF: 'ETFs', MUTUALFUND: 'Funds', CRYPTOCURRENCY: 'Crypto', FUTURE: 'Futures' }[prof?.type || q.type] || 'Other';
      const key = allocBy === 'holding' ? p.symbol
        : allocBy === 'type' ? typeName
          : prof ? (prof.sector || (prof.type === 'ETF' ? 'ETFs & funds' : 'Other')) : 'Loading…';
      groups.set(key, (groups.get(key) || 0) + q.price * p.shares);
    }
    let slices = [...groups].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
    // Seven colours, then everything else folds into "Other".
    if (slices.length > 8) {
      const rest = slices.slice(7).reduce((s, x) => s + x.value, 0);
      slices = [...slices.slice(0, 7), { label: 'Other', value: rest, other: true }];
    }
    slices.forEach((s, i) => { s.color = s.other || s.label === 'Other' ? '--other' : SERIES[i % SERIES.length]; });
    const total = slices.reduce((s, x) => s + x.value, 0);
    const box = body.querySelector('#alloc');
    if (!total) { box.innerHTML = emptyState('Nothing to show yet', 'Your allocation appears once you add holdings.'); return; }
    box.innerHTML = `<div class="donut-wrap">${donutSvg(slices, { size: 168, thickness: 24 })}
        <div class="donut-center"><strong>${slices.length}</strong><span class="muted small">${allocBy === 'holding' ? 'holdings' : allocBy === 'sector' ? 'sectors' : 'types'}</span></div></div>
      <ul class="legend-list">${slices.map((s) => `<li><i class="sw" style="background:var(${s.color})"></i>
        ${allocBy === 'holding' && !s.other ? `<a href="${link(s.label)}">${esc(s.label)}</a>` : `<span>${esc(s.label)}</span>`}
        <span class="num">${((s.value / total) * 100).toFixed(1)}%</span><span class="num muted">${moneyCompact(s.value)}</span></li>`).join('')}</ul>`;
  };

  // ---- dividends ----
  const renderDivs = (t = totals()) => {
    const list = allDividends();
    const year = String(new Date().getFullYear());
    const ytd = list.filter((d) => d.date.startsWith(year)).reduce((s, d) => s + d.amount, 0);
    body.querySelector('#divs').innerHTML = list.length ? `
      <div class="mini-stats"><div><span class="muted small">This year</span><strong>${money(ytd)}</strong></div>
        <div><span class="muted small">All time</span><strong>${money(t.divTotal)}</strong></div>
        <div><span class="muted small">Next 12 months</span><strong>${money(t.annual)}</strong></div></div>
      <ul class="plain-list">${list.slice(0, 8).map((d) => `<li><span><a href="${link(d.symbol)}"><strong>${esc(d.symbol)}</strong></a>
        <span class="sub">${fmtDate(d.date)} · ${fmtShares(+d.shares.toFixed(4))} × ${money(d.perShare)}</span></span><span class="num">${money(d.amount, 'USD', { amount: true })}</span></li>`).join('')}</ul>
      <p class="muted small">Based on ex-dividend dates and the shares you held. Taxes and reinvestment aren't included.</p>`
      : emptyState('No dividends yet', t.annual ? `Expected about ${money(t.annual)} over the next year.` : 'Dividends from your holdings will show up here.');
  };

  // ---- transactions ----
  const renderTxs = () => {
    const f = body.querySelector('#txFilter')?.value.trim().toUpperCase() || '';
    const list = state.transactions.filter((t) => !f || t.symbol.includes(f)).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    body.querySelector('#txs').innerHTML = list.length ? `<thead><tr><th>Date</th><th>Symbol</th><th class="hide-mobile">Type</th>
      <th class="num hide-mobile">Shares</th><th class="num hide-mobile">Price</th><th class="num">Total</th><th></th></tr></thead><tbody>${list.map((t) => {
      const total = t.shares * t.price + (t.type === 'buy' ? 1 : -1) * (t.fees || 0);
      return `<tr>
        <td class="nowrap">${fmtDate(t.date)}</td>
        <td><a href="${link(t.symbol)}"><strong>${esc(t.symbol)}</strong></a>
          <span class="sub"><span class="show-mobile-inline"><span class="tag ${t.type}">${t.type === 'buy' ? 'Buy' : 'Sell'}</span> ${fmtShares(t.shares)} @ ${money(t.price)}</span>${t.note ? `<span class="note"> ${esc(t.note)}</span>` : ''}</span></td>
        <td class="hide-mobile"><span class="tag ${t.type}">${t.type === 'buy' ? 'Buy' : 'Sell'}</span></td>
        <td class="num hide-mobile">${fmtShares(t.shares)}</td>
        <td class="num hide-mobile">${money(t.price)}${t.fees ? `<span class="sub">+ ${money(t.fees)} fees</span>` : ''}</td>
        <td class="num">${money(total)}</td>
        <td class="row-actions"><button class="icon-btn" data-edit="${t.id}" aria-label="Edit transaction">✎</button>
          <button class="icon-btn danger" data-del="${t.id}" aria-label="Delete transaction">✕</button></td>
      </tr>`;
    }).join('')}</tbody>` : `<tbody><tr><td>${emptyState(f ? 'No matches' : 'No transactions yet', f ? 'Try another symbol.' : 'Add a purchase to start tracking.')}</td></tr></tbody>`;
    body.querySelectorAll('#txs [data-edit]').forEach((b) => b.onclick = () => {
      openTxDialog({ tx: state.transactions.find((t) => t.id === Number(b.dataset.edit)) });
    });
    body.querySelectorAll('#txs [data-del]').forEach((b) => b.onclick = async () => {
      const id = Number(b.dataset.del);
      const t = state.transactions.find((x) => x.id === id);
      const bad = findOversell(state.transactions.filter((x) => x.id !== id), state.splits);
      if (bad) {
        alertDialog('Can\'t delete this purchase', `Later sales of ${bad.symbol} depend on it. Delete or edit those sales first.`);
        return;
      }
      if (!await confirmDialog({ title: 'Delete transaction?', message: `${t.type === 'buy' ? 'Buy' : 'Sell'} ${fmtShares(t.shares)} ${t.symbol} on ${fmtDate(t.date)}`, ok: 'Delete', danger: true })) return;
      deleteTransaction(id);
      toast('Transaction deleted', { action: { label: 'Undo', run: () => upsertTransaction(t) } });
    });
  };

  async function importFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.transactions)) throw new Error('missing "transactions" array');
      if (!await confirmDialog({ title: 'Replace your data?', message: `Replace your current portfolio with ${data.transactions.length} imported transactions?`, ok: 'Replace', danger: true })) return;
      replaceAll(data);
      toast('Import complete', { type: 'success' });
    } catch (err) {
      alertDialog('Import failed', err.message);
    } finally {
      e.target.value = '';
    }
  }

  // ---- value over time ----
  async function loadSeries() {
    const txs = state.transactions;
    if (!txs.length || !chart) return;
    const key = `${range}|${txs.length}|${txs.reduce((s, t) => s + t.id + t.shares + t.price, 0)}|${Object.keys(state.splits).length}`;
    if (key === seriesKey && series) { drawSeries(); return; }
    seriesKey = key;
    chart.setMessage('Loading…');
    try {
      series = range === '1d' ? await intradaySeries() : await dailySeries();
      if (seriesKey !== key) return;
      drawSeries();
    } catch (e) {
      if (seriesKey === key) { series = null; chart.setMessage('Couldn\'t load price history'); renderHero(); }
    }
  }

  async function dailySeries() {
    const txs = state.transactions;
    const first = txs.reduce((m, t) => (t.date < m ? t.date : m), today());
    const from = startDate(range, first);
    const [r, interval] = coverFor(from < first ? first : from);
    // Every symbol you have ever traded, plus the benchmark.
    const symbols = [...new Set(txs.map((t) => t.symbol))];
    const hist = await Promise.all([...symbols, BENCHMARK].map((s) => getHistory(s, r, interval).catch(() => null)));
    const daily = {};
    symbols.forEach((s, i) => { if (hist[i]) daily[s] = toDaily(hist[i].points, hist[i].gmtoffset); });
    const benchHist = hist[hist.length - 1];
    const bench = benchHist ? toDaily(benchHist.points, benchHist.gmtoffset) : [];
    let dates = unionDates([bench, ...Object.values(daily)], from);
    if (!dates.length) dates = [today()];
    const rows = valueSeries(txs, daily, state.splits, dates);
    // Skip leading days before anything was owned.
    const startIdx = Math.max(0, rows.findIndex((x) => x.value > EPS || x.invested > EPS));
    const kept = rows.slice(startIdx);
    const keptDates = dates.slice(startIdx);
    const benchVals = benchmarkSeries(txs, bench, state.splits, keptDates, kept[0]?.value || 0);
    const t = (d) => new Date(`${d}T12:00:00`).getTime();
    return {
      rows: kept,
      points: kept.map((x) => ({ t: t(x.date), c: x.value })),
      bench: benchVals,
      ret: periodReturn(kept),
      dateLabel: (ms) => fmtDate(ms),
      fmtX: (ms) => new Date(ms).toLocaleDateString(undefined, range === '1mo' || range === '3mo' ? { month: 'short', day: 'numeric' } : { month: 'short', year: '2-digit' }),
      baseline: null,
    };
  }

  async function intradaySeries() {
    const open = openPositions();
    const hist = await Promise.all(open.map((p) => getHistory(p.symbol, '1d').catch(() => null)));
    const times = [...new Set(hist.flatMap((h) => (h?.points || []).filter((p) => !h.regular || (p[0] >= h.regular.start && p[0] < h.regular.end)).map((p) => p[0])))].sort((a, b) => a - b);
    const last = {};
    const idx = {};
    let prevValue = 0;
    open.forEach((p, i) => { const pc = hist[i]?.previousClose ?? state.quotes[p.symbol]?.previousClose; if (pc) { prevValue += pc * p.shares; last[p.symbol] = pc; } });
    const points = times.map((tm) => {
      let v = 0;
      open.forEach((p, i) => {
        const pts = hist[i]?.points || [];
        let k = idx[p.symbol] || 0;
        while (k < pts.length && pts[k][0] <= tm) last[p.symbol] = pts[k++][4];
        idx[p.symbol] = k;
        v += (last[p.symbol] ?? 0) * p.shares;
      });
      return { t: tm, c: v };
    });
    return {
      rows: points.map((p) => ({ value: p.c, invested: 0 })),
      points,
      bench: null,
      ret: null,
      baseline: prevValue || null,
      dateLabel: (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      fmtX: (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
    };
  }

  function drawSeries() {
    if (!series || !chart) return;
    const showBench = settings.benchmark && series.bench?.some(ok);
    chart.set({
      points: series.points,
      type: 'line',
      baseline: series.baseline,
      overlays: showBench ? [{ label: 'S&P 500', color: '--s2', values: series.bench, dash: [5, 4], fmt: (v) => money(v) }] : [],
      fmtY: (v) => moneyAxis(v),
      fmtX: series.fmtX,
      fmtDate: series.dateLabel,
      fmtTip: (i) => `<div class="muted">${esc(series.dateLabel(series.points[i].t))}</div><b>${money(series.points[i].c)}</b>` +
        (showBench && ok(series.bench[i]) ? `<div class="tip-row"><i class="sw" style="background:var(--s2)"></i>S&amp;P 500 <b>${money(series.bench[i])}</b></div>` : ''),
      label: `Portfolio value, ${RANGE_LABEL[range]}`,
    });
    const up = series.points.length > 1 && series.points[series.points.length - 1].c >= (series.baseline ?? series.points[0].c);
    body.querySelector('#pfLegend').innerHTML = showBench
      ? `<span><i class="sw line" style="background:var(${up ? '--up' : '--down'})"></i>Your portfolio</span><span><i class="sw line dashed" style="--c:var(--s2)"></i>S&amp;P 500, same deposits</span>`
      : '';
    renderHero();
  }

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---- wiring ----
  const renderAll = () => {
    if (!state.transactions.length) {
      chart?.destroy(); chart = null; series = null; seriesKey = '';
      root.querySelector('#pfSub').textContent = '';
      body.innerHTML = `<section class="panel">${emptyState('Start tracking your portfolio',
        'Log your purchases and sales to see your total value, daily and all-time returns, allocation, dividends and how you compare with the S&P 500.',
        `<div class="actions center"><button class="btn primary" id="emptyAdd">Add your first transaction</button>
         <label class="btn">Import backup<input id="emptyImport" type="file" accept="application/json,.json" hidden /></label></div>`)}</section>`;
      body.querySelector('#emptyAdd').onclick = () => openTxDialog();
      body.querySelector('#emptyImport').onchange = importFile;
      return;
    }
    if (!chart) layout();
    const t = totals();
    renderHero(t); renderStats(t); renderHoldings(t); renderAlloc(); renderDivs(t); renderTxs();
    loadSeries();
  };
  const onQuotes = () => {
    if (!chart) return renderAll();
    const t = totals();
    renderHero(t); renderStats(t); renderHoldings(t); renderAlloc();
    if (range === '1d') { seriesKey = ''; loadSeries(); }
  };

  renderAll();
  ensureEvents();
  const offs = [
    on('quotes', onQuotes),
    on('portfolio', renderAll),
    on('profiles', () => chart && renderAlloc()),
  ];
  return { destroy() { offs.forEach((f) => f()); chart?.destroy(); } };
}

export const title = 'Portfolio';
