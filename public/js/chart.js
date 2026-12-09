// Charts: an interactive canvas price chart (line / candles / volume /
// overlays / crosshair) plus small SVG helpers (sparklines, donut, bars).
import { esc, num, compact, ok } from './format.js';
import { cssVar } from './ui.js';

// Categorical series colours in a fixed order (validated for colour-blind
// separation; see README). CSS variables --s1..--s8 switch with the theme.
export const SERIES = ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7', '--s8'];

function niceStep(range, count) {
  const raw = range / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

/**
 * Interactive price chart on a <canvas>.
 *
 *   const chart = new PriceChart(container, { onHover: (i) => ... });
 *   chart.set({
 *     points: [{ t, o, h, l, c, v }],      // required
 *     type: 'line' | 'candle',
 *     volume: true,                       // volume bars along the bottom
 *     baseline: 123.4,                    // dashed reference line (previous close)
 *     overlays: [{ label, color: '--s2', values: [..], dash: [4, 3] }],
 *     extended: [false, true, ...],       // bars outside regular hours (drawn muted)
 *     color: '--s1',                      // fixed line colour (default: up/down)
 *     fmtY, fmtX, fmtTip,                 // axis/tooltip formatters
 *   });
 */
export class PriceChart {
  constructor(container, { onHover } = {}) {
    this.el = container;
    this.el.classList.add('chart-box');
    this.canvas = document.createElement('canvas');
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('role', 'img');
    this.tip = document.createElement('div');
    this.tip.className = 'tooltip';
    this.tip.hidden = true;
    this.el.append(this.canvas, this.tip);
    this.onHover = onHover;
    this.data = null;
    this.message = 'Loading…';
    this.hover = null;

    const at = (e) => {
      const L = this.layout;
      if (!L) return null;
      const x = e.clientX - this.canvas.getBoundingClientRect().left;
      return Math.max(0, Math.min(L.n - 1, Math.floor(((x - L.l) / L.pw) * L.n)));
    };
    const move = (e) => this.setHover(at(e));
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerdown', move);
    // Touch fires pointerleave right after pointerup; only clear at once for a mouse.
    this.canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.setHover(null); });
    this.canvas.addEventListener('pointercancel', () => this.setHover(null));
    this.canvas.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'mouse') { clearTimeout(this.clearTimer); this.clearTimer = setTimeout(() => this.setHover(null), 1500); }
    });
    this.canvas.addEventListener('keydown', (e) => {
      const n = this.layout?.n;
      if (!n) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const cur = this.hover ?? n - 1;
        this.setHover(Math.max(0, Math.min(n - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1))));
      } else if (e.key === 'Escape') this.setHover(null);
    });
    this.canvas.addEventListener('blur', () => this.setHover(null));

    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(this.el);
    this.onTheme = () => this.draw();
    window.addEventListener('themechange', this.onTheme);
  }

  set(data) {
    this.data = data;
    this.hover = null;
    this.message = '';
    this.canvas.setAttribute('aria-label', data?.label || 'Price chart. Use the arrow keys to read values.');
    this.draw();
  }
  setMessage(msg) { this.data = null; this.message = msg; this.hover = null; this.draw(); }
  setHover(i) {
    if (i === this.hover) return;
    this.hover = i;
    this.draw();
    this.onHover?.(i);
  }
  destroy() {
    this.ro.disconnect();
    window.removeEventListener('themechange', this.onTheme);
    clearTimeout(this.clearTimer);
  }

  draw() {
    const { canvas, el } = this;
    const dpr = window.devicePixelRatio || 1;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const muted = cssVar('--muted'), grid = cssVar('--grid'), axis = cssVar('--border'), text = cssVar('--text');
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';

    const d = this.data;
    const pts = d?.points;
    if (!pts || pts.length < 2) {
      this.layout = null;
      ctx.fillStyle = muted; ctx.textAlign = 'center';
      ctx.fillText(this.message || 'No data for this period', w / 2, h / 2);
      this.tip.hidden = true;
      return;
    }

    const n = pts.length;
    const fmtY = d.fmtY || ((v) => num(v, Math.abs(v) >= 10000 ? 0 : 2));
    const candle = d.type === 'candle';
    const overlays = (d.overlays || []).filter((o) => o.values?.some(ok));

    // Y range from what is drawn.
    let min = Infinity, max = -Infinity;
    for (const p of pts) { const lo = candle ? p.l : p.c, hi = candle ? p.h : p.c; if (lo < min) min = lo; if (hi > max) max = hi; }
    for (const o of overlays) for (const v of o.values) if (ok(v)) { if (v < min) min = v; if (v > max) max = v; }
    if (ok(d.baseline)) { min = Math.min(min, d.baseline); max = Math.max(max, d.baseline); }
    if (min === max) { min -= 1; max += 1; }
    const span = max - min;
    min -= span * 0.06; max += span * 0.06;

    // Ticks and the right-hand axis width.
    const plotGuess = h - 34;
    const step = niceStep(max - min, Math.max(2, Math.min(6, Math.floor(plotGuess / 48))));
    const ticks = [];
    for (let v = Math.ceil(min / step) * step; v <= max; v += step) ticks.push(+v.toPrecision(12));
    const labelW = Math.max(...ticks.map((v) => ctx.measureText(fmtY(v)).width));
    const L = { l: 2, r: Math.ceil(labelW) + 12, t: 10, b: 22, n };
    L.pw = w - L.l - L.r;
    const volH = d.volume && pts.some((p) => p.v > 0) ? Math.min(60, (h - L.t - L.b) * 0.18) : 0;
    L.ph = h - L.t - L.b - (volH ? volH + 6 : 0);
    this.layout = L;
    const X = (i) => L.l + (i + 0.5) * (L.pw / n);
    const Y = (v) => L.t + (1 - (v - min) / (max - min)) * L.ph;

    // Grid + y labels.
    ctx.lineWidth = 1;
    ctx.textAlign = 'left';
    for (const v of ticks) {
      const y = Math.round(Y(v)) + 0.5;
      ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(L.l, y); ctx.lineTo(w - L.r, y); ctx.stroke();
      ctx.fillStyle = muted; ctx.fillText(fmtY(v), w - L.r + 8, y + 4);
    }
    // X labels at evenly spaced bars.
    if (d.fmtX) {
      ctx.textAlign = 'center';
      ctx.fillStyle = muted;
      const count = Math.max(2, Math.min(7, Math.floor(L.pw / 90)));
      let lastRight = -Infinity;
      for (let k = 0; k < count; k++) {
        const i = Math.round((k / (count - 1)) * (n - 1));
        const label = d.fmtX(pts[i].t, i);
        const tw = ctx.measureText(label).width;
        const x = Math.min(Math.max(X(i), L.l + tw / 2), w - L.r - tw / 2);
        if (x - tw / 2 < lastRight + 8) continue;
        ctx.fillText(label, x, h - 6);
        lastRight = x + tw / 2;
      }
    }

    const upColor = cssVar('--up'), downColor = cssVar('--down');
    const ref = ok(d.baseline) ? d.baseline : pts[0].c;
    const lineColor = d.color ? cssVar(d.color) : pts[n - 1].c >= ref ? upColor : downColor;

    // Volume.
    if (volH) {
      const vmax = Math.max(...pts.map((p) => p.v || 0)) || 1;
      const bw = Math.max(1, (L.pw / n) * 0.7);
      const base = h - L.b;
      ctx.globalAlpha = 0.35;
      pts.forEach((p, i) => {
        if (!p.v) return;
        ctx.fillStyle = (i ? p.c >= pts[i - 1].c : p.c >= p.o) ? upColor : downColor;
        const bh = (p.v / vmax) * volH;
        ctx.fillRect(X(i) - bw / 2, base - bh, bw, bh);
      });
      ctx.globalAlpha = 1;
    }

    // Baseline (previous close).
    if (ok(d.baseline)) {
      const y = Math.round(Y(d.baseline)) + 0.5;
      ctx.strokeStyle = muted; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(L.l, y); ctx.lineTo(w - L.r, y); ctx.stroke();
      ctx.setLineDash([]);
    }

    // Overlays (moving averages, comparison, benchmark).
    for (const o of overlays) {
      ctx.strokeStyle = cssVar(o.color || '--s2');
      ctx.lineWidth = o.width || 1.5;
      ctx.setLineDash(o.dash || []);
      ctx.beginPath();
      let started = false;
      o.values.forEach((v, i) => {
        if (!ok(v)) { started = false; return; }
        if (started) ctx.lineTo(X(i), Y(v)); else { ctx.moveTo(X(i), Y(v)); started = true; }
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Main series.
    if (candle) {
      const bw = Math.max(1, Math.min(14, (L.pw / n) * 0.65));
      pts.forEach((p, i) => {
        const x = Math.round(X(i)) + 0.5;
        const c = p.c >= p.o ? upColor : downColor;
        ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, Y(p.h)); ctx.lineTo(x, Y(p.l)); ctx.stroke();
        const top = Y(Math.max(p.o, p.c)), bot = Y(Math.min(p.o, p.c));
        ctx.fillRect(x - bw / 2, top, bw, Math.max(1, bot - top));
      });
    } else {
      const ext = d.extended;
      // Fill under the regular-hours line.
      const grad = ctx.createLinearGradient(0, L.t, 0, L.t + L.ph);
      grad.addColorStop(0, hexAlpha(lineColor, 0.22));
      grad.addColorStop(1, hexAlpha(lineColor, 0));
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(X(i), Y(p.c)) : ctx.moveTo(X(i), Y(p.c))));
      ctx.lineTo(X(n - 1), L.t + L.ph); ctx.lineTo(X(0), L.t + L.ph); ctx.closePath();
      ctx.fillStyle = grad; ctx.fill();
      // Line, muted where outside regular hours.
      ctx.lineWidth = 2; ctx.lineJoin = 'round';
      for (let i = 1; i < n; i++) {
        const isExt = ext && (ext[i] || ext[i - 1]);
        ctx.strokeStyle = isExt ? muted : lineColor;
        ctx.beginPath(); ctx.moveTo(X(i - 1), Y(pts[i - 1].c)); ctx.lineTo(X(i), Y(pts[i].c)); ctx.stroke();
      }
    }

    // Crosshair + tooltip.
    const i = this.hover;
    if (i == null || i < 0 || i >= n) { this.tip.hidden = true; return; }
    const p = pts[i], x = X(i), y = Y(p.c);
    ctx.strokeStyle = muted; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, L.t); ctx.lineTo(Math.round(x) + 0.5, h - L.b); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(L.l, Math.round(y) + 0.5); ctx.lineTo(w - L.r, Math.round(y) + 0.5); ctx.stroke();
    ctx.setLineDash([]);
    // Value tag on the axis.
    const tag = fmtY(p.c);
    ctx.fillStyle = text;
    const tw = ctx.measureText(tag).width + 10;
    ctx.fillRect(w - L.r + 2, y - 9, tw, 18);
    ctx.fillStyle = cssVar('--panel'); ctx.textAlign = 'left';
    ctx.fillText(tag, w - L.r + 7, y + 4);
    // Dots on every series.
    for (const o of overlays) {
      const v = o.values[i];
      if (!ok(v)) continue;
      dot(ctx, x, Y(v), cssVar(o.color || '--s2'), cssVar('--panel'));
    }
    if (!candle) dot(ctx, x, y, d.extended?.[i] ? muted : lineColor, cssVar('--panel'));

    const tip = this.tip;
    tip.hidden = false;
    tip.innerHTML = d.fmtTip ? d.fmtTip(i) : defaultTip(p, d, i, overlays);
    const tipW = tip.offsetWidth;
    const left = x + 14 + tipW < w - L.r ? x + 14 : x - 14 - tipW;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${L.t}px`;
  }
}

function defaultTip(p, d, i, overlays) {
  const when = d.fmtDate ? d.fmtDate(p.t) : new Date(p.t).toLocaleString();
  const f = d.fmtY || ((v) => num(v));
  const rows = d.type === 'candle'
    ? `<div class="tip-grid"><span>O</span><b>${f(p.o)}</b><span>H</span><b>${f(p.h)}</b><span>L</span><b>${f(p.l)}</b><span>C</span><b>${f(p.c)}</b></div>`
    : `<b>${f(p.c)}</b>`;
  const extra = overlays.filter((o) => ok(o.values[i]))
    .map((o) => `<div class="tip-row"><i class="sw" style="background:var(${o.color || '--s2'})"></i>${esc(o.label)} <b>${(o.fmt || f)(o.values[i])}</b></div>`).join('');
  const vol = d.volume && p.v ? `<div class="muted">Vol ${compact(p.v)}</div>` : '';
  return `<div class="muted">${esc(when)}</div>${rows}${extra}${vol}`;
}

function dot(ctx, x, y, color, ring) {
  ctx.fillStyle = ring; ctx.beginPath(); ctx.arc(x, y, 5.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
}

function hexAlpha(color, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  return `#${m[1]}${Math.round(a * 255).toString(16).padStart(2, '0')}`;
}

