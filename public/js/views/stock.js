// Stock detail: chart, key stats, analysts, earnings, profile, your position, news.
import { api, getHistory, getSummary, getNews } from '../api.js';
import {
  esc, money, moneyCompact, num, pct, ratio, compact, cls, changeHtml, date as fmtDate, shares as fmtShares, ok, sign, price as fmtPrice,
} from '../format.js';
import { PriceChart, barsSvg, rangeBar } from '../chart.js';
import { sma, dividendIncome } from '../portfolio.js';
import {
  state, on, setViewSymbols, positions, openPositions, inWatchlist, toggleWatch, refreshQuotes, BENCHMARK,
} from '../store.js';
import { openTxDialog, openAlertDialog } from '../components.js';
import { toast, settings, saveSettings } from '../ui.js';
import { link, logo, newsItem, statusPill, emptyState, displayName } from './shared.js';

const RANGES = [['1d', '1D'], ['5d', '5D'], ['1mo', '1M'], ['3mo', '3M'], ['6mo', '6M'], ['ytd', 'YTD'], ['1y', '1Y'], ['5y', '5Y'], ['max', 'Max']];
const RANGE_LABEL = { '1d': 'Today', '5d': 'Past 5 days', '1mo': 'Past month', '3mo': 'Past 3 months', '6mo': 'Past 6 months', ytd: 'Year to date', '1y': 'Past year', '5y': 'Past 5 years', max: 'All time' };
const DAILY = new Set(['1mo', '3mo', '6mo', 'ytd', '1y']);
const RATING = { strong_buy: 'Strong buy', buy: 'Buy', hold: 'Hold', underperform: 'Underperform', sell: 'Sell', strong_sell: 'Strong sell' };

let range = '1d';

