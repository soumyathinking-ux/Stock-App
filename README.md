# Stock App

A small browser app for keeping an eye on the market and tracking the stocks you own.

- **Market overview** – S&P 500, Dow, Nasdaq, Russell 2000, VIX, 10Y yield, gold and Bitcoin, with intraday sparklines.
- **Portfolio** – log buys and sells (with fees); see shares, average cost, current value, today's change, and unrealized/realized P/L (average-cost method).
- **Charts** – click any market card, holding, or watchlist item for a 1D / 5D / 1M / 6M / 1Y / 5Y price chart.
- **Watchlist** – follow tickers you don't own.
- **Ticker search** – type a company name in the transaction form to find its symbol; the current price is filled in for you.
- **Export / Import** – back up your transactions as JSON.

Quotes refresh every 60 seconds while the tab is visible.

## Run it

Requires Node.js 18 or newer. No `npm install` needed – there are no dependencies.

```bash
npm start          # or: node server.js
```

Then open <http://localhost:3000>.

Use a different port with `PORT=8080 npm start`. To try the app offline with fake prices, run `npm run demo`.

## How it works

- `server.js` serves the page and proxies market data from Yahoo Finance's public chart and search endpoints (a browser can't call them directly because of CORS). Responses are cached briefly (quotes 30s, history 5 min).
- `public/` holds the app (plain HTML/CSS/JS, no build step).
- Your transactions and watchlist are saved in your browser's `localStorage`. They stay on your machine; use **Export** to back them up or move them to another browser.

Tickers use Yahoo symbols: `AAPL`, `BRK-B`, `^GSPC` (indexes), `BTC-USD` (crypto), `SHOP.TO` / `VOD.L` / `RELIANCE.NS` (non-US exchanges).

*Quotes may be delayed. Yahoo's endpoints are unofficial and can change. Not financial advice.*
