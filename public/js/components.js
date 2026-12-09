// Shared pieces: symbol autocomplete, transaction dialog, alert dialog, search palette.
import { api, searchSymbols } from './api.js';
import { esc, money, shares, today, SYMBOL_RE, price as fmtPrice, changeHtml, date as fmtDate } from './format.js';
import { findOversell, sharesHeldAt, splitFactor } from './portfolio.js';
import {
  state, upsertTransaction, newId, addAlert, openPositions,
} from './store.js';
import { openDialog, toast, settings, saveSettings, $ } from './ui.js';

// ---- symbol autocomplete -----------------------------------------------------------
/**
 * Adds search suggestions under a text input. `onPick({symbol, name})` runs
 * when a suggestion is chosen (click, tap or Enter).
 */
export function attachSymbolSearch(input, onPick, { local = true } = {}) {
  const list = document.createElement('ul');
  list.className = 'suggestions';
  list.hidden = true;
  list.setAttribute('role', 'listbox');
  input.parentElement.classList.add('has-suggestions');
  input.after(list);
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  let timer, active = -1, items = [];

  const hide = () => { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); };
  const pick = (s) => { input.value = s.symbol; hide(); onPick(s); };
  const show = () => {
    if (!items.length) return hide();
    list.innerHTML = items.map((s, i) => `<li role="option" data-i="${i}"><span class="sym">${esc(s.symbol)}</span>
      <span class="nm">${esc(s.name)}${s.exchange ? ` · ${esc(s.exchange)}` : ''}</span></li>`).join('');
    list.hidden = false; active = -1;
    input.setAttribute('aria-expanded', 'true');
    list.querySelectorAll('li').forEach((li) => {
      // pointerdown fires before the input loses focus (works for mouse and touch)
      li.onpointerdown = (e) => { e.preventDefault(); pick(items[li.dataset.i]); };
    });
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) return hide();
    const upper = q.toUpperCase();
    const mine = local ? [...new Set([...openPositions().map((p) => p.symbol), ...state.watchlist])]
      .filter((s) => s.startsWith(upper)).map((s) => ({ symbol: s, name: state.quotes[s]?.name || 'In your portfolio' })) : [];
    if (mine.length) { items = mine; show(); }
    timer = setTimeout(async () => {
      let results = [];
      try { results = await searchSymbols(q); } catch { /* offline */ }
      if (input.value.trim() !== q) return;
      const seen = new Set(mine.map((m) => m.symbol));
      items = [...mine, ...results.filter((r) => !seen.has(r.symbol))].slice(0, 8);
      show();
    }, 220);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    const lis = list.querySelectorAll('li');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length;
      lis.forEach((li, i) => li.classList.toggle('active', i === active));
      lis[active]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault(); pick(items[active]);
    } else if (e.key === 'Escape') { e.stopPropagation(); hide(); }
  });
  input.addEventListener('blur', () => setTimeout(hide, 150));
}

