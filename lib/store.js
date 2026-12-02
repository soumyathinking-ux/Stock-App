// Per-user portfolio storage as JSON files under DATA_DIR/users/.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SYMBOL_RE = /^[A-Z0-9.^=\-]{1,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TRANSACTIONS = 10_000;
const MAX_WATCHLIST = 200;

function createStore(dataDir) {
  const usersDir = path.join(dataDir, 'users');
  fs.mkdirSync(usersDir, { recursive: true });

  const fileFor = (userId) => {
    if (!/^[A-Za-z0-9_-]{1,255}$/.test(userId)) throw new Error('Bad user id');
    return path.join(usersDir, `${userId}.json`);
  };

  return {
    get(userId) {
      try {
        return JSON.parse(fs.readFileSync(fileFor(userId), 'utf8'));
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    save(userId, portfolio, profile) {
      const file = fileFor(userId);
      const record = { ...portfolio, email: profile?.email, updatedAt: new Date().toISOString() };
      // Write to a temp file then rename, so a crash never leaves a half-written file.
      const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(record));
      fs.renameSync(tmp, file);
      return record;
    },
  };
}

/** Validates and normalizes a portfolio sent by the browser. Throws on bad input. */
function sanitizePortfolio(input) {
  if (!input || typeof input !== 'object') throw new Error('Expected an object');
  const { transactions, watchlist } = input;
  if (!Array.isArray(transactions) || transactions.length > MAX_TRANSACTIONS) throw new Error('Bad transactions');
  if (!Array.isArray(watchlist) || watchlist.length > MAX_WATCHLIST) throw new Error('Bad watchlist');

  const finite = (n) => typeof n === 'number' && Number.isFinite(n);
  const txs = transactions.map((t, i) => {
    const bad = (why) => { throw new Error(`Transaction ${i + 1}: ${why}`); };
    if (!t || typeof t !== 'object') bad('not an object');
    const symbol = String(t.symbol || '').toUpperCase();
    if (!SYMBOL_RE.test(symbol)) bad('bad symbol');
    if (t.type !== 'buy' && t.type !== 'sell') bad('bad type');
    if (!finite(t.shares) || t.shares <= 0) bad('bad shares');
    if (!finite(t.price) || t.price < 0) bad('bad price');
    const fees = t.fees == null ? 0 : t.fees;
    if (!finite(fees) || fees < 0) bad('bad fees');
    if (typeof t.date !== 'string' || !DATE_RE.test(t.date)) bad('bad date');
    if (!finite(t.id)) bad('bad id');
    return { id: t.id, symbol, type: t.type, shares: t.shares, price: t.price, fees, date: t.date };
  });

  const wl = [...new Set(watchlist.map((s) => String(s).toUpperCase()))];
  if (!wl.every((s) => SYMBOL_RE.test(s))) throw new Error('Bad watchlist symbol');

  return { transactions: txs, watchlist: wl };
}

module.exports = { createStore, sanitizePortfolio };