export function mount(root, { symbol }) {
  const sym = decodeURIComponent(symbol || '').toUpperCase();
  setViewSymbols([sym]);
  const q0 = state.quotes[sym];
  root.innerHTML = `
    <div class="stock-head">
      <div class="stock-title">
        ${logo(sym, 'lg')}
        <div><h1 id="stName">${esc(q0?.name || sym)}</h1>
          <div class="page-sub"><strong>${esc(sym)}</strong> <span class="muted" id="stExch">${esc(q0?.exchange || '')}</span> <span id="stStatus"></span></div></div>
      </div>
      <div class="actions stock-actions">
        <button class="btn" id="stWatch"></button>
        <button class="btn" id="stAlert" aria-label="Price alert">🔔 <span class="btn-label">Alert</span></button>
        <button class="btn buy" id="stBuy">Buy</button>
        <button class="btn sell" id="stSell" hidden>Sell</button>
      </div>
    </div>
    <div class="cols stock-cols">
      <div class="col-main">
        <section class="panel hero-panel" id="chartPanel">
          <div class="hero">
            <div>
              <div class="muted small" id="heroLabel">&nbsp;</div>
              <div class="hero-num" id="heroPrice">—</div>
              <div class="hero-change" id="heroChange"></div>
              <div class="small" id="heroExt"></div>
            </div>
          </div>
          <div id="stChart" class="chart-lg"></div>
          <div class="chart-foot">
            <div class="ranges" role="group" aria-label="Chart range">${RANGES.map(([k, l]) => `<button data-r="${k}" aria-pressed="${k === range}">${l}</button>`).join('')}</div>
            <div class="chart-tools">
              <div class="segmented small" id="typeSeg" role="group" aria-label="Chart type">
                <button data-t="line">Line</button><button data-t="candle">Candles</button></div>
              <details class="menu"><summary class="btn small">Indicators ▾</summary>
                <div class="menu-body">
                  <label class="check"><input type="checkbox" data-opt="volume"/> Volume</label>
                  <label class="check" data-daily><input type="checkbox" data-opt="sma50"/> 50-day average</label>
                  <label class="check" data-daily><input type="checkbox" data-opt="sma200"/> 200-day average</label>
                  <label class="check" data-cmp><input type="checkbox" data-opt="compare"/> Compare with S&amp;P 500</label>
                </div></details>
            </div>
          </div>
          <div class="legend" id="stLegend"></div>
        </section>
        <section class="panel"><div class="panel-head"><h2>Key statistics</h2></div><div id="stats"><div class="sk-block"></div></div></section>
        <section class="panel" id="analystPanel" hidden><div class="panel-head"><h2>Analyst ratings</h2><span class="muted small" id="analystCount"></span></div><div id="analyst"></div></section>
        <section class="panel" id="earnPanel" hidden><div class="panel-head"><h2>Earnings &amp; financials</h2>
          <div class="segmented small" id="finSeg"><button data-f="yearly" aria-pressed="true">Annual</button><button data-f="quarterly">Quarterly</button></div></div>
          <div class="earn-grid"><div id="eps"></div><div id="fin"></div></div></section>
        <section class="panel" id="etfPanel" hidden><div class="panel-head"><h2>Fund holdings</h2></div><div class="earn-grid" id="etf"></div></section>
        <section class="panel" id="aboutPanel" hidden><div class="panel-head"><h2>About</h2></div><div id="about"></div></section>
      </div>
      <aside class="col-side">
        <section class="panel" id="posPanel" hidden></section>
        <section class="panel" id="eventsPanel" hidden><div class="panel-head"><h2>Upcoming</h2></div><div id="events"></div></section>
        <section class="panel"><div class="panel-head"><h2>News</h2></div><div id="stNews" class="news-list"><div class="sk-block"></div></div></section>
      </aside>
    </div>`;

  const $ = (s) => root.querySelector(s);
  let hist = null, cmp = null, longDaily = null, summary = null, destroyed = false;
  const chart = new PriceChart($('#stChart'), { onHover: (i) => renderHero(i) });

  // ---- header ----
  const renderHead = () => {
    const q = state.quotes[sym];
    if (q) {
      $('#stName').textContent = q.name || sym;
      $('#stExch').textContent = [q.exchange, q.currency !== 'USD' ? q.currency : ''].filter(Boolean).join(' · ');
      document.title = `${sym} ${fmtPrice(q.price)} · ${q.name}`;
    }
    $('#stStatus').innerHTML = statusPill();
    const w = inWatchlist(sym);
    $('#stWatch').innerHTML = `${w ? '★' : '☆'} <span class="btn-label">${w ? 'Watching' : 'Watch'}</span>`;
    $('#stWatch').classList.toggle('on', w);
    $('#stWatch').setAttribute('aria-pressed', String(w));
    $('#stSell').hidden = !openPositions().some((p) => p.symbol === sym);
  };
  $('#stWatch').onclick = () => { const w = toggleWatch(sym); toast(w ? `Added ${sym} to your watchlist` : `Removed ${sym} from your watchlist`); renderHead(); };
  $('#stAlert').onclick = () => openAlertDialog(sym);
  $('#stBuy').onclick = () => openTxDialog({ symbol: sym, type: 'buy' });
  $('#stSell').onclick = () => openTxDialog({ symbol: sym, type: 'sell' });

  const fmtP = (v) => (sym === '^TNX' ? `${num(v)}%` : sym.startsWith('^') ? fmtPrice(v) : money(v, state.quotes[sym]?.currency || hist?.currency));

  function renderHero(i) {
    const q = state.quotes[sym];
    const pts = hist?.points;
    const pctMode = settings.compare && cmp && range !== '1d';
    if (i != null && pts?.[i]) {
      const p = pts[i];
      const base = range === '1d' ? hist.previousClose ?? pts[0].c : pts[0].c;
      const val = hist.raw[i];
      $('#heroLabel').textContent = hist.dateLabel(p.t);
      $('#heroPrice').textContent = fmtP(val);
      $('#heroChange').innerHTML = `${changeHtml(val - base, base ? ((val - base) / base) * 100 : null)} <span class="muted">since ${range === '1d' ? 'previous close' : esc(hist.dateLabel(pts[0].t))}</span>`;
      if (pctMode && ok(cmp[i])) $('#heroExt').innerHTML = `<span class="muted">S&amp;P 500</span> ${changeHtml(null, cmp[i])}`;
      return;
    }
    $('#heroLabel').innerHTML = q ? `${esc(new Date(q.marketTime).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}${q.marketState === 'REGULAR' ? ' · Live' : ' · At close'}` : '&nbsp;';
    $('#heroPrice').textContent = q ? fmtP(q.price) : hist?.raw?.length ? fmtP(hist.raw[hist.raw.length - 1]) : '—';
    let change = '';
    if (q) change += `<div>${changeHtml(q.change, q.changePercent)} <span class="muted">Today</span></div>`;
    if (hist && range !== '1d' && hist.raw.length > 1) {
      const base = hist.previousClose ?? hist.raw[0];
      const last = q?.price ?? hist.raw[hist.raw.length - 1];
      change += `<div>${changeHtml(last - base, ((last - base) / base) * 100)} <span class="muted">${RANGE_LABEL[range]}</span></div>`;
    }
    $('#heroChange').innerHTML = change;
    const x = q?.extended;
    $('#heroExt').innerHTML = x ? `<span class="muted">${x.session === 'pre' ? 'Pre-market' : 'After hours'}:</span> <strong>${fmtP(x.price)}</strong> ${changeHtml(x.change, x.changePercent)}` : '';
  }

  // ---- chart ----
  const syncControls = () => {
    root.querySelectorAll('.ranges button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.r === range)));
    root.querySelectorAll('#typeSeg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.t === settings.chartType)));
    root.querySelectorAll('[data-opt]').forEach((c) => { c.checked = Boolean(settings[c.dataset.opt]); });
    const daily = DAILY.has(range) || range === '5y';
    root.querySelectorAll('[data-daily]').forEach((l) => { l.hidden = !daily; });
    root.querySelectorAll('[data-cmp]').forEach((l) => { l.hidden = sym === BENCHMARK || range === '1d'; });
  };
  root.querySelectorAll('.ranges button').forEach((b) => b.onclick = () => { range = b.dataset.r; syncControls(); loadChart(); });
  root.querySelectorAll('#typeSeg button').forEach((b) => b.onclick = () => { saveSettings({ chartType: b.dataset.t }); syncControls(); drawChart(); });
  root.querySelectorAll('[data-opt]').forEach((c) => c.onchange = () => { saveSettings({ [c.dataset.opt]: c.checked }); loadChart(); });

  async function loadChart({ quiet = false } = {}) {
    const r = range;
    if (!quiet) chart.setMessage('Loading…');
    try {
      const wantCmp = settings.compare && sym !== BENCHMARK && r !== '1d';
      const wantLong = (settings.sma50 || settings.sma200) && DAILY.has(r);
      const [h, c, l] = await Promise.all([
        getHistory(sym, r),
        wantCmp ? getHistory(BENCHMARK, r).catch(() => null) : null,
        wantLong ? getHistory(sym, '2y', '1d').catch(() => null) : null,
      ]);
      if (destroyed || r !== range) return;
      const intraday = r === '1d' || r === '5d';
      hist = {
        ...h,
        points: h.points.map((p) => ({ t: p[0], o: p[1], h: p[2], l: p[3], c: p[4], v: p[5] })),
        raw: h.points.map((p) => p[4]),
        dateLabel: (ms) => new Date(ms).toLocaleString(undefined, intraday
          ? { weekday: r === '5d' ? 'short' : undefined, hour: 'numeric', minute: '2-digit' }
          : { year: 'numeric', month: 'short', day: 'numeric' }),
      };
      // Benchmark, as % change, at each of this symbol's timestamps.
      cmp = null;
      if (c?.points?.length) {
        const b = c.points;
        let k = 0, last = null;
        const first = b[0][4];
        cmp = hist.points.map((p) => {
          while (k < b.length && b[k][0] <= p.t + 12 * 3600_000) last = b[k++][4];
          return last != null ? ((last - first) / first) * 100 : null;
        });
      }
      longDaily = l;
      drawChart();
    } catch (e) {
      if (!destroyed && r === range) { hist = null; chart.setMessage(`Couldn't load chart: ${e.message}`); renderHero(); }
    }
  }

  function drawChart() {
    if (!hist) return;
    const r = range;
    const pctMode = Boolean(settings.compare && cmp && r !== '1d');
    const base = hist.points[0]?.c;
    let points = hist.points;
    const overlays = [];
    if (pctMode) {
      points = points.map((p) => ({ ...p, c: ((p.c - base) / base) * 100, o: 0, h: 0, l: 0 }));
      overlays.push({ label: 'S&P 500', color: '--s2', values: cmp, fmt: (v) => pct(v) });
    } else {
      // Moving averages from a longer daily history (so the line starts at the left edge).
      const closes = longDaily?.points?.map((p) => p[4]);
      const times = longDaily?.points?.map((p) => p[0]);
      const align = (vals) => {
        if (!vals) return null;
        let k = 0;
        return hist.points.map((p) => {
          while (k < times.length - 1 && times[k + 1] <= p.t + 12 * 3600_000) k++;
          return times[k] <= p.t + 12 * 3600_000 ? vals[k] : null;
        });
      };
      const weekly = r === '5y';
      const src = weekly ? hist.raw : closes;
      const sm = (n) => (weekly ? sma(hist.raw, n / 5) : align(sma(src, n)));
      if (settings.sma50 && (DAILY.has(r) ? closes : weekly)) overlays.push({ label: '50-day avg', color: '--s7', values: sm(50) });
      if (settings.sma200 && (DAILY.has(r) ? closes : weekly)) overlays.push({ label: '200-day avg', color: '--s4', values: sm(200) });
    }
    const extended = r === '1d' && hist.regular ? hist.points.map((p) => p.t < hist.regular.start || p.t >= hist.regular.end) : null;
    chart.set({
      points,
      type: pctMode ? 'line' : settings.chartType,
      volume: settings.volume && !pctMode,
      baseline: pctMode ? 0 : r === '1d' ? hist.previousClose : null,
      overlays,
      extended,
      color: pctMode ? '--s1' : undefined,
      fmtY: pctMode ? (v) => pct(v, Number.isInteger(v) ? 0 : 1) : (v) => (sym === '^TNX' ? num(v) : Math.abs(v) >= 10000 ? num(v, 0) : num(v, Math.abs(v) < 1 ? 4 : 2)),
      fmtX: (t) => new Date(t).toLocaleString(undefined, r === '1d' ? { hour: 'numeric', minute: '2-digit' }
        : r === '5d' ? { weekday: 'short' } : ['5y', 'max'].includes(r) ? { year: 'numeric' } : r === '1y' || r === 'ytd' ? { month: 'short' } : { month: 'short', day: 'numeric' }),
      fmtDate: hist.dateLabel,
      fmtTip: pctMode ? (i) => `<div class="muted">${esc(hist.dateLabel(points[i].t))}</div>
        <div class="tip-row"><i class="sw" style="background:var(--s1)"></i>${esc(sym)} <b>${pct(points[i].c)}</b></div>
        ${ok(cmp[i]) ? `<div class="tip-row"><i class="sw" style="background:var(--s2)"></i>S&amp;P 500 <b>${pct(cmp[i])}</b></div>` : ''}` : undefined,
      label: `${sym} price chart, ${RANGE_LABEL[r]}. Use the arrow keys to read values.`,
    });
    const legend = [];
    if (pctMode) legend.push(`<span><i class="sw line" style="background:var(--s1)"></i>${esc(sym)}</span><span><i class="sw line" style="background:var(--s2)"></i>S&amp;P 500</span>`);
    for (const o of overlays) if (!pctMode) legend.push(`<span><i class="sw line" style="background:var(${o.color})"></i>${esc(o.label)}</span>`);
    if (extended?.some(Boolean)) legend.push('<span class="muted"><i class="sw line" style="background:var(--muted)"></i>Extended hours</span>');
    $('#stLegend').innerHTML = legend.join('');
    renderHero();
  }

  // ---- fundamentals ----
  async function loadSummary() {
    try {
      summary = await getSummary(sym);
    } catch {
      summary = null;
    }
    if (destroyed) return;
    renderStats();
    renderAnalyst();
    renderEarnings();
    renderAbout();
    renderEtf();
    renderEvents();
  }

  function renderStats() {
    const q = state.quotes[sym];
    const s = summary?.stats || {};
    const cur = q?.currency || summary?.currency || 'USD';
    const m = (v) => money(v, cur);
    const items = [
      ['Open', m(s.open)],
      ['Previous close', m(s.previousClose ?? q?.previousClose)],
      ['Day range', ok(q?.dayLow) ? `${m(q.dayLow)} – ${m(q.dayHigh)}` : null],
      ['52-week range', ok(q?.fiftyTwoWeekLow ?? s.fiftyTwoWeekLow) ? rangeBar(q?.fiftyTwoWeekLow ?? s.fiftyTwoWeekLow, q?.fiftyTwoWeekHigh ?? s.fiftyTwoWeekHigh, q?.price, { lowLabel: m(q?.fiftyTwoWeekLow ?? s.fiftyTwoWeekLow), highLabel: m(q?.fiftyTwoWeekHigh ?? s.fiftyTwoWeekHigh) }) : null, true],
      ['Volume', compact(s.volume ?? q?.volume)],
      ['Avg. volume', compact(s.avgVolume)],
      ['Market cap', moneyCompact(s.marketCap, cur)],
      ['P/E ratio (TTM)', num(s.peRatio)],
      ['Forward P/E', num(s.forwardPE)],
      ['EPS (TTM)', m(s.eps)],
      ['Dividend yield', ok(s.dividendYield) ? `${ratio(s.dividendYield)}${ok(s.dividendRate) ? ` (${m(s.dividendRate)})` : ''}` : null],
      ['Ex-dividend date', s.exDividendDate ? fmtDate(s.exDividendDate) : null],
      ['Beta', num(s.beta)],
      ['Net assets', moneyCompact(s.totalAssets, cur)],
      ['Expense ratio', ratio(s.expenseRatio)],
      ['YTD return', ok(s.ytdReturn) ? ratio(s.ytdReturn) : null],
      ['50-day average', m(s.fiftyDayAverage)],
      ['200-day average', m(s.twoHundredDayAverage)],
      ['Shares outstanding', compact(s.sharesOutstanding)],
      ['Short % of float', ratio(s.shortPercentOfFloat)],
      ['Held by institutions', ratio(s.heldByInstitutions)],
      ['Revenue (TTM)', moneyCompact(s.revenue, cur)],
      ['Revenue growth (YoY)', ok(s.revenueGrowth) ? `<span class="${cls(s.revenueGrowth)}">${sign(s.revenueGrowth)}${ratio(s.revenueGrowth)}</span>` : null],
      ['Gross margin', ratio(s.grossMargins)],
      ['Operating margin', ratio(s.operatingMargins)],
      ['Profit margin', ratio(s.profitMargins)],
      ['Return on equity', ratio(s.returnOnEquity)],
      ['Free cash flow', moneyCompact(s.freeCashflow, cur)],
      ['Total cash', moneyCompact(s.totalCash, cur)],
      ['Total debt', moneyCompact(s.totalDebt, cur)],
      ['Price / book', num(s.priceToBook)],
      ['Price / sales', num(s.priceToSales)],
      ['PEG ratio', num(s.pegRatio)],
      ['Enterprise value', moneyCompact(s.enterpriseValue, cur)],
    ].filter(([, v]) => v != null && v !== '—');
    const cell = ([k, v, wide]) => `<div class="kv ${wide ? 'wide' : ''}"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    const top = items.slice(0, 12), rest = items.slice(12);
    $('#stats').innerHTML = items.length ? `<div class="kv-grid">${top.map(cell).join('')}</div>
      ${rest.length ? `<details class="more"><summary>More statistics</summary><div class="kv-grid">${rest.map(cell).join('')}</div></details>` : ''}
      ${!summary ? '<p class="muted small">Detailed fundamentals are unavailable right now.</p>' : ''}`
      : emptyState('No statistics', 'Fundamentals aren\'t available for this symbol.');
  }

  function renderAnalyst() {
    const a = summary?.analyst;
    $('#analystPanel').hidden = !a;
    if (!a) return;
    const q = state.quotes[sym];
    const cur = q?.currency || 'USD';
    $('#analystCount').textContent = a.count ? `${a.count} analysts` : '';
    const t = a.trend;
    const parts = t ? [['Strong buy', t.strongBuy, '--rate-sb'], ['Buy', t.buy, '--rate-b'], ['Hold', t.hold, '--rate-h'], ['Sell', t.sell, '--rate-s'], ['Strong sell', t.strongSell, '--rate-ss']] : [];
    const total = parts.reduce((s, p) => s + p[1], 0);
    const target = ok(a.targetLow) && ok(a.targetHigh) && a.targetHigh > a.targetLow;
    const pos = (v) => Math.max(0, Math.min(100, ((v - a.targetLow) / (a.targetHigh - a.targetLow)) * 100));
    const upside = ok(a.targetMean) && q?.price ? ((a.targetMean - q.price) / q.price) * 100 : null;
    $('#analyst').innerHTML = `<div class="analyst">
      <div class="rating">
        <div class="rating-label">${esc(RATING[a.rating] || '—')}</div>
        <div class="muted small">Consensus${ok(a.mean) ? ` · ${num(a.mean, 1)} on a 1 (strong buy) to 5 (strong sell) scale` : ''}</div>
        ${total ? `<div class="stackbar" role="img" aria-label="${parts.map((p) => `${p[0]} ${p[1]}`).join(', ')}">${parts.filter((p) => p[1]).map((p) => `<i style="flex:${p[1]};background:var(${p[2]})" title="${p[0]}: ${p[1]}"></i>`).join('')}</div>
          <ul class="stack-legend">${parts.map((p) => `<li><i class="sw" style="background:var(${p[2]})"></i>${p[0]} <strong>${p[1]}</strong></li>`).join('')}</ul>` : ''}
      </div>
      ${target ? `<div class="target">
        <div class="muted small">12-month price target</div>
        <div class="target-mean">${money(a.targetMean, cur)} ${ok(upside) ? `<span class="${cls(upside)} small">${pct(upside)} ${upside >= 0 ? 'upside' : 'downside'}</span>` : ''}</div>
        <div class="target-track">
          <div class="track"></div>
          ${q?.price ? `<span class="mark cur" style="left:${pos(q.price)}%" title="Current ${money(q.price, cur)}"><i></i><em>Now</em></span>` : ''}
          <span class="mark avg" style="left:${pos(a.targetMean)}%" title="Average ${money(a.targetMean, cur)}"><i></i><em>Avg</em></span>
        </div>
        <div class="ends"><span>Low ${money(a.targetLow, cur)}</span><span>High ${money(a.targetHigh, cur)}</span></div>
      </div>` : ''}
    </div>`;
  }

  let finMode = 'yearly';
  root.querySelectorAll('#finSeg button').forEach((b) => b.onclick = () => {
    finMode = b.dataset.f;
    root.querySelectorAll('#finSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderEarnings();
  });
  function renderEarnings() {
    const e = summary?.earnings;
    const f = summary?.financials?.[finMode] || [];
    const has = e?.quarterly?.length || f.length;
    $('#earnPanel').hidden = !has;
    if (!has) return;
    const cur = summary.currency;
    // EPS: estimate (hollow) vs actual (filled), beat/miss labelled.
    const qs = [...(e.quarterly || [])];
    if (ok(e.nextEstimate)) qs.push({ period: e.nextPeriod || 'Next', estimate: e.nextEstimate, actual: null, next: true });
    let eps = '';
    if (qs.length) {
      const vals = qs.flatMap((x) => [x.actual, x.estimate]).filter(ok);
      const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
      const W = 320, H = 160, Y = (v) => 14 + (1 - (v - min) / span) * (H - 66);
      const step = W / qs.length;
      eps = `<h3 class="sub-head">Earnings per share</h3><svg class="eps" viewBox="0 0 ${W} ${H}" role="img" aria-label="Quarterly earnings per share, estimate versus actual">
        ${qs.map((x, i) => {
          const cx = step * i + step / 2;
          const beat = ok(x.actual) && ok(x.estimate) ? x.actual >= x.estimate : null;
          return `${ok(x.estimate) ? `<circle cx="${cx}" cy="${Y(x.estimate)}" r="7" class="est"><title>Estimate ${num(x.estimate)}</title></circle>` : ''}
            ${ok(x.actual) ? `<circle cx="${cx}" cy="${Y(x.actual)}" r="7" class="act ${beat ? 'beat' : 'miss'}"><title>Actual ${num(x.actual)}</title></circle>` : ''}
            <text x="${cx}" y="${H - 22}" text-anchor="middle">${esc(x.period)}</text>
            <text x="${cx}" y="${H - 6}" text-anchor="middle" class="${beat == null ? 'muted' : beat ? 'up' : 'down'}">${beat == null ? (x.next ? 'Upcoming' : '') : beat ? 'Beat' : 'Missed'}</text>`;
        }).join('')}
      </svg>
      <div class="legend"><span><i class="sw ring"></i>Estimate</span><span><i class="sw" style="background:var(--up)"></i>Actual (beat)</span><span><i class="sw" style="background:var(--down)"></i>Actual (missed)</span></div>`;
    }
    const fin = f.length ? `<h3 class="sub-head">Revenue and earnings</h3>
      ${barsSvg(f.map((x) => ({ label: finMode === 'yearly' ? x.period : x.period.replace(/(\d)Q(\d{4})/, 'Q$1 ’$2').replace(/’(\d\d)(\d\d)/, '’$2'), values: [x.revenue, x.earnings] })),
        [{ label: 'Revenue', color: '--s1' }, { label: 'Earnings', color: '--s3' }], { fmt: (v) => moneyCompact(v, cur) })}
      <div class="legend"><span><i class="sw" style="background:var(--s1)"></i>Revenue</span><span><i class="sw" style="background:var(--s3)"></i>Earnings</span></div>` : '';
    $('#eps').innerHTML = eps;
    $('#fin').innerHTML = fin;
    $('#finSeg').hidden = !f.length;
  }

  function renderAbout() {
    const p = summary?.profile;
    const has = p && (p.summary || p.sector || p.category);
    $('#aboutPanel').hidden = !has;
    if (!has) return;
    const facts = [
      ['Sector', p.sector], ['Industry', p.industry], ['Category', p.category], ['Fund family', p.family],
      ['Employees', p.employees ? p.employees.toLocaleString() : ''], ['Headquarters', p.location],
      ['CEO', p.officers?.find((o) => /chief executive|ceo/i.test(o.title))?.name || ''],
      ['Website', p.website ? `<a href="${esc(p.website)}" target="_blank" rel="noopener noreferrer">${esc(p.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a>` : ''],
    ].filter(([, v]) => v);
    $('#about').innerHTML = `${p.summary ? `<p class="clamp" id="aboutText">${esc(p.summary)}</p><button class="link-btn" id="aboutMore">Show more</button>` : ''}
      <div class="kv-grid facts">${facts.map(([k, v]) => `<div class="kv"><span class="k">${k}</span><span class="v">${k === 'Website' ? v : esc(v)}</span></div>`).join('')}</div>`;
    const more = $('#aboutMore');
    if (more) {
      const text = $('#aboutText');
      requestAnimationFrame(() => { if (text.scrollHeight <= text.clientHeight + 2) more.hidden = true; });
      more.onclick = () => { const open = text.classList.toggle('open'); more.textContent = open ? 'Show less' : 'Show more'; };
    }
  }

  function renderEtf() {
    const h = summary?.holdings || [], s = summary?.sectorWeights || [];
    $('#etfPanel').hidden = !h.length && !s.length;
    if (!h.length && !s.length) return;
    const nice = (k) => k.replace(/_/g, ' ').replace('realestate', 'real estate').replace(/\b\w/g, (c) => c.toUpperCase());
    const maxH = Math.max(...h.map((x) => x.weight || 0), 0.0001), maxS = Math.max(...s.map((x) => x.weight || 0), 0.0001);
    $('#etf').innerHTML = `${h.length ? `<div><h3 class="sub-head">Top holdings</h3><ul class="bar-list">${h.slice(0, 10).map((x) => `<li>
        <a href="${link(x.symbol)}"><strong>${esc(x.symbol)}</strong> <span class="muted">${esc(x.name)}</span></a>
        <span class="bar"><i style="width:${((x.weight / maxH) * 100).toFixed(1)}%"></i></span><span class="num">${ratio(x.weight)}</span></li>`).join('')}</ul></div>` : ''}
      ${s.length ? `<div><h3 class="sub-head">Sectors</h3><ul class="bar-list">${s.map((x) => `<li><span>${esc(nice(x.sector))}</span>
        <span class="bar"><i style="width:${((x.weight / maxS) * 100).toFixed(1)}%"></i></span><span class="num">${ratio(x.weight)}</span></li>`).join('')}</ul></div>` : ''}`;
  }

  function renderEvents() {
    const s = summary?.stats || {};
    const now = Date.now();
    const items = [];
    const earn = (summary?.earningsDates || []).find((d) => d > now - 86_400_000);
    if (earn) items.push(['Earnings', fmtDate(earn), Math.ceil((earn - now) / 86_400_000)]);
    if (s.exDividendDate && s.exDividendDate > now - 86_400_000) items.push(['Ex-dividend', fmtDate(s.exDividendDate), Math.ceil((s.exDividendDate - now) / 86_400_000)]);
    $('#eventsPanel').hidden = !items.length;
    $('#events').innerHTML = `<ul class="plain-list">${items.map(([k, v, days]) => `<li><span>${k}</span><span><strong>${v}</strong>
      <span class="sub">${days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`}</span></span></li>`).join('')}</ul>`;
  }

  // ---- your position ----
  function renderPosition() {
    const pos = positions().find((p) => p.symbol === sym);
    const box = $('#posPanel');
    const txs = state.transactions.filter((t) => t.symbol === sym).sort((a, b) => b.date.localeCompare(a.date));
    box.hidden = !txs.length;
    if (!txs.length) return;
    const q = state.quotes[sym];
    const cur = q?.currency || 'USD';
    const value = pos.shares && q?.price != null ? pos.shares * q.price : null;
    const total = value != null ? value - pos.cost : null;
    const day = q?.change != null ? q.change * pos.shares : null;
    let pfValue = 0;
    for (const p of openPositions()) { const x = state.quotes[p.symbol]; if (x?.price != null) pfValue += x.price * p.shares; }
    const divs = dividendIncome(state.transactions, sym, state.dividends[sym], state.splits[sym]).reduce((s, d) => s + d.amount, 0);
    const row = (k, v) => `<div class="kv"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    box.innerHTML = `<div class="panel-head"><h2>Your position</h2></div>
      ${pos.shares > 0 ? `<div class="hero-num sm">${money(value, cur)}</div>
        <div class="small">${changeHtml(total, pos.cost ? (total / pos.cost) * 100 : null, { money: true, currency: cur })} <span class="muted">total return</span></div>` : '<p class="muted">You no longer hold any shares.</p>'}
      <div class="kv-grid tight">
        ${pos.shares > 0 ? [
          row('Shares', fmtShares(pos.shares)),
          row('Average cost', money(pos.cost / pos.shares, cur)),
          row('Today', day != null ? `<span class="${cls(day)}">${money(day, cur, { signed: true })}</span>` : '—'),
          row('Portfolio share', value != null && pfValue ? `${((value / pfValue) * 100).toFixed(1)}%` : '—'),
          row('Cost basis', money(pos.cost, cur)),
        ].join('') : ''}
        ${pos.realized ? row('Realized', `<span class="${cls(pos.realized)}">${money(pos.realized, cur, { signed: true })}</span>`) : ''}
        ${divs ? row('Dividends', money(divs, cur)) : ''}
      </div>
      <h3 class="sub-head">Activity</h3>
      <ul class="plain-list">${txs.slice(0, 5).map((t) => `<li><span><span class="tag ${t.type}">${t.type === 'buy' ? 'Buy' : 'Sell'}</span> ${fmtShares(t.shares)} @ ${money(t.price, cur)}</span><span class="muted">${fmtDate(t.date)}</span></li>`).join('')}</ul>
      ${txs.length > 5 ? '<a class="more" href="#/portfolio">All transactions ›</a>' : ''}`;
  }

  async function loadNews() {
    try {
      const news = await getNews([sym]);
      if (!destroyed) $('#stNews').innerHTML = news.slice(0, 8).map((n) => newsItem(n, { thumb: false })).join('') || emptyState('No recent news', '');
    } catch {
      if (!destroyed) $('#stNews').innerHTML = emptyState('Couldn\'t load news', '');
    }
  }

  // Unknown symbol: the quote call tells us.
  async function ensureQuote() {
    if (state.quotes[sym]) return;
    try {
      const { quotes } = await api(`/api/quotes?symbols=${encodeURIComponent(sym)}`);
      if (quotes[0]?.error) {
        if (!destroyed && !hist) root.innerHTML = `<section class="panel">${emptyState(`Couldn't find “${sym}”`, 'Check the symbol and try again, or search for the company name.', '<a class="btn" href="#/">Back to markets</a>')}</section>`;
        return;
      }
      state.quotes[sym] = quotes[0];
      if (!destroyed) { renderHead(); renderHero(); renderStats(); renderPosition(); }
    } catch { /* offline */ }
  }

  syncControls();
  renderHead();
  renderHero();
  renderStats();
  renderPosition();
  loadChart();
  loadSummary();
  loadNews();
  ensureQuote().then(() => refreshQuotes());

  const offs = [
    on('quotes', () => {
      renderHead(); renderPosition();
      if (chart.hover == null) renderHero();
      // Keep today's chart moving.
      if (range === '1d' && chart.hover == null) loadChart({ quiet: true });
    }),
    on('portfolio', () => { renderHead(); renderPosition(); }),
  ];
  return {
    destroy() { destroyed = true; offs.forEach((f) => f()); chart.destroy(); },
    title: displayName(sym),
  };
}