// ---- transaction dialog -------------------------------------------------------------
/** Add or edit a transaction. opts: { symbol, type, tx } */
export function openTxDialog({ symbol = '', type = 'buy', tx = null } = {}) {
  const t = tx || { symbol, type, date: today(), shares: '', price: '', fees: 0, note: '' };
  const d = openDialog(`
    <form class="dialog-body tx-form" novalidate>
      <div class="dialog-head">
        <h3>${tx ? 'Edit transaction' : 'Add transaction'}</h3>
        <button type="button" class="icon-btn" data-close aria-label="Close">✕</button>
      </div>
      <div class="segmented" role="radiogroup" aria-label="Type">
        <label><input type="radio" name="type" value="buy" ${t.type === 'buy' ? 'checked' : ''}/><span>Buy</span></label>
        <label><input type="radio" name="type" value="sell" ${t.type === 'sell' ? 'checked' : ''}/><span>Sell</span></label>
      </div>
      <div class="field">
        <label for="txSymbol">Symbol</label>
        <input id="txSymbol" name="symbol" value="${esc(t.symbol)}" placeholder="AAPL, or search “apple”" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="next" required />
        <div class="hint" id="txQuote"></div>
      </div>
      <div class="row">
        <div class="field"><label for="txShares">Shares</label>
          <input id="txShares" name="shares" type="number" inputmode="decimal" step="any" min="0" value="${esc(t.shares)}" enterkeyhint="next" required /></div>
        <div class="field"><label for="txPrice">Price per share</label>
          <input id="txPrice" name="price" type="number" inputmode="decimal" step="any" min="0" value="${esc(t.price)}" enterkeyhint="next" required /></div>
      </div>
      <div class="row">
        <div class="field"><label for="txDate">Date</label>
          <input id="txDate" name="date" type="date" value="${esc(t.date)}" max="${today()}" required /></div>
        <div class="field"><label for="txFees">Fees</label>
          <input id="txFees" name="fees" type="number" inputmode="decimal" step="any" min="0" value="${esc(t.fees || 0)}" /></div>
      </div>
      <div class="field"><label for="txNote">Note (optional)</label>
        <input id="txNote" name="note" maxlength="200" value="${esc(t.note || '')}" placeholder="e.g. long-term hold" /></div>
      <div class="tx-total"><span class="muted" id="txHeld"></span><span>Total <strong id="txTotal">—</strong></span></div>
      <p class="error" id="txError" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-close>Cancel</button>
        <button type="submit" class="btn primary">${tx ? 'Save' : 'Add'}</button>
      </div>
    </form>`, { className: 'tx-dialog' });

  const f = d.querySelector('form');
  const el = (id) => d.querySelector(`#${id}`);
  const typeOf = () => f.type.value;
  const sym = () => el('txSymbol').value.trim().toUpperCase();

  const update = () => {
    const sh = parseFloat(el('txShares').value), pr = parseFloat(el('txPrice').value), fe = parseFloat(el('txFees').value) || 0;
    const total = sh > 0 && pr >= 0 ? sh * pr + (typeOf() === 'buy' ? fe : -fe) : null;
    el('txTotal').textContent = total == null ? '—' : money(total);
    const s = sym();
    const date = el('txDate').value || today();
    if (SYMBOL_RE.test(s) && state.transactions.some((x) => x.symbol === s)) {
      const held = sharesHeldAt(state.transactions, s, date, state.splits[s], tx?.id) / splitFactor(state.splits[s], date);
      el('txHeld').textContent = `You held ${shares(held)} on ${date}`;
    } else el('txHeld').textContent = '';
    d.querySelector('.segmented').dataset.type = typeOf();
  };
  const showQuote = (s) => {
    const q = state.quotes[s];
    el('txQuote').innerHTML = q ? `${esc(q.name)} · ${money(q.price, q.currency)} ${changeHtml(q.change, q.changePercent)}` : '';
  };
  const loadQuote = async (s) => {
    if (!SYMBOL_RE.test(s)) return;
    if (!state.quotes[s]) {
      try {
        const { quotes } = await api(`/api/quotes?symbols=${encodeURIComponent(s)}`);
        if (quotes[0] && !quotes[0].error) state.quotes[s] = quotes[0];
      } catch { /* ignore */ }
    }
    showQuote(s);
    const q = state.quotes[s];
    if (q?.price != null && !el('txPrice').value && el('txDate').value === today()) el('txPrice').value = +q.price.toFixed(q.price < 1 ? 4 : 2);
    update();
  };

  attachSymbolSearch(el('txSymbol'), (s) => { loadQuote(s.symbol); el('txShares').focus(); });
  el('txSymbol').addEventListener('change', () => loadQuote(sym()));
  f.addEventListener('input', update);
  if (t.symbol) loadQuote(t.symbol);
  update();
  setTimeout(() => (t.symbol ? el('txShares') : el('txSymbol')).focus(), 50);

  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const err = el('txError');
    err.hidden = true;
    const next = {
      id: tx?.id ?? newId(),
      symbol: sym(),
      type: typeOf(),
      date: el('txDate').value,
      shares: parseFloat(el('txShares').value),
      price: parseFloat(el('txPrice').value),
      fees: parseFloat(el('txFees').value) || 0,
      ...(el('txNote').value.trim() ? { note: el('txNote').value.trim().slice(0, 200) } : {}),
    };
    const fail = (m) => { err.textContent = m; err.hidden = false; };
    if (!SYMBOL_RE.test(next.symbol)) return fail('Enter a valid ticker symbol.');
    if (!(next.shares > 0)) return fail('Shares must be greater than 0.');
    if (!(next.price >= 0)) return fail('Enter a valid price.');
    if (!next.date) return fail('Pick a date.');
    if (next.date > today()) return fail('The date can\'t be in the future.');
    const after = [...state.transactions.filter((x) => x.id !== next.id), next];
    const bad = findOversell(after, state.splits);
    if (bad) return fail(`This would leave you selling more ${bad.symbol} than you held on ${fmtDate(bad.date)}.`);
    upsertTransaction(next);
    d.close('ok');
    toast(tx ? 'Transaction updated' : `${next.type === 'buy' ? 'Bought' : 'Sold'} ${shares(next.shares)} ${next.symbol}`, { type: 'success' });
  });
}

