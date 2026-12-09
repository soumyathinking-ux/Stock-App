// Run with: npm test
// Tests the browser's portfolio maths (public/js/portfolio.js).
'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let P;
before(async () => {
  // The module is plain ES with no imports, so load it from source.
  const src = fs.readFileSync(path.join(__dirname, '../public/js/portfolio.js'), 'utf8');
  P = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
});

const tx = (id, symbol, type, shares, price, date, fees = 0) => ({ id, symbol, type, shares, price, date, fees });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≈ ${b}`);

test('average cost: buys, partial sell, realized P/L with fees', () => {
  const [p] = P.computePositions([
    tx(1, 'AAPL', 'buy', 10, 100, '2024-01-01', 10),
    tx(2, 'AAPL', 'buy', 10, 200, '2024-02-01'),
    tx(3, 'AAPL', 'sell', 5, 300, '2024-03-01', 5),
  ]);
  close(p.shares, 15);
  // Avg cost 150.5 per share; cost of remaining 15 shares.
  close(p.cost, 15 * 150.5);
  close(p.realized, 5 * 300 - 5 - 5 * 150.5);
});

test('splits: earlier purchases are restated in today\'s shares', () => {
  const splits = { NVDA: [['2021-07-20', 4], ['2024-06-10', 10]] };
  const txs = [tx(1, 'NVDA', 'buy', 1, 400, '2020-01-01'), tx(2, 'NVDA', 'buy', 2, 1000, '2024-01-01'), tx(3, 'NVDA', 'sell', 10, 120, '2024-07-01')];
  const [p] = P.computePositions(txs, splits);
  close(p.shares, 40 + 20 - 10);
  close(P.splitFactor(splits.NVDA, '2020-01-01'), 40);
  close(P.splitFactor(splits.NVDA, '2024-06-10'), 1); // trades on the split day are already post-split
  // Without split data the sell would exceed holdings; with it, it's fine.
  assert.ok(P.findOversell(txs));
  assert.equal(P.findOversell(txs, splits), null);
  // Shares held on a date, in today's terms.
  close(P.sharesHeldAt(txs, 'NVDA', '2024-01-31', splits.NVDA), 60);
});

test('findOversell: reports the first sale that exceeds holdings', () => {
  const bad = P.findOversell([tx(1, 'KO', 'buy', 5, 60, '2024-01-01'), tx(2, 'KO', 'sell', 6, 61, '2024-02-01')]);
  assert.deepEqual(bad, { symbol: 'KO', date: '2024-02-01', short: 1 });
  // Same-day buy and sell entered in either order is fine.
  assert.equal(P.findOversell([tx(2, 'KO', 'sell', 5, 61, '2024-01-01'), tx(3, 'KO', 'buy', 5, 60, '2024-01-01')]), null);
});

test('dividends: paid on shares held before each ex-date', () => {
  const txs = [tx(1, 'KO', 'buy', 10, 60, '2024-01-01'), tx(2, 'KO', 'buy', 10, 60, '2024-03-15'), tx(3, 'KO', 'sell', 20, 70, '2024-07-01')];
  const out = P.dividendIncome(txs, 'KO', [['2023-12-01', 0.5], ['2024-03-15', 0.5], ['2024-06-14', 0.5], ['2024-09-13', 0.5]]);
  assert.deepEqual(out.map((d) => [d.date, d.shares]), [['2024-03-15', 10], ['2024-06-14', 20]]);
  close(out.reduce((s, d) => s + d.amount, 0), 15);
});

test('valueSeries: value and net money invested per day, carrying prices forward', () => {
  const txs = [tx(1, 'A', 'buy', 2, 10, '2024-01-02'), tx(2, 'B', 'buy', 1, 50, '2024-01-03'), tx(3, 'A', 'sell', 1, 12, '2024-01-04')];
  const hist = { A: [['2024-01-02', 10], ['2024-01-03', 11], ['2024-01-04', 12]], B: [['2024-01-03', 50], ['2024-01-05', 55]] };
  const dates = P.unionDates(Object.values(hist), '2024-01-01');
  assert.deepEqual(dates, ['2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05']);
  const s = P.valueSeries(txs, hist, {}, dates);
  assert.deepEqual(s.map((x) => x.value), [20, 72, 62, 67]);
  assert.deepEqual(s.map((x) => x.invested), [20, 70, 58, 58]);
  const r = P.periodReturn(s);
  close(r.gain, 67 - 20 - 38); // value gained net of the 38 added
});

test('benchmarkSeries: same deposits put into the index', () => {
  const txs = [tx(1, 'A', 'buy', 1, 100, '2024-01-01'), tx(2, 'A', 'buy', 1, 100, '2024-01-03')];
  const bench = [['2024-01-01', 10], ['2024-01-02', 20], ['2024-01-03', 20]];
  const vals = P.benchmarkSeries(txs, bench, {}, ['2024-01-01', '2024-01-02', '2024-01-03'], 100);
  assert.deepEqual(vals, [100, 200, 300]); // 10 units, doubled, then +100 more
});

test('toDaily uses the exchange\'s local date', () => {
  // 2024-01-02 00:00 in Tokyo (UTC+9) is still Jan 1 in UTC.
  const ms = Date.UTC(2024, 0, 1, 15);
  assert.deepEqual(P.toDaily([[ms, 1, 2, 0.5, 1.5, 100]], 9 * 3600), [['2024-01-02', 1.5]]);
});

test('sma', () => {
  assert.deepEqual(P.sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
});

test('CSV export quotes text and neutralises formulas', () => {
  const csv = P.toCSV([{ ...tx(1, 'AAPL', 'buy', 1, 10, '2024-01-01'), note: '=HYPERLINK("x")' }]);
  const [head, row] = csv.split('\n');
  assert.equal(head, 'Date,Type,Symbol,Shares,Price,Fees,Total,Note');
  assert.equal(row, `2024-01-01,buy,AAPL,1,10,0,10,"'=HYPERLINK(""x"")"`);
});