// ---- SVG helpers ---------------------------------------------------------------

/** Tiny line chart. `baseline` draws a dotted reference (e.g. previous close). */
export function sparkSvg(values, { up = true, baseline } = {}) {
  const W = 100, H = 30;
  if (!values || values.length < 2) return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"></svg>`;
  let min = Math.min(...values), max = Math.max(...values);
  if (ok(baseline)) { min = Math.min(min, baseline); max = Math.max(max, baseline); }
  const span = max - min || 1;
  const Y = (v) => (H - 2 - ((v - min) / span) * (H - 4)).toFixed(2);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * W).toFixed(2)} ${Y(v)}`).join('');
  const base = ok(baseline) ? `<line class="base" x1="0" x2="${W}" y1="${Y(baseline)}" y2="${Y(baseline)}"/>` : '';
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${base}<path class="${up ? 'up' : 'down'}" d="${d}"/></svg>`;
}

/** Donut chart. slices: [{ label, value, color: '--s1' }] */
export function donutSvg(slices, { size = 160, thickness = 22, center = '' } = {}) {
  const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  const r = (size - thickness) / 2, c = 2 * Math.PI * r;
  let offset = 0;
  const gap = slices.length > 1 ? 2 : 0; // surface gap between segments
  const arcs = total > 0 ? slices.map((s, i) => {
    const len = (Math.max(0, s.value) / total) * c;
    const seg = `<circle class="seg" data-i="${i}" r="${r}" cx="${size / 2}" cy="${size / 2}" fill="none" stroke="var(${s.color})" stroke-width="${thickness}"
      stroke-dasharray="${Math.max(0, len - gap).toFixed(2)} ${(c - Math.max(0, len - gap)).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"
      transform="rotate(-90 ${size / 2} ${size / 2})"><title>${esc(s.label)}: ${((s.value / total) * 100).toFixed(1)}%</title></circle>`;
    offset += len;
    return seg;
  }).join('') : `<circle r="${r}" cx="${size / 2}" cy="${size / 2}" fill="none" stroke="var(--grid)" stroke-width="${thickness}"/>`;
  return `<svg class="donut" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Allocation chart">${arcs}${center}</svg>`;
}

