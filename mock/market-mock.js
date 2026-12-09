// Fake market data for `npm run demo` (MOCK=1): answers every /api route with
// deterministic, realistic-looking data so the app works fully offline.
'use strict';

const SYMBOL_RE = /^[A-Za-z0-9.^=\-]{1,20}$/;
const DAY = 86_400_000;

// name, price, type, sector, industry, dividend per quarter, splits
const KNOWN = {
  '^GSPC': ['S&P 500', 6052, 'INDEX'], '^DJI': ['Dow Jones Industrial Average', 44120, 'INDEX'],
  '^IXIC': ['NASDAQ Composite', 19736, 'INDEX'], '^RUT': ['Russell 2000', 2391, 'INDEX'],
  '^VIX': ['CBOE Volatility Index', 14.2, 'INDEX'], '^TNX': ['CBOE 10-Year Treasury Yield', 4.21, 'INDEX'],
  'GC=F': ['Gold Futures', 2684, 'FUTURE'], 'BTC-USD': ['Bitcoin USD', 98120, 'CRYPTOCURRENCY'],
  AAPL: ['Apple Inc.', 243.1, 'EQUITY', 'Technology', 'Consumer Electronics', 0.25, [['2020-08-31', 4]]],
  MSFT: ['Microsoft Corporation', 446.2, 'EQUITY', 'Technology', 'Software - Infrastructure', 0.83],
  NVDA: ['NVIDIA Corporation', 138.6, 'EQUITY', 'Technology', 'Semiconductors', 0.01, [['2021-07-20', 4], ['2024-06-10', 10]]],
  GOOGL: ['Alphabet Inc.', 176.3, 'EQUITY', 'Communication Services', 'Internet Content & Information', 0.2],
  AMZN: ['Amazon.com, Inc.', 227.0, 'EQUITY', 'Consumer Cyclical', 'Internet Retail'],
  META: ['Meta Platforms, Inc.', 613.6, 'EQUITY', 'Communication Services', 'Internet Content & Information', 0.5],
  TSLA: ['Tesla, Inc.', 389.2, 'EQUITY', 'Consumer Cyclical', 'Auto Manufacturers', 0, [['2020-08-31', 5], ['2022-08-25', 3]]],
  JPM: ['JPMorgan Chase & Co.', 243.8, 'EQUITY', 'Financial Services', 'Banks - Diversified', 1.25],
  V: ['Visa Inc.', 316.5, 'EQUITY', 'Financial Services', 'Credit Services', 0.59],
  KO: ['The Coca-Cola Company', 63.1, 'EQUITY', 'Consumer Defensive', 'Beverages - Non-Alcoholic', 0.485],
  XOM: ['Exxon Mobil Corporation', 111.4, 'EQUITY', 'Energy', 'Oil & Gas Integrated', 0.99],
  UNH: ['UnitedHealth Group Incorporated', 512.0, 'EQUITY', 'Healthcare', 'Healthcare Plans', 2.1],
  COST: ['Costco Wholesale Corporation', 990.0, 'EQUITY', 'Consumer Defensive', 'Discount Stores', 1.16],
  AMD: ['Advanced Micro Devices, Inc.', 128.9, 'EQUITY', 'Technology', 'Semiconductors'],
  NFLX: ['Netflix, Inc.', 912.5, 'EQUITY', 'Communication Services', 'Entertainment'],
  PLTR: ['Palantir Technologies Inc.', 72.4, 'EQUITY', 'Technology', 'Software - Infrastructure'],
  SPY: ['SPDR S&P 500 ETF Trust', 604.7, 'ETF', '', '', 1.76],
  QQQ: ['Invesco QQQ Trust', 529.9, 'ETF', '', '', 0.68],
  DIA: ['SPDR Dow Jones Industrial Average ETF', 441.2, 'ETF', '', '', 1.6],
  VTI: ['Vanguard Total Stock Market ETF', 298.6, 'ETF', '', '', 0.95],
  XLK: ['Technology Select Sector SPDR', 241.2, 'ETF'], XLF: ['Financial Select Sector SPDR', 50.4, 'ETF'],
  XLV: ['Health Care Select Sector SPDR', 141.9, 'ETF'], XLY: ['Consumer Discretionary Select Sector SPDR', 229.5, 'ETF'],
  XLP: ['Consumer Staples Select Sector SPDR', 80.7, 'ETF'], XLE: ['Energy Select Sector SPDR', 92.3, 'ETF'],
  XLI: ['Industrial Select Sector SPDR', 139.6, 'ETF'], XLB: ['Materials Select Sector SPDR', 90.1, 'ETF'],
  XLU: ['Utilities Select Sector SPDR', 79.5, 'ETF'], XLRE: ['Real Estate Select Sector SPDR', 43.6, 'ETF'],
  XLC: ['Communication Services Select Sector SPDR', 98.8, 'ETF'],
};

