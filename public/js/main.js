// App shell: router, top bar, bottom tabs, account menu, refresh loop.
import { GOOGLE_CLIENT_ID, API_BASE } from './api.js';
import { esc, timeAgo } from './format.js';
import {
  state, on, restore, refreshQuotes, ensureEvents, pullFromDrive, connect, signOut, hasUnsaved, marketStatus, setViewSymbols,
} from './store.js';
import { openSearch, openTxDialog } from './components.js';
import {
  $, toast, alertDialog, applyTheme, settings, saveSettings,
} from './ui.js';
import * as home from './views/home.js';
import * as portfolio from './views/portfolio.js';
import * as watchlist from './views/watchlist.js';
import * as news from './views/news.js';
import * as stock from './views/stock.js';

const ROUTES = [
  [/^#?\/?$/, home, 'home'],
  [/^#\/portfolio$/, portfolio, 'portfolio'],
  [/^#\/watchlist$/, watchlist, 'watchlist'],
  [/^#\/news$/, news, 'news'],
  [/^#\/s\/([^/]+)$/, stock, 'stock', (m) => ({ symbol: m[1] })],
];

let current = null;
/** New transaction, pre-filled with the stock being viewed. */
const newTx = () => openTxDialog({ symbol: current?.name === 'stock' ? decodeURIComponent(current.params.symbol).toUpperCase() : '' });

function route() {
  const hash = location.hash || '#/';
  let match = null;
  for (const [re, view, name, params] of ROUTES) {
    const m = re.exec(hash);
    if (m) { match = { view, name, params: params ? params(m) : {} }; break; }
  }
  if (!match) { location.replace('#/'); return; }
  current?.ctl?.destroy?.();
  setViewSymbols([]);
  const root = $('#view');
  root.innerHTML = '';
  const ctl = match.view.mount(root, match.params) || {};
  current = { ...match, ctl };
  document.title = match.name === 'stock' ? `${ctl.title || match.params.symbol} · Stocks` : `${match.view.title} · Stocks`;
  document.querySelectorAll('[data-nav]').forEach((a) => a.setAttribute('aria-current', a.dataset.nav === match.name ? 'page' : 'false'));
  window.scrollTo({ top: 0 });
  root.focus({ preventScroll: true });
}

// ---- top bar ---------------------------------------------------------------------
function renderStatus() {
  const el = $('#status');
  if (state.quoteError && !state.lastUpdated) {
    el.textContent = 'Prices unavailable';
    el.className = 'status error';
  } else {
    el.textContent = state.lastUpdated ? `Updated ${timeAgo(state.lastUpdated)}` : 'Loading…';
    el.className = `status muted${state.quoteError ? ' warn' : ''}`;
    el.title = state.quoteError || '';
  }
  // On a hosted site with no market-data service configured, explain the fix.
  const notice = $('#setupNotice');
  const failing = state.quoteError && !state.lastUpdated && navigator.onLine && !/^(localhost|127\.|\[::1\])/.test(location.hostname);
  notice.hidden = !failing;
  if (failing) {
    notice.innerHTML = API_BASE
      ? `Couldn't reach the market-data service at <code>${esc(API_BASE)}</code>. Check the Worker is deployed and its <code>ALLOWED_ORIGINS</code> includes <code>${esc(location.origin)}</code>.`
      : 'Market data isn\'t set up yet. Deploy the Cloudflare Worker and set the <code>STOCK_API_BASE</code> repository variable — see the README.';
  }
}

const GOOGLE_G = '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';
const THEMES = [['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']];

function doConnect() {
  connect().catch((e) => alertDialog('Couldn\'t sign in', e.message));
}

function renderAccount() {
  const el = $('#account');
  const note = $('#storageNote');
  const u = state.user;
  let syncBtn = '';
  if (GOOGLE_CLIENT_ID && u) {
    const s = {
      syncing: { icon: '<span class="spinner"></span>', label: 'Saving…', cls: 'muted', tap: false },
      saved: { icon: '✓', label: 'Saved', cls: 'muted', tap: false },
      error: { icon: '!', label: 'Sync failed — retry', cls: 'error', tap: true },
      offline: hasUnsaved()
        ? { icon: '⟳', label: 'Not saved — tap to sync', cls: 'warn', tap: true }
        : { icon: '⟳', label: 'Tap to sync', cls: 'muted', tap: true },
    }[state.sync];
    syncBtn = `<button id="syncBtn" class="sync-btn ${s.cls}" ${s.tap ? '' : 'disabled'}
      title="${esc(state.sync === 'error' ? state.syncError : s.label)}" aria-label="${esc(s.label)}">
      <span class="sync-icon">${s.icon}</span><span class="sync-label">${esc(s.label)}</span></button>`;
  }
  const avatar = u
    ? (u.picture ? `<img class="avatar" src="${esc(u.picture)}" alt="" referrerpolicy="no-referrer" />` : `<span class="avatar">${esc((u.name || '?')[0].toUpperCase())}</span>`)
    : '<span class="avatar ghost" aria-hidden="true">⚙</span>';
  el.innerHTML = `${syncBtn}
    <details class="menu">
      <summary aria-label="${u ? 'Account and settings' : 'Settings'}">${avatar}</summary>
      <div class="menu-body right">
        ${u ? `<div class="menu-name">${esc(u.name)}</div><div class="muted menu-email">${esc(u.email)}</div>` : ''}
        ${GOOGLE_CLIENT_ID && !u ? `<button id="signInBtn" class="btn google block">${GOOGLE_G}<span>Sign in with Google</span></button>
          <p class="muted small">Save your portfolio to your Google Drive and use it on any device.</p>` : ''}
        <div class="menu-label">Theme</div>
        <div class="segmented small block" id="themeSeg">${THEMES.map(([k, l]) => `<button data-theme="${k}" aria-pressed="${settings.theme === k}">${l}</button>`).join('')}</div>
        <div class="menu-label">Shortcuts</div>
        <div class="muted small"><kbd>/</kbd> or <kbd>⌘K</kbd> search · <kbd>N</kbd> new transaction</div>
        ${u ? '<button id="signOutBtn" class="btn small block">Sign out</button>' : ''}
      </div>
    </details>`;
  $('#syncBtn')?.addEventListener('click', doConnect);
  $('#signInBtn')?.addEventListener('click', doConnect);
  $('#signOutBtn')?.addEventListener('click', signOut);
  el.querySelectorAll('#themeSeg button').forEach((b) => b.onclick = () => {
    saveSettings({ theme: b.dataset.theme });
    applyTheme();
    el.querySelectorAll('#themeSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
  note.textContent = !GOOGLE_CLIENT_ID ? 'Your portfolio is stored only in this browser (use Export to back it up).'
    : u ? `Your portfolio is saved to your Google Drive (${u.email}).`
      : 'Your portfolio is stored only in this browser. Sign in with Google to save it to your Google Drive.';
}

// Close open menus when clicking elsewhere.
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
});

// ---- alerts --------------------------------------------------------------------------
on('alert', (a) => {
  const text = `${a.symbol} is ${a.op === 'above' ? 'up to' : 'down to'} ${a.triggeredPrice.toFixed(2)} (your alert: ${a.op === 'above' ? '≥' : '≤'} ${a.price})`;
  toast(text, { type: 'alert', timeout: 10000, action: { label: 'View', run: () => { location.hash = `#/s/${encodeURIComponent(a.symbol)}`; } } });
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(`${a.symbol} price alert`, { body: text, icon: 'icons/icon-192.png', tag: `alert-${a.id}` });
      n.onclick = () => { window.focus(); location.hash = `#/s/${encodeURIComponent(a.symbol)}`; };
    } catch { /* some mobile browsers only allow notifications from a service worker */ }
  }
});

// ---- keyboard shortcuts ------------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  if (e.key === '/') { e.preventDefault(); openSearch(); }
  if (e.key.toLowerCase() === 'n') { e.preventDefault(); newTx(); }
});

// ---- refresh loop ----------------------------------------------------------------------
// Faster while the market is open, slower when it's closed.
function scheduleRefresh() {
  const open = ['REGULAR', 'PRE', 'POST'].includes(marketStatus());
  setTimeout(async () => {
    if (!document.hidden) await refreshQuotes();
    scheduleRefresh();
  }, open ? 30_000 : 120_000);
}

function boot() {
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme());
  restore();
  $('#searchBtn').onclick = openSearch;
  $('#mSearch').onclick = openSearch;
  $('#fab').onclick = newTx;
  $('#refreshBtn').onclick = () => refreshQuotes();

  on('quotes', renderStatus);
  on('account', renderAccount);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refreshQuotes();
    pullFromDrive();
  });
  setInterval(renderStatus, 30_000);
  window.addEventListener('hashchange', route);
  window.addEventListener('online', () => refreshQuotes());

  renderAccount();
  renderStatus();
  route();
  refreshQuotes();
  ensureEvents();
  scheduleRefresh();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
