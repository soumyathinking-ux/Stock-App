// Portfolio math (average-cost method). Pure functions: no DOM, no state, so
// they run in the browser and in the Node tests alike.
//
// Transactions: { id, symbol, type: 'buy'|'sell', shares, price, fees, date: 'YYYY-MM-DD' }
// Splits per symbol: [[date, ratio], ...]  (ratio 4 = 4-for-1)
// Dividends per symbol: [[exDate, amountPerShare], ...]  (amounts in today's share terms)
//
// Stock splits: a purchase of 1 share at $400 before a 4-for-1 split is treated
// as 4 shares at $100, so share counts and prices match today's quotes.

export const EPS = 1e-9;

/** Same day: buys before sells, then in the order entered. */
export const byDate = (a, b) => a.date.localeCompare(b.date) || (a.type === b.type ? 0 : a.type === 'buy' ? -1 : 1) || a.id - b.id;

/** Product of the split ratios that took effect after `date`. */
export function splitFactor(splits = [], date) {
  let f = 1;
  for (const [d, r] of splits || []) if (d > date && r > 0) f *= r;
  return f;
}

/** A transaction restated in today's share terms. */
export function adjust(t, splits) {
  const f = splitFactor(splits, t.date);
  return f === 1 ? t : { ...t, shares: t.shares * f, price: t.price / f };
}

const cashOf = (t) => (t.type === 'buy' ? t.shares * t.price + (t.fees || 0) : -(t.shares * t.price - (t.fees || 0)));

/** Open and closed positions: shares, cost basis, realized P/L. */
export function computePositions(transactions, splitsBy = {}) {
  const pos = new Map();
  for (const raw of [...transactions].sort(byDate)) {
    const t = adjust(raw, splitsBy[raw.symbol]);
    let p = pos.get(t.symbol);
    if (!p) pos.set(t.symbol, (p = { symbol: t.symbol, shares: 0, cost: 0, realized: 0, firstDate: t.date, buys: 0, sells: 0 }));
    if (t.type === 'buy') {
      p.shares += t.shares;
      p.cost += t.shares * t.price + (t.fees || 0);
      p.buys++;
    } else {
      const n = Math.min(t.shares, p.shares);
      const avg = p.shares > EPS ? p.cost / p.shares : 0;
      p.realized += n * t.price - (t.fees || 0) - n * avg;
      p.cost -= n * avg;
      p.shares -= n;
      p.sells++;
      if (p.shares < EPS) { p.shares = 0; p.cost = 0; }
    }
  }
  return [...pos.values()];
}

/** Shares of `symbol` held at the end of `date` (inclusive), in today's terms. */
export function sharesHeldAt(transactions, symbol, date, splits, excludeId) {
  let held = 0;
  for (const raw of transactions.filter((t) => t.symbol === symbol && t.id !== excludeId && t.date <= date).sort(byDate)) {
    const t = adjust(raw, splits);
    held = t.type === 'buy' ? held + t.shares : held - t.shares;
  }
  return held;
}

/**
 * Checks that no sell ever exceeds the shares held at the time.
 * Returns null if fine, else { symbol, date, short } for the first problem.
 */
export function findOversell(transactions, splitsBy = {}) {
  const held = {};
  for (const raw of [...transactions].sort(byDate)) {
    const t = adjust(raw, splitsBy[raw.symbol]);
    held[t.symbol] = (held[t.symbol] || 0) + (t.type === 'buy' ? t.shares : -t.shares);
    if (held[t.symbol] < -1e-6) return { symbol: t.symbol, date: t.date, short: -held[t.symbol] };
  }
  return null;
}

/** Dividends received: one entry per ex-date on which shares were held. */
export function dividendIncome(transactions, symbol, dividends = [], splits = []) {
  const txs = transactions.filter((t) => t.symbol === symbol).map((t) => adjust(t, splits)).sort(byDate);
  const out = [];
  let i = 0, shares = 0;
  for (const [exDate, perShare] of dividends || []) {
    // Shares bought before the ex-date earn the dividend.
    while (i < txs.length && txs[i].date < exDate) {
      const t = txs[i++];
      shares = t.type === 'buy' ? shares + t.shares : Math.max(0, shares - t.shares);
    }
    if (shares > EPS && perShare > 0) out.push({ symbol, date: exDate, perShare, shares, amount: perShare * shares });
  }
  return out;
}