function seeded(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 4294967296);
}
const gauss = (rnd) => (rnd() + rnd() + rnd() + rnd() - 2) * 1.22;

function info(symbol) {
  const k = KNOWN[symbol];
  if (k) return { name: k[0], base: k[1], type: k[2], sector: k[3] || '', industry: k[4] || '', div: k[5] || 0, splits: k[6] || [] };
  const r = seeded(symbol)();
  return { name: `${symbol} Holdings Inc.`, base: 15 + r * 300, type: 'EQUITY', sector: 'Industrials', industry: 'Conglomerates', div: 0, splits: [] };
}
const vol = (symbol) => (symbol === 'BTC-USD' ? 0.03 : symbol === '^VIX' ? 0.05 : symbol.startsWith('^') ? 0.009 : info(symbol).type === 'ETF' ? 0.01 : 0.018);

// US market hours in UTC (ignores DST shifts and holidays: it's demo data).
const HOUR = 3600_000;
const isWeekday = (day) => { const d = new Date(day).getUTCDay(); return d !== 0 && d !== 6; };
const utcMidnight = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const times = (day) => ({ day, pre: day + 9 * HOUR, open: day + 14.5 * HOUR, close: day + 21 * HOUR, post: day + 25 * HOUR });
// The most recent session that has opened.
function sessionFor(now = Date.now()) {
  let day = utcMidnight(now);
  while (!isWeekday(day) || times(day).open > now) day -= DAY;
  return times(day);
}
function marketState(symbol, now = Date.now()) {
  if (symbol === 'BTC-USD') return 'REGULAR';
  const day = utcMidnight(now);
  if (!isWeekday(day) && !isWeekday(day - DAY)) return 'CLOSED';
  const t = times(isWeekday(day) ? day : day - DAY);
  const y = times(day - DAY); // previous day's post-market runs past midnight UTC
  if (isWeekday(day - DAY) && now < y.post) return 'POST';
  if (!isWeekday(day)) return 'CLOSED';
  if (now >= t.open && now < t.close) return 'REGULAR';
  if (now >= t.pre && now < t.open) return 'PRE';
  if (now >= t.close && now < t.post) return 'POST';
  return 'CLOSED';
}

// ~10 years of business-day closes ending at "today's" price (split-adjusted).
const dailyCache = new Map();
function daily(symbol) {
  const key = symbol + new Date().toISOString().slice(0, 10);
  if (dailyCache.has(key)) return dailyCache.get(key);
  const { base } = info(symbol);
  const rnd = seeded(symbol + 'daily');
  const s = sessionFor();
  const days = [];
  for (let t = s.day; days.length < 2600; t -= DAY) {
    if (isWeekday(t)) days.push(t + 14.5 * HOUR);
  }
  days.reverse();
  const v = vol(symbol);
  const drift = symbol === '^VIX' || symbol === '^TNX' ? 0 : 0.0004;
  // Walk backwards from today's price.
  const closes = new Array(days.length);
  closes[days.length - 1] = base * (1 + (seeded(symbol + s.day)() - 0.45) * v * 2);
  for (let i = days.length - 2; i >= 0; i--) closes[i] = closes[i + 1] / (1 + drift + gauss(rnd) * v);
  const bars = days.map((t, i) => {
    const c = closes[i], o = i ? closes[i - 1] * (1 + gauss(rnd) * v * 0.3) : c;
    const h = Math.max(o, c) * (1 + rnd() * v * 0.6), l = Math.min(o, c) * (1 - rnd() * v * 0.6);
    return [t, o, h, l, c, Math.round((2e6 + rnd() * 6e7) * (symbol.startsWith('^') ? 40 : 1))];
  });
  dailyCache.clear();
  dailyCache.set(key, bars);
  return bars;
}

