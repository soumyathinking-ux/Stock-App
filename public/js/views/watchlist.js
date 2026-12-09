// Watchlist + price alerts.
import { esc, money, compact, timeAgo, price as fmtPrice, SYMBOL_RE } from '../format.js';
import { sparkSvg, rangeBar } from '../chart.js';
import {
  state, on, toggleWatch, moveWatch, removeAlert, refreshQuotes,
} from '../store.js';
import { attachSymbolSearch, openAlertDialog } from '../components.js';
import { toast, settings, saveSettings } from '../ui.js';
import { link, logo, chip, priceText, emptyState } from './shared.js';

const SORTS = { custom: 'My order', change: 'Biggest gain', loss: 'Biggest loss', symbol: 'A–Z' };

export function mount(root) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>Watchlist</h1><div class="page-sub muted">Stocks you're keeping an eye on</div></div>
    </div>
    <section class="panel">
      <div class="panel-head wrap">
        <form id="watchForm" class="inline-form">
          <div class="field grow"><input id="watchSymbol" placeholder="Add a symbol, e.g. NVDA or “tesla”" aria-label="Symbol to watch" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="done" /></div>
          <button class="btn primary" type="submit">Add</button>
        </form>
        <label class="select-inline">Sort <select id="watchSort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      </div>
      <div class="table-wrap">
        <table class="data watch-table">
          <thead><tr><th>Symbol</th><th class="hide-mobile">Today</th><th class="num">Price</th><th class="num">Change</th>
            <th class="hide-mobile">52-week range</th><th class="num hide-mobile">Volume</th><th></th></tr></thead>
          <tbody id="watchRows"></tbody>
        </table>
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Price alerts</h2><span id="notifyState" class="small"></span></div>
      <div id="alerts"></div>
    </section>`;

  const sortSel = root.querySelector('#watchSort');
  sortSel.value = settings.watchSort || 'custom';
  sortSel.onchange = () => { saveSettings({ watchSort: sortSel.value }); render(); };

  const add = (sym) => {
    const s = sym.trim().toUpperCase();
    if (!SYMBOL_RE.test(s)) return;
    if (state.watchlist.includes(s)) { toast(`${s} is already on your watchlist`); return; }
    toggleWatch(s);
    root.querySelector('#watchSymbol').value = '';
    toast(`Added ${s}`, { type: 'success' });
  };
  attachSymbolSearch(root.querySelector('#watchSymbol'), (s) => add(s.symbol), { local: false });
  root.querySelector('#watchForm').onsubmit = (e) => { e.preventDefault(); add(root.querySelector('#watchSymbol').value); };

  const render = () => {
    let list = [...state.watchlist];
    const q = (s) => state.quotes[s];
    const sort = sortSel.value;
    if (sort === 'change') list.sort((a, b) => (q(b)?.changePercent ?? -1e9) - (q(a)?.changePercent ?? -1e9));
    if (sort === 'loss') list.sort((a, b) => (q(a)?.changePercent ?? 1e9) - (q(b)?.changePercent ?? 1e9));
    if (sort === 'symbol') list.sort();
    const manual = sort === 'custom';
    const alertsFor = (s) => state.alerts.filter((a) => a.symbol === s && !a.triggeredAt).length;
    root.querySelector('#watchRows').innerHTML = list.map((s, i) => {
      const x = q(s);
      return `<tr data-symbol="${esc(s)}">
        <td><a class="cell-link" href="${link(s)}">${logo(s)}<span><strong>${esc(s)}</strong><span class="sub">${esc(x?.name || '')}</span></span></a></td>
        <td class="hide-mobile spark-cell">${sparkSvg(x?.spark, { up: (x?.change ?? 0) >= 0, baseline: x?.previousClose })}</td>
        <td class="num"><strong>${priceText(s, x)}</strong>${x?.extended ? `<span class="sub">${x.extended.session === 'pre' ? 'Pre' : 'After'}: ${money(x.extended.price, x.currency)}</span>` : ''}</td>
        <td class="num">${chip(x?.changePercent)}</td>
        <td class="hide-mobile">${rangeBar(x?.fiftyTwoWeekLow, x?.fiftyTwoWeekHigh, x?.price)}</td>
        <td class="num hide-mobile muted">${compact(x?.volume)}</td>
        <td class="row-actions">
          <button class="icon-btn ${alertsFor(s) ? 'on' : ''}" data-act="alert" title="Price alert" aria-label="Set a price alert for ${esc(s)}">🔔</button>
          ${manual ? `<button class="icon-btn hide-mobile" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(s)} up">↑</button>
          <button class="icon-btn hide-mobile" data-act="down" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(s)} down">↓</button>` : ''}
          <button class="icon-btn danger" data-act="remove" aria-label="Remove ${esc(s)}">✕</button>
        </td>
      </tr>`;
    }).join('') || `<tr><td colspan="7">${emptyState('Your watchlist is empty', 'Search for a company above to start watching it.')}</td></tr>`;
    root.querySelectorAll('#watchRows [data-act]').forEach((b) => b.onclick = (e) => {
      e.preventDefault();
      const s = b.closest('tr').dataset.symbol;
      const act = b.dataset.act;
      if (act === 'alert') openAlertDialog(s);
      if (act === 'up') moveWatch(s, -1);
      if (act === 'down') moveWatch(s, 1);
      if (act === 'remove') {
        toggleWatch(s);
        toast(`Removed ${s}`, { action: { label: 'Undo', run: () => { toggleWatch(s); } } });
      }
    });
    renderAlerts();
  };

  const renderAlerts = () => {
    const box = root.querySelector('#alerts');
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    const ns = root.querySelector('#notifyState');
    ns.innerHTML = perm === 'granted' ? '<span class="muted">Notifications on</span>'
      : perm === 'default' ? '<button class="btn small" id="enableNotify">Turn on notifications</button>'
        : perm === 'denied' ? '<span class="muted">Notifications blocked in browser settings</span>' : '';
    const en = root.querySelector('#enableNotify');
    if (en) en.onclick = async () => { await Notification.requestPermission(); renderAlerts(); };
    const alerts = [...state.alerts].sort((a, b) => (a.triggeredAt ? 1 : 0) - (b.triggeredAt ? 1 : 0) || a.symbol.localeCompare(b.symbol));
    box.innerHTML = alerts.length ? `<ul class="alert-list">${alerts.map((a) => {
      const qq = state.quotes[a.symbol];
      const dist = qq?.price ? ((a.price - qq.price) / qq.price) * 100 : null;
      return `<li class="${a.triggeredAt ? 'done' : ''}">
        <a href="${link(a.symbol)}">${logo(a.symbol)}</a>
        <div class="grow"><strong>${esc(a.symbol)}</strong> ${a.op === 'above' ? 'rises to' : 'falls to'} <strong>${fmtPrice(a.price)}</strong>
          <div class="sub">${a.triggeredAt ? `Triggered ${esc(timeAgo(a.triggeredAt))} at ${fmtPrice(a.triggeredPrice)}`
            : qq ? `Now ${money(qq.price, qq.currency)}${dist != null ? ` · ${Math.abs(dist).toFixed(1)}% away` : ''}` : ''}</div></div>
        <button class="icon-btn danger" data-del="${a.id}" aria-label="Delete alert">✕</button>
      </li>`;
    }).join('')}</ul>` : emptyState('No alerts', 'Tap 🔔 next to a stock to get notified when it hits a price.');
    box.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => removeAlert(Number(b.dataset.del)));
  };

  render();
  refreshQuotes();
  const offs = [on('quotes', render), on('portfolio', render)];
  return { destroy() { offs.forEach((f) => f()); } };
}

export const title = 'Watchlist';
