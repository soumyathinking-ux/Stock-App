// Small UI building blocks: toasts, dialogs, theme.
import { esc } from './format.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---- toasts ------------------------------------------------------------------
export function toast(message, { type = '', action, timeout = 4000 } = {}) {
  let box = $('#toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${esc(message)}</span>${action ? `<button class="toast-action">${esc(action.label)}</button>` : ''}`;
  const close = () => { el.classList.add('leaving'); setTimeout(() => el.remove(), 200); };
  if (action) el.querySelector('button').onclick = () => { action.run(); close(); };
  box.append(el);
  setTimeout(close, action ? timeout * 1.5 : timeout);
  return close;
}

// ---- dialogs -------------------------------------------------------------------
/** Opens a modal <dialog> with the given inner HTML. Returns the element. */
export function openDialog(html, { className = '', onClose } = {}) {
  const d = document.createElement('dialog');
  d.className = `dialog ${className}`;
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener('close', () => { onClose?.(d.returnValue); d.remove(); });
  // Click on the backdrop closes.
  d.addEventListener('pointerdown', (e) => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close('cancel');
  });
  d.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => d.close('cancel')));
  d.showModal();
  return d;
}

/** Promise<boolean>: replacement for window.confirm(). */
export function confirmDialog({ title, message, ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const d = openDialog(`
      <form method="dialog" class="dialog-body">
        <h3>${esc(title)}</h3>
        ${message ? `<p class="muted pre">${esc(message)}</p>` : ''}
        <div class="dialog-actions">
          ${cancel ? `<button class="btn" value="cancel">${esc(cancel)}</button>` : ''}
          <button class="btn ${danger ? 'danger' : 'primary'}" value="ok" autofocus>${esc(ok)}</button>
        </div>
      </form>`, { className: 'small', onClose: (v) => resolve(v === 'ok') });
    d.querySelector('[autofocus]')?.focus();
  });
}
export const alertDialog = (title, message) => confirmDialog({ title, message, cancel: '' });

// ---- theme -----------------------------------------------------------------------
const SETTINGS_KEY = 'stockapp.settings';
export const settings = (() => {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch { /* ignore */ }
  return {
    theme: 'system', chartType: 'line', volume: true, sma50: false, sma200: false, compare: false,
    benchmark: true, holdingsSort: 'value', recent: [], ...s,
  };
})();
export function saveSettings(patch) {
  Object.assign(settings, patch);
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
}

export function applyTheme(theme = settings.theme) {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme; else root.dataset.theme = theme;
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#0d0f14' : '#ffffff'));
  window.dispatchEvent(new Event('themechange'));
}

export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