function intraday(symbol, days, stepMin) {
  const bars = daily(symbol);
  const out = [];
  const rnd = seeded(symbol + 'intra' + days);
  const v = vol(symbol) / Math.sqrt(78);
  const state = marketState(symbol);
  const now = Date.now();
  for (let d = Math.max(0, bars.length - days); d < bars.length; d++) {
    const prev = d ? bars[d - 1][4] : bars[d][1];
    const close = bars[d][4];
    const open = bars[d][0];
    const n = Math.round(390 / stepMin);
    const walk = [prev];
    for (let i = 1; i <= n; i++) walk.push(walk[i - 1] * (1 + gauss(rnd) * v * Math.sqrt(stepMin / 5)));
    const adj = (close - walk[n]) / n;
    for (let i = 0; i < n; i++) {
      const t = open + i * stepMin * 60_000;
      if (t > now) break;
      const c = walk[i + 1] + adj * (i + 1);
      const o = walk[i] + adj * i;
      out.push([t, o, Math.max(o, c) * (1 + rnd() * v), Math.min(o, c) * (1 - rnd() * v), c, Math.round(1e5 + rnd() * 2e6)]);
    }
  }
  // After-hours bars for the 1D chart.
  if (days === 1 && (state === 'POST' || state === 'CLOSED') && !symbol.startsWith('^') && symbol !== 'BTC-USD') {
    const s = sessionFor();
    let p = bars[bars.length - 1][4];
    for (let t = s.close; t < Math.min(s.post, now); t += stepMin * 60_000) {
      const c = p * (1 + gauss(rnd) * v * 0.6);
      out.push([t, p, Math.max(p, c), Math.min(p, c), c, Math.round(2e4 + rnd() * 2e5)]);
      p = c;
    }
  }
  return out;
}

function quote(symbol) {
  const i = info(symbol);
  const bars = daily(symbol);
  const last = bars[bars.length - 1], prev = bars[bars.length - 2];
  const day = intraday(symbol, 1, 5);
  const s = sessionFor();
  const regular = day.filter((b) => b[0] < s.close);
  const post = day.filter((b) => b[0] >= s.close);
  const price = last[4];
  const state = marketState(symbol);
  const ext = post.length && state !== 'REGULAR' ? post[post.length - 1][4] : null;
  const yearBars = bars.slice(-252);
  return {
    symbol, name: i.name, shortName: i.name, type: i.type, currency: 'USD',
    exchange: symbol.startsWith('^') ? 'Index' : i.type === 'CRYPTOCURRENCY' ? 'CCC' : 'NasdaqGS',
    price, previousClose: prev[4], change: price - prev[4], changePercent: ((price - prev[4]) / prev[4]) * 100,
    dayHigh: Math.max(...regular.map((b) => b[2]), price), dayLow: Math.min(...regular.map((b) => b[3]), price),
    volume: last[5], fiftyTwoWeekHigh: Math.max(...yearBars.map((b) => b[2])), fiftyTwoWeekLow: Math.min(...yearBars.map((b) => b[3])),
    marketTime: Date.now(), marketState: state,
    extended: ext ? { session: 'post', price: ext, change: ext - price, changePercent: ((ext - price) / price) * 100, time: post[post.length - 1][0] } : null,
    spark: regular.map((b) => b[4]),
  };
}

const RANGE_DAYS = { '1mo': 22, '3mo': 64, '6mo': 126, '1y': 252, '2y': 504, '5y': 1260, '10y': 2520, max: 2600 };
function history(symbol, range, interval) {
  const i = info(symbol);
  let points;
  if (range === '1d') points = intraday(symbol, 1, 5);
  else if (range === '5d') points = intraday(symbol, 5, 15);
  else {
    const bars = daily(symbol);
    let n = RANGE_DAYS[range];
    if (range === 'ytd') {
      const jan1 = Date.UTC(new Date().getUTCFullYear(), 0, 1);
      n = bars.filter((b) => b[0] >= jan1).length;
    }
    points = bars.slice(-(n || 22));
    const step = interval === '1wk' ? 5 : interval === '1mo' ? 21 : 1;
    if (step > 1) {
      const grouped = [];
      for (let k = points.length - 1; k >= 0; k -= step) {
        const g = points.slice(Math.max(0, k - step + 1), k + 1);
        grouped.unshift([g[0][0], g[0][1], Math.max(...g.map((b) => b[2])), Math.min(...g.map((b) => b[3])), g[g.length - 1][4], g.reduce((s, b) => s + b[5], 0)]);
      }
      points = grouped;
    }
  }
  const bars = daily(symbol);
  const prevIdx = bars.findIndex((b) => b[0] >= points[0]?.[0]);
  const s = sessionFor();
  const ev = events(symbol);
  const from = new Date(points[0]?.[0] || 0).toISOString().slice(0, 10);
  return {
    symbol, range, interval, currency: 'USD', gmtoffset: -18000,
    previousClose: range === '1d' ? bars[bars.length - 2][4] : bars[Math.max(0, prevIdx - 1)][4],
    regular: range === '1d' ? { start: s.open, end: s.close } : null,
    points: points.map((p) => p.map((v, k) => (k === 0 || k === 5 ? v : +v.toFixed(4)))),
    dividends: ev.dividends.filter((d) => d[0] >= from),
    splits: ev.splits.filter((d) => d[0] >= from),
    name: i.name,
  };
}

