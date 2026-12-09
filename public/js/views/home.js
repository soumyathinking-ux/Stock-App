// Home: market overview, movers, sectors, news, portfolio snapshot, watchlist.
import { getMovers, getNews } from '../api.js';
import { esc, money, pct, cls, changeHtml, timeAgo, compact, arrow, sign, price as fmtPrice } from '../format.js';
import { sparkSvg } from '../chart.js';
import {
  state, on, MARKET, SECTORS, setViewSymbols, openPositions,
} from '../store.js';
import { openTxDialog } from '../components.js';
import {
  quoteRow, newsItem, statusPill, link, chip, priceText, skeletonRows, emptyState, logo,
} from './shared.js';

let moversType = 'gainers';

export function mount(root) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>Markets</h1><div class="page-sub" id="homeStatus"></div></div>
    </div>
    <div class="cards" id="indices"></div>
    <div class="cols home-cols">
      <div class="col-main">
        <section class="panel" id="moversPanel">
          <div class="panel-head">
            <h2>Top movers</h2>
            <div class="segmented small" role="tablist" id="moverTabs">
              ${[['gainers', 'Gainers'], ['losers', 'Losers'], ['active', 'Most active']].map(([k, l]) =>
                `<button role="tab" data-k="${k}" aria-selected="${k === moversType}">${l}</button>`).join('')}
            </div>
          </div>
          <div class="list" id="movers">${skeletonRows(6)}</div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Sectors</h2><span class="muted small">Today, via sector ETFs</span></div>
          <div class="heatmap" id="sectors"></div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Latest news</h2><a href="#/news" class="more">All news ›</a></div>
          <div id="homeNews" class="news-list">${skeletonRows(4)}</div>
        </section>
      </div>
      <aside class="col-side">
        <section class="panel" id="snapshot"></section>
        <section class="panel" id="watchPanel">
          <div class="panel-head"><h2>Watchlist</h2><a href="#/watchlist" class="more">Edit ›</a></div>
          <div class="list" id="homeWatch"></div>
        </section>
      </aside>
    </div>`;

  setViewSymbols(SECTORS.map((s) => s[0]));

  const renderIndices = () => {
    root.querySelector('#homeStatus').innerHTML = `${statusPill()}${state.lastUpdated ? ` <span class="muted">Updated ${esc(timeAgo(state.lastUpdated))}</span>` : ''}`;
    root.querySelector('#indices').innerHTML = MARKET.map((m) => {
      const q = state.quotes[m.symbol];
      return `<a class="card" href="${link(m.symbol)}">
        <div class="label">${esc(m.label)}</div>
        <div class="price num">${q ? priceText(m.symbol, q) : '<span class="sk-line"></span>'}</div>
        <div class="chg">${q ? `<span class="${cls(q.change)}"><span class="arrow" aria-hidden="true">${arrow(q.change)}</span> ${esc(pct(q.changePercent))}</span> <span class="muted">${esc(sign(q.change) + fmtPrice(q.change))}</span>` : '&nbsp;'}</div>
        ${sparkSvg(q?.spark, { up: (q?.change ?? 0) >= 0, baseline: q?.previousClose })}
      </a>`;
    }).join('');
  };

  const renderSectors = () => {
    const rows = SECTORS.map(([s, label]) => ({ s, label, q: state.quotes[s] }));
    const max = Math.max(1, ...rows.map((r) => Math.abs(r.q?.changePercent || 0)));
    root.querySelector('#sectors').innerHTML = rows
      .sort((a, b) => (b.q?.changePercent ?? -99) - (a.q?.changePercent ?? -99))
      .map(({ s, label, q }) => {
        const p = q?.changePercent;
        const strength = p == null ? 0 : Math.min(1, Math.abs(p) / max);
        return `<a class="heat ${cls(p)}" href="${link(s)}" style="--k:${(0.12 + strength * 0.6).toFixed(2)}" title="${esc(label)} (${s})">
          <span class="heat-label">${esc(label)}</span><span class="heat-val">${p == null ? '—' : esc(pct(p))}</span></a>`;
      }).join('');
  };

  const renderMovers = async () => {
    const box = root.querySelector('#movers');
    root.querySelectorAll('#moverTabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.k === moversType)));
    const type = moversType;
    try {
      const list = await getMovers(type);
      if (type !== moversType) return;
      box.innerHTML = list.length ? list.slice(0, 8).map((m) => quoteRow(m.symbol, {
        name: m.name, price: m.price, change: m.change, changePercent: m.changePercent, currency: m.currency,
      }, { spark: false, extra: `<span class="qr-extra muted num">${compact(m.volume)} vol</span>` })).join('')
        : emptyState('No movers right now', 'Check back during market hours.');
    } catch {
      if (type === moversType) box.innerHTML = emptyState('Couldn\'t load movers', 'The screener is unavailable right now.');
    }
  };
  root.querySelectorAll('#moverTabs button').forEach((b) => b.onclick = () => { moversType = b.dataset.k; renderMovers(); });

  const renderSnapshot = () => {
    const box = root.querySelector('#snapshot');
    const open = openPositions();
    if (!open.length) {
      box.innerHTML = `<h2>Your portfolio</h2>${emptyState('Track what you own', 'Add your first purchase to see your value, gains and dividends.',
        '<button class="btn primary" id="snapAdd">Add a transaction</button>')}`;
      box.querySelector('#snapAdd').onclick = () => openTxDialog();
      return;
    }
    let value = 0, cost = 0, day = 0;
    const movers = [];
    for (const p of open) {
      const q = state.quotes[p.symbol];
      if (q?.price == null) continue;
      value += q.price * p.shares; cost += p.cost; day += (q.change || 0) * p.shares;
      movers.push({ p, q, dayPl: (q.change || 0) * p.shares });
    }
    const prev = value - day;
    movers.sort((a, b) => Math.abs(b.q.changePercent || 0) - Math.abs(a.q.changePercent || 0));
    box.innerHTML = `
      <a class="snap" href="#/portfolio">
        <div class="muted small">Your portfolio</div>
        <div class="hero-num">${money(value)}</div>
        <div>${changeHtml(day, prev ? (day / prev) * 100 : null, { money: true })} <span class="muted">today</span></div>
        <div class="small">${changeHtml(value - cost, cost ? ((value - cost) / cost) * 100 : null, { money: true })} <span class="muted">total</span></div>
      </a>
      <div class="list compact">${movers.slice(0, 4).map(({ p, q }) => `<a class="qrow" href="${link(p.symbol)}">${logo(p.symbol)}
        <span class="qr-name"><strong>${esc(p.symbol)}</strong><span class="sub">${money(q.price * p.shares)}</span></span>${chip(q.changePercent)}</a>`).join('')}</div>`;
  };

  const renderWatch = () => {
    const list = state.watchlist.slice(0, 8);
    root.querySelector('#homeWatch').innerHTML = list.length ? list.map((s) => quoteRow(s)).join('')
      : emptyState('Nothing here yet', 'Add stocks you want to keep an eye on.', '<a class="btn" href="#/watchlist">Add symbols</a>');
  };

  const renderNews = async () => {
    const box = root.querySelector('#homeNews');
    try {
      const news = await getNews();
      box.innerHTML = news.slice(0, 6).map((n) => newsItem(n)).join('') || emptyState('No headlines', 'Try again later.');
    } catch {
      box.innerHTML = emptyState('Couldn\'t load news', 'Check your connection and try again.');
    }
  };

  const onQuotes = () => { renderIndices(); renderSectors(); renderSnapshot(); renderWatch(); };
  onQuotes();
  renderMovers();
  renderNews();
  const offs = [on('quotes', onQuotes), on('portfolio', () => { renderSnapshot(); renderWatch(); })];
  const tick = setInterval(renderIndices, 30_000); // keeps "updated x ago" fresh
  return { destroy() { offs.forEach((f) => f()); clearInterval(tick); } };
}

export const title = 'Markets';
