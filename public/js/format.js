// Formatting helpers shared by every view.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');
export const sign = (n) => (n > 0 ? '+' : '');
export const ok = (n) => n != null && Number.isFinite(n);
export const arrow = (n) => (n > 0 ? '▲' : n < 0 ? '▼' : '');

const nf = new Map();
function fmt(opts) {
  const key = JSON.stringify(opts);
  if (!nf.has(key)) {
    try { nf.set(key, new Intl.NumberFormat(undefined, opts)); } catch { nf.set(key, new Intl.NumberFormat(undefined, { ...opts, style: 'decimal', currency: undefined })); }
  }
  return nf.get(key);
}

/** Price/amount in a currency. Small prices keep more decimals. */
export function money(n, currency = 'USD', { signed = false, amount = signed } = {}) {
  if (!ok(n)) return '—';
  const abs = Math.abs(n);
  const d = !amount && abs > 0 && abs < 1 ? 4 : 2;
  const s = fmt({ style: 'currency', currency: currency || 'USD', minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  return signed && n > 0 ? `+${s}` : s;
}
export function moneyCompact(n, currency = 'USD') {
  if (!ok(n)) return '—';
  if (Math.abs(n) < 100000) return money(n, currency);
  return fmt({ style: 'currency', currency: currency || 'USD', notation: 'compact', maximumFractionDigits: 2 }).format(n);
}
/** Short money for chart axes: $30,000 / $1.2M / $12.50. */
export function moneyAxis(n, currency = 'USD') {
  if (!ok(n)) return '';
  const abs = Math.abs(n);
  if (abs >= 1e6) return fmt({ style: 'currency', currency, notation: 'compact', maximumFractionDigits: 2 }).format(n);
  return fmt({ style: 'currency', currency, maximumFractionDigits: abs >= 1000 ? 0 : 2, minimumFractionDigits: abs >= 1000 ? 0 : 2 }).format(n);
}
export function num(n, d = 2) {
  if (!ok(n)) return '—';
  return fmt({ minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
}
/** Price without currency symbol (indices, yields). */
export function price(n) {
  if (!ok(n)) return '—';
  return num(n, Math.abs(n) < 1 ? 4 : 2);
}
export function pct(n, d = 2, { signed = true } = {}) {
  if (!ok(n)) return '—';
  return `${signed ? sign(n) : ''}${fmt({ minimumFractionDigits: d, maximumFractionDigits: d }).format(n)}%`;
}
/** A 0–1 ratio as a percentage. */
export const ratio = (n, d = 2) => (ok(n) ? pct(n * 100, d, { signed: false }) : '—');
export function compact(n) {
  if (!ok(n)) return '—';
  return fmt({ notation: 'compact', maximumFractionDigits: 2 }).format(n);
}
export const shares = (n) => (ok(n) ? fmt({ maximumFractionDigits: 6 }).format(n) : '—');

export function timeAgo(ms) {
  if (!ms) return '';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export function date(d, opts = { year: 'numeric', month: 'short', day: 'numeric' }) {
  if (!d) return '—';
  const t = typeof d === 'string' ? new Date(`${d}T12:00:00`) : new Date(d);
  return Number.isNaN(t.getTime()) ? '—' : t.toLocaleDateString(undefined, opts);
}

/** Change line like "+1.23 (+0.45%)" with arrow, coloured by direction. */
export function changeHtml(change, changePercent, { currency, money: asMoney = false } = {}) {
  if (!ok(change) && !ok(changePercent)) return '<span class="muted">—</span>';
  const c = change ?? changePercent;
  const abs = ok(change) ? (asMoney ? money(change, currency, { signed: true }) : `${sign(change)}${price(change)}`) : '';
  return `<span class="${cls(c)}"><span class="arrow" aria-hidden="true">${arrow(c)}</span> ${abs}${ok(changePercent) ? ` (${pct(changePercent)})` : ''}</span>`;
}

export const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
export const isMobile = () => matchMedia('(max-width: 720px)').matches;
export const SYMBOL_RE = /^[A-Z0-9.^=\-]{1,20}$/;