function events(symbol) {
  const i = info(symbol);
  const dividends = [];
  if (i.div) {
    const start = new Date(Date.now() - 10 * 365 * DAY);
    for (let y = start.getUTCFullYear(); y <= new Date().getUTCFullYear(); y++) {
      for (const m of [1, 4, 7, 10]) {
        const d = `${y}-${String(m + 1).padStart(2, '0')}-09`;
        if (d <= new Date().toISOString().slice(0, 10) && d >= start.toISOString().slice(0, 10)) dividends.push([d, i.div]);
      }
    }
  }
  return { symbol, dividends, splits: i.splits };
}

function summary(symbol) {
  const i = info(symbol);
  const q = quote(symbol);
  const rnd = seeded(symbol + 'sum');
  const isStock = i.type === 'EQUITY';
  const eps = isStock ? q.price / (18 + rnd() * 25) : null;
  const shares = isStock ? Math.round((5e8 + rnd() * 1.5e10) / 1e6) * 1e6 : null;
  const quarters = ['1Q2025', '2Q2025', '3Q2025', '4Q2025'];
  const bars = daily(symbol);
  return {
    symbol, name: i.name, type: i.type, currency: 'USD', exchange: q.exchange, marketState: q.marketState,
    stats: {
      open: bars[bars.length - 1][1], previousClose: q.previousClose, dayLow: q.dayLow, dayHigh: q.dayHigh,
      volume: q.volume, avgVolume: Math.round(q.volume * (0.8 + rnd() * 0.5)),
      marketCap: isStock ? q.price * shares : null,
      peRatio: eps ? q.price / eps : null, forwardPE: eps ? q.price / (eps * 1.12) : null, eps, forwardEps: eps ? eps * 1.12 : null,
      pegRatio: isStock ? 1 + rnd() * 2 : null, priceToBook: isStock ? 2 + rnd() * 30 : null, priceToSales: isStock ? 1 + rnd() * 15 : null,
      dividendRate: i.div ? i.div * 4 : null, dividendYield: i.div ? (i.div * 4) / q.price : null,
      exDividendDate: i.div ? Date.now() + 20 * DAY : null, payoutRatio: i.div && eps ? (i.div * 4) / eps : null,
      beta: isStock ? 0.6 + rnd() * 1.4 : null,
      fiftyTwoWeekLow: q.fiftyTwoWeekLow, fiftyTwoWeekHigh: q.fiftyTwoWeekHigh,
      fiftyDayAverage: bars.slice(-50).reduce((s, b) => s + b[4], 0) / 50,
      twoHundredDayAverage: bars.slice(-200).reduce((s, b) => s + b[4], 0) / 200,
      sharesOutstanding: shares, shortPercentOfFloat: isStock ? rnd() * 0.04 : null, heldByInstitutions: isStock ? 0.5 + rnd() * 0.3 : null,
      enterpriseValue: isStock ? q.price * shares * 1.02 : null,
      revenue: isStock ? q.price * shares / (3 + rnd() * 8) : null, revenueGrowth: isStock ? rnd() * 0.3 - 0.03 : null,
      earningsGrowth: isStock ? rnd() * 0.4 - 0.05 : null, grossMargins: isStock ? 0.3 + rnd() * 0.45 : null,
      operatingMargins: isStock ? 0.1 + rnd() * 0.35 : null, profitMargins: isStock ? 0.08 + rnd() * 0.3 : null,
      returnOnEquity: isStock ? 0.1 + rnd() * 0.6 : null,
      totalCash: isStock ? 1e9 + rnd() * 6e10 : null, totalDebt: isStock ? 1e9 + rnd() * 9e10 : null, freeCashflow: isStock ? 1e9 + rnd() * 8e10 : null,
      totalAssets: i.type === 'ETF' ? 5e10 + rnd() * 5e11 : null, expenseRatio: i.type === 'ETF' ? 0.0003 + rnd() * 0.002 : null,
      ytdReturn: i.type === 'ETF' ? rnd() * 0.3 : null,
    },
    earningsDates: isStock ? [Date.now() + Math.round(10 + rnd() * 60) * DAY] : [],
    analyst: isStock ? {
      rating: ['strong_buy', 'buy', 'buy', 'hold'][Math.floor(rnd() * 4)], mean: 1.6 + rnd() * 1.2, count: 20 + Math.floor(rnd() * 30),
      targetLow: q.price * 0.75, targetMean: q.price * (1.05 + rnd() * 0.15), targetHigh: q.price * 1.45,
      trend: { strongBuy: 8 + Math.floor(rnd() * 10), buy: 10 + Math.floor(rnd() * 12), hold: 4 + Math.floor(rnd() * 10), sell: Math.floor(rnd() * 3), strongSell: Math.floor(rnd() * 2) },
    } : null,
    earnings: isStock ? {
      quarterly: quarters.map((p, k) => { const est = eps / 4 * (0.9 + k * 0.04); return { period: p, estimate: est, actual: est * (0.96 + rnd() * 0.1) }; }),
      nextEstimate: eps / 4 * 1.08, nextPeriod: '1Q2026',
    } : { quarterly: [], nextEstimate: null, nextPeriod: null },
    financials: isStock ? {
      yearly: [2021, 2022, 2023, 2024].map((y, k) => { const rev = q.price * shares / 6 * (0.7 + k * 0.1); return { period: String(y), revenue: rev, earnings: rev * (0.12 + rnd() * 0.12) }; }),
      quarterly: quarters.map((p, k) => { const rev = q.price * shares / 24 * (0.9 + k * 0.04); return { period: p, revenue: rev, earnings: rev * (0.12 + rnd() * 0.12) }; }),
    } : { yearly: [], quarterly: [] },
    profile: {
      summary: isStock
        ? `${i.name} is a demo company used to show how this app looks. In live mode this section shows the company's business description from Yahoo Finance: what it sells, where it operates and how it is organised into segments. ${i.name.split(' ')[0]} operates in the ${i.industry || 'industrial'} industry within the ${i.sector || 'Industrials'} sector.`
        : i.type === 'ETF' ? `${i.name} is an exchange-traded fund. (Demo data.)` : '',
      sector: i.sector, industry: i.industry, employees: isStock ? Math.round(10000 + rnd() * 200000) : null,
      website: isStock ? 'https://example.com' : '', location: isStock ? 'Cupertino, CA, United States' : '',
      officers: isStock ? [{ name: 'Alex Morgan', title: 'Chief Executive Officer' }, { name: 'Jamie Lee', title: 'Chief Financial Officer' }] : [],
      category: i.type === 'ETF' ? 'Large Blend' : '', family: i.type === 'ETF' ? 'Demo Funds' : '',
    },
    holdings: i.type === 'ETF' ? ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'JPM', 'V', 'UNH', 'XOM']
      .map((s, k) => ({ symbol: s, name: info(s).name, weight: 0.072 - k * 0.006 })) : [],
    sectorWeights: i.type === 'ETF' ? [['technology', 0.31], ['financial_services', 0.13], ['healthcare', 0.11], ['consumer_cyclical', 0.1], ['communication_services', 0.09], ['industrials', 0.08], ['consumer_defensive', 0.06], ['energy', 0.04], ['utilities', 0.03], ['realestate', 0.025], ['basic_materials', 0.02]]
      .map(([sector, weight]) => ({ sector, weight })) : [],
  };
}