// ---- price alert dialog -------------------------------------------------------------
export function openAlertDialog(symbol) {
  const q = state.quotes[symbol];
  const cur = q?.price;
  const d = openDialog(`
    <form class="dialog-body" novalidate>
      <div class="dialog-head"><h3>Price alert · ${esc(symbol)}</h3><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <p class="muted">Current price ${cur != null ? money(cur, q.currency) : '—'}. You'll get a notification when the price crosses your target while the app is open.</p>
      <div class="row">
        <div class="field"><label for="alOp">When price is</label>
          <select id="alOp"><option value="above">At or above</option><option value="below">At or below</option></select></div>
        <div class="field"><label for="alPrice">Target</label>
          <input id="alPrice" type="number" inputmode="decimal" step="any" min="0" required value="${cur != null ? +(cur * 1.05).toFixed(2) : ''}" /></div>
      </div>
      <div class="chips" id="alPresets">${cur != null ? [-10, -5, 5, 10].map((p) => `<button type="button" class="chip" data-p="${p}">${p > 0 ? '+' : ''}${p}%</button>`).join('') : ''}</div>
      <p class="error" id="alError" hidden></p>
      <div class="dialog-actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Create alert</button></div>
    </form>`, { className: 'small' });
  const op = $('#alOp', d), input = $('#alPrice', d);
  d.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => {
    const p = Number(b.dataset.p);
    input.value = +(cur * (1 + p / 100)).toFixed(2);
    op.value = p > 0 ? 'above' : 'below';
  });
  input.addEventListener('input', () => { if (cur != null && input.value) op.value = parseFloat(input.value) >= cur ? 'above' : 'below'; });
  d.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const target = parseFloat(input.value);
    if (!(target > 0)) { const err = $('#alError', d); err.textContent = 'Enter a target price.'; err.hidden = false; return; }
    addAlert({ symbol, op: op.value, price: target });
    d.close('ok');
    toast(`Alert set: ${symbol} ${op.value === 'above' ? '≥' : '≤'} ${fmtPrice(target)}`, { type: 'success' });
    if ('Notification' in window && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch { /* ignore */ }
    }
  });
}

// ---- search palette (⌘K / "/") ---------------------------------------------------------
export function openSearch() {
  if (document.querySelector('.search-dialog')) return;
  const d = openDialog(`
    <div class="search-box">
      <span class="search-icon" aria-hidden="true">⌕</span>
      <input id="paletteInput" placeholder="Search stocks, ETFs, crypto…" autocapitalize="characters" autocorrect="off" spellcheck="false" aria-label="Search symbols" enterkeyhint="go" />
      <kbd class="hide-mobile">esc</kbd>
      <button type="button" class="btn ghost small show-mobile" data-close>Cancel</button>
    </div>
    <ul class="palette" id="paletteList" role="listbox"></ul>`, { className: 'search-dialog' });
  const input = $('#paletteInput', d), list = $('#paletteList', d);
  let items = [], active = 0, timer;

  const go = (s) => {
    saveSettings({ recent: [s.symbol, ...settings.recent.filter((x) => x !== s.symbol)].slice(0, 8) });
    d.close('ok');
    location.hash = `#/s/${encodeURIComponent(s.symbol)}`;
  };
  const render = (heading) => {
    list.innerHTML = (heading ? `<li class="palette-head">${esc(heading)}</li>` : '') + (items.length ? items.map((s, i) => {
      const q = state.quotes[s.symbol];
      return `<li role="option" data-i="${i}" class="${i === active ? 'active' : ''}">
        <span class="sym">${esc(s.symbol)}</span><span class="nm">${esc(s.name || q?.name || '')}</span>
        <span class="px">${q ? `${money(q.price, q.currency)} ${changeHtml(null, q.changePercent)}` : esc(s.type || '')}</span></li>`;
    }).join('') : '<li class="palette-empty muted">No matches</li>');
    list.querySelectorAll('li[data-i]').forEach((li) => {
      li.onclick = () => go(items[li.dataset.i]);
      li.onpointermove = () => { if (active !== +li.dataset.i) { active = +li.dataset.i; list.querySelectorAll('li[data-i]').forEach((x) => x.classList.toggle('active', x === li)); } };
    });
  };
  const initial = () => {
    const recent = settings.recent.map((s) => ({ symbol: s }));
    const mine = [...openPositions().map((p) => p.symbol), ...state.watchlist].map((s) => ({ symbol: s }));
    const seen = new Set();
    items = [...recent, ...mine].filter((s) => !seen.has(s.symbol) && seen.add(s.symbol)).slice(0, 8);
    active = 0;
    render(recent.length ? 'Recent and yours' : 'Your stocks');
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) return initial();
    timer = setTimeout(async () => {
      let res = [];
      try { res = await searchSymbols(q); } catch { /* offline */ }
      if (input.value.trim() !== q) return;
      const upper = q.toUpperCase();
      // Typing an exact ticker always offers it, even if search doesn't know it.
      if (SYMBOL_RE.test(upper) && !res.some((r) => r.symbol === upper)) res.push({ symbol: upper, name: 'Go to symbol' });
      items = res; active = 0; render();
    }, 180);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      list.querySelectorAll('li[data-i]').forEach((li, i) => li.classList.toggle('active', i === active));
      list.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[active]) go(items[active]);
      else if (SYMBOL_RE.test(input.value.trim().toUpperCase())) go({ symbol: input.value.trim().toUpperCase() });
    }
  });
  initial();
  input.focus();
}