/**
 * Grouped vertical bars for a few periods (e.g. revenue and earnings by year).
 * groups: [{ label, values: [n, n] }], series: [{ label, color }]
 */
export function barsSvg(groups, series, { fmt = compact, height = 160 } = {}) {
  const W = 320, H = height, padB = 20, padT = 16;
  const all = groups.flatMap((g) => g.values).filter(ok);
  if (!all.length) return '';
  const max = Math.max(0, ...all), min = Math.min(0, ...all);
  const span = max - min || 1;
  const Y = (v) => padT + (1 - (v - min) / span) * (H - padT - padB);
  const gw = W / groups.length;
  const bw = Math.min(26, (gw - 12) / series.length - 2);
  let out = `<line class="axis" x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}"/>`;
  groups.forEach((g, gi) => {
    const x0 = gi * gw + (gw - series.length * (bw + 2)) / 2;
    g.values.forEach((v, si) => {
      if (!ok(v)) return;
      const x = x0 + si * (bw + 2);
      const y = Math.min(Y(v), Y(0)), hgt = Math.max(1, Math.abs(Y(v) - Y(0)));
      out += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${hgt.toFixed(1)}" rx="3" fill="var(${series[si].color})"><title>${esc(series[si].label)} ${esc(g.label)}: ${esc(fmt(v))}</title></rect>`;
    });
    out += `<text x="${(gi * gw + gw / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">${esc(g.label)}</text>`;
  });
  return `<svg class="bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.label).join(' and '))} by period">${out}</svg>`;
}

/** Position of `value` between low and high as a thin track with a marker. */
export function rangeBar(low, high, value, { lowLabel, highLabel } = {}) {
  if (![low, high, value].every(ok) || high <= low) return '<span class="muted">—</span>';
  const p = Math.max(0, Math.min(100, ((value - low) / (high - low)) * 100));
  return `<div class="range-bar" title="${p.toFixed(0)}% of the way from low to high">
    <div class="track"><i style="left:${p.toFixed(1)}%"></i></div>
    <div class="ends"><span>${esc(lowLabel ?? num(low))}</span><span>${esc(highLabel ?? num(high))}</span></div>
  </div>`;
}