const HEADLINES = [
  '{name} shares move as investors weigh latest guidance',
  'What Wall Street analysts expect from {name} next quarter',
  '{sym} stock: 3 things to watch this week',
  'Is {name} still a buy after its recent run?',
  '{name} announces new product lineup at annual event',
  'Options traders position for a big move in {sym}',
];
const MARKET_HEADLINES = [
  'Stocks edge higher as investors await inflation data',
  'Treasury yields slip ahead of Fed decision',
  'Tech leads market rally; small caps lag',
  'Oil prices steady as supply concerns ease',
  "Here's what to watch in the market this week",
  'Earnings season: what to expect from the big banks',
];
function news(symbols) {
  const list = symbols.length ? symbols : ['SPY'];
  const out = [];
  list.forEach((sym, si) => {
    const i = info(sym);
    const titles = symbols.length ? HEADLINES : MARKET_HEADLINES;
    titles.forEach((tpl, k) => {
      out.push({
        id: `${sym}-${k}`,
        title: tpl.replace('{name}', i.name.replace(/,? Inc\.?|Corporation|\.com/g, '').trim()).replace('{sym}', sym),
        publisher: ['Reuters', 'Bloomberg', 'Barron\'s', 'MarketWatch', 'Yahoo Finance', 'CNBC'][(k + si) % 6],
        link: 'https://finance.yahoo.com/',
        time: Date.now() - (k * 3 + si) * 47 * 60_000,
        thumbnail: '',
        tickers: symbols.length ? [sym] : ['SPY', 'QQQ'],
      });
    });
  });
  return out.sort((a, b) => b.time - a.time).slice(0, 30);
}