/** History points [[ms, o, h, l, c, v] | [ms, c]] -> [[YYYY-MM-DD, close]] in exchange time. */
export function toDaily(points = [], gmtoffset = 0) {
  return points.map((p) => [new Date(p[0] + gmtoffset * 1000).toISOString().slice(0, 10), p.length > 2 ? p[4] : p[1]]);
}

/** Sorted, de-duplicated trading dates from several daily histories, on or after `from`. */
export function unionDates(histories, from = '') {
  const set = new Set();
  for (const h of histories) for (const [d] of h || []) if (d >= from) set.add(d);
  return [...set].sort();
}

/**
 * Portfolio value at the close of each date.
 *   histories: { symbol: [[date, close], ...] } (sorted, split-adjusted)
 * Returns [{ date, value, invested }], where `invested` is net cash put in
 * (purchases incl. fees minus sale proceeds) up to that date.
 */
export function valueSeries(transactions, histories, splitsBy, dates) {
  const txs = transactions.map((t) => adjust(t, splitsBy[t.symbol])).sort(byDate);
  const shares = {}, last = {}, idx = {};
  let ti = 0, invested = 0;
  return dates.map((d) => {
    while (ti < txs.length && txs[ti].date <= d) {
      const t = txs[ti++];
      const held = shares[t.symbol] || 0;
      if (t.type === 'buy') {
        shares[t.symbol] = held + t.shares;
        invested += cashOf(t);
      } else {
        const n = Math.min(t.shares, held);
        shares[t.symbol] = held - n;
        invested -= n * t.price - (t.fees || 0);
      }
      if (last[t.symbol] == null) last[t.symbol] = t.price;
    }
    let value = 0;
    for (const sym of Object.keys(shares)) {
      const h = histories[sym] || [];
      let k = idx[sym] || 0;
      while (k < h.length && h[k][0] <= d) last[sym] = h[k++][1];
      idx[sym] = k;
      if (shares[sym] > EPS) value += shares[sym] * (last[sym] ?? 0);
    }
    return { date: d, value, invested };
  });
}

/**
 * What the same money would be worth in a benchmark (e.g. the S&P 500):
 * starts at `startValue` on dates[0], then mirrors every later purchase and
 * sale as a purchase/sale of the benchmark on the same day.
 */
export function benchmarkSeries(transactions, bench, splitsBy, dates, startValue) {
  if (!bench?.length || !dates.length) return dates.map(() => null);
  const txs = transactions.map((t) => adjust(t, splitsBy[t.symbol])).filter((t) => t.date > dates[0]).sort(byDate);
  let k = 0, last = bench[0][1], ti = 0, units = null;
  return dates.map((d) => {
    while (k < bench.length && bench[k][0] <= d) last = bench[k++][1];
    if (units == null) units = last ? startValue / last : 0;
    while (ti < txs.length && txs[ti].date <= d) {
      const t = txs[ti++];
      if (last) units = Math.max(0, units + cashOf(t) / last);
    }
    return units * last;
  });
}

/** Gain over a stretch of a value series, net of money added or withdrawn. */
export function periodReturn(series) {
  if (!series?.length) return { gain: 0, percent: null };
  const a = series[0], b = series[series.length - 1];
  const flows = b.invested - a.invested;
  const gain = b.value - a.value - flows;
  const base = a.value + Math.max(0, flows);
  return { gain, percent: base > EPS ? (gain / base) * 100 : null };
}

/** Simple moving average aligned to `values` (null until enough points). */
export function sma(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/** Transactions as CSV (for spreadsheets). */
export function toCSV(transactions) {
  const rows = [['Date', 'Type', 'Symbol', 'Shares', 'Price', 'Fees', 'Total', 'Note']];
  for (const t of [...transactions].sort(byDate)) {
    const total = t.shares * t.price + (t.type === 'buy' ? 1 : -1) * (t.fees || 0);
    rows.push([t.date, t.type, t.symbol, t.shares, t.price, t.fees || 0, +total.toFixed(4), t.note || '']);
  }
  return rows.map((r) => r.map((v) => {
    let s = String(v);
    // Text starting like a formula is neutralised so spreadsheets don't run it.
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\n');
}
