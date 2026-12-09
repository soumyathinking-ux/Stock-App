// Markup shared by several pages.
import { esc, money, pct, cls, arrow, timeAgo, price as fmtPrice } from '../format.js';
import { sparkSvg } from '../chart.js';
import { state, marketStatus, MARKET } from '../store.js';

export const link = (symbol) => `#/s/${encodeURIComponent(symbol)}`;

/** Letter badge used as a stand-in logo. */
export function logo(symbol, size = '') {
  let h = 0;
  for (const c of symbol) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const label = symbol.replace(/^\^/, '').replace(/[-=].*$/, '').slice(0, symbol.startsWith('^') ? 3 : 4);
  return `<span class="logo ${size} l${h % 8}" aria-hidden="true">${esc(label.length > 2 ? label.slice(0, 2) : label)}</span>`;
}

/** Coloured % change pill. */
export function chip(changePercent) {
  if (changePercent == null || !Number.isFinite(changePercent)) return '<span class="chip-pct">—</span>';
  return `<span class="chip-pct ${cls(changePercent)}"><span aria-hidden="true">${arrow(changePercent)}</span> ${esc(pct(changePercent).replace('+', ''))}</span>`;
}

export function displayName(symbol) {
  return MARKET.find((m) => m.symbol === symbol)?.label || state.quotes[symbol]?.shortName || state.quotes[symbol]?.name || symbol;
}

export function priceText(symbol, q) {
  if (!q) return '—';
  if (symbol === '^TNX') return `${fmtPrice(q.price)}%`;
  return symbol.startsWith('^') ? fmtPrice(q.price) : money(q.price, q.currency);
}

/** One row of a stock list: logo, name, sparkline, price, change. */
export function quoteRow(symbol, q = state.quotes[symbol], { name, extra = '', spark = true } = {}) {
  return `<a class="qrow" href="${link(symbol)}" data-symbol="${esc(symbol)}">
    ${logo(symbol)}
    <span class="qr-name"><strong>${esc(symbol)}</strong><span class="sub">${esc(name ?? q?.name ?? '')}</span></span>
    ${spark ? `<span class="qr-spark">${sparkSvg(q?.spark, { up: (q?.change ?? 0) >= 0, baseline: q?.previousClose })}</span>` : ''}
    <span class="qr-price"><span class="num">${priceText(symbol, q)}</span>${chip(q?.changePercent)}</span>
    ${extra}
  </a>`;
}

export function newsItem(n, { thumb = true } = {}) {
  return `<article class="news-item">
    <a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer" class="news-link">
      <div class="news-text">
        <div class="news-meta"><span>${esc(n.publisher)}</span> · <time>${esc(timeAgo(n.time))}</time></div>
        <h4>${esc(n.title)}</h4>
      </div>
      ${thumb && n.thumbnail ? `<img src="${esc(n.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ''}
    </a>
    ${n.tickers?.length ? `<div class="news-tickers">${n.tickers.slice(0, 4).map((t) => {
      const q = state.quotes[t];
      return `<a class="ticker-chip" href="${link(t)}">${esc(t)}${q ? ` <span class="${cls(q.changePercent)}">${esc(pct(q.changePercent))}</span>` : ''}</a>`;
    }).join('')}</div>` : ''}
  </article>`;
}

const STATUS = {
  REGULAR: ['open', 'Market open'], PRE: ['pre', 'Pre-market'], POST: ['post', 'After hours'], CLOSED: ['closed', 'Market closed'],
};
export function statusPill() {
  const s = STATUS[marketStatus()];
  if (!s) return '';
  return `<span class="status-pill ${s[0]}"><i aria-hidden="true"></i>${s[1]}</span>`;
}

export function skeletonRows(n = 5) {
  return Array.from({ length: n }, () => '<div class="qrow skeleton"><span class="logo"></span><span class="sk-line"></span><span class="sk-line short"></span></div>').join('');
}

export function emptyState(title, body, action = '') {
  return `<div class="empty-state"><h4>${esc(title)}</h4><p class="muted">${esc(body)}</p>${action}</div>`;
}