function movers(type) {
  const pool = ['PLTR', 'AMD', 'TSLA', 'NFLX', 'META', 'NVDA', 'AAPL', 'AMZN', 'XOM', 'UNH', 'KO', 'JPM', 'V', 'COST', 'GOOGL'];
  const rows = pool.map((s, k) => {
    const q = quote(s);
    const rnd = seeded(s + type + new Date().toISOString().slice(0, 10));
    const pct = type === 'gainers' ? 2 + rnd() * 9 : type === 'losers' ? -(2 + rnd() * 8) : q.changePercent;
    return { symbol: s, name: info(s).name, price: q.price, change: q.price * pct / 100, changePercent: pct, volume: Math.round(2e7 + rnd() * 9e7) * (type === 'active' ? 2 : 1), marketCap: q.price * 2e9 * (k + 1), currency: 'USD' };
  });
  if (type === 'gainers') rows.sort((a, b) => b.changePercent - a.changePercent);
  else if (type === 'losers') rows.sort((a, b) => a.changePercent - b.changePercent);
  else rows.sort((a, b) => b.volume - a.volume);
  return rows.slice(0, 10);
}

function search(q) {
  const s = q.toUpperCase();
  const hits = Object.entries(KNOWN)
    .filter(([sym, k]) => !sym.startsWith('^') && (sym.startsWith(s) || k[0].toUpperCase().includes(s)))
    .slice(0, 8)
    .map(([sym, k]) => ({ symbol: sym, name: k[0], exchange: k[2] === 'ETF' ? 'NYSEArca' : 'NASDAQ', type: k[2] === 'ETF' ? 'ETF' : 'Equity' }));
  if (!hits.length && /^[A-Z.]{1,6}$/.test(s)) hits.push({ symbol: s, name: info(s).name, exchange: 'DEMO', type: 'Equity' });
  return hits;
}

function symbols(url, max) {
  return [...new Set((url.searchParams.get('symbols') || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s)))].slice(0, max);
}

function mockApi(url) {
  const p = url.pathname;
  const sym = (url.searchParams.get('symbol') || '').toUpperCase();
  switch (p) {
    case '/api/quotes': return { status: 200, body: { quotes: symbols(url, 50).map(quote) } };
    case '/api/history': {
      const range = url.searchParams.get('range') || '1mo';
      const interval = url.searchParams.get('interval') || { '1d': '5m', '5d': '15m', '2y': '1wk', '5y': '1wk', '10y': '1mo', max: '1mo' }[range] || '1d';
      return { status: 200, body: history(sym || 'X', range, interval) };
    }
    case '/api/summary': return { status: 200, body: summary(sym || 'X') };
    case '/api/events': return { status: 200, body: { events: symbols(url, 40).map(events) } };
    case '/api/profiles': return { status: 200, body: { profiles: symbols(url, 40).map((s) => ({ symbol: s, type: info(s).type, sector: info(s).sector, industry: info(s).industry })) } };
    case '/api/news': return { status: 200, body: { news: news(symbols(url, 8)) } };
    case '/api/movers': return { status: 200, body: { type: url.searchParams.get('type'), quotes: movers(url.searchParams.get('type') || 'gainers') } };
    case '/api/search': return { status: 200, body: { results: search(url.searchParams.get('q') || '') } };
    default: return { status: 404, body: { error: 'Not found' } };
  }
}

module.exports = { mockApi };
