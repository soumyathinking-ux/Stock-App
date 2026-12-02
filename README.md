# Stock App

A small browser app for keeping an eye on the market and tracking the stocks you own.

- **Market overview** – S&P 500, Dow, Nasdaq, Russell 2000, VIX, 10Y yield, gold and Bitcoin, with intraday sparklines.
- **Portfolio** – log buys and sells (with fees); see shares, average cost, current value, today's change, and unrealized/realized P/L (average-cost method).
- **Charts** – click any market card, holding, or watchlist item for a 1D / 5D / 1M / 6M / 1Y / 5Y price chart.
- **Watchlist** – follow tickers you don't own.
- **Ticker search** – type a company name in the transaction form to find its symbol; the current price is filled in for you.
- **Export / Import** – back up your transactions as JSON.
- **Google sign-in (optional)** – sign in to save your portfolio on the server and see it on any device.

Quotes refresh every 60 seconds while the tab is visible.

## Run it

Requires Node.js 18 or newer. No `npm install` needed – there are no dependencies.

```bash
npm start          # or: node server.js
```

Then open <http://localhost:3000>.

Use a different port with `PORT=8080 npm start`. To try the app offline with fake prices, run `npm run demo`.

## Turn on Google sign-in

Without this the app still works, but portfolios are only stored in the browser.

1. Go to [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials) (create a project if asked).
2. If prompted, set up the **OAuth consent screen** (External, app name, your email). No scopes are needed beyond the defaults.
3. **Create credentials → OAuth client ID → Web application.**
4. Under **Authorized JavaScript origins** add the address you open the app at, e.g. `http://localhost:3000` **and** `http://localhost`. (For a deployed site, add its `https://` address.) No redirect URIs are needed.
5. Copy the **Client ID** (ends in `.apps.googleusercontent.com`) and start the server with it:

```bash
GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com npm start
```

A **Sign in with Google** button appears in the top right. The first time someone signs in, they're offered to copy the portfolio from their browser into their account.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | *(unset → sign-in off)* | Your OAuth Web client ID |
| `DATA_DIR` | `./data` | Where user portfolios (`users/<google-id>.json`) are saved |
| `SESSION_SECRET` | auto-generated into `DATA_DIR/.session-secret` | Signs session cookies; set it explicitly when deploying |
| `PORT` | `3000` | Port to listen on |

Back up the `data/` folder – it holds everyone's saved portfolios. It's git-ignored.

## How it works

- `server.js` serves the page and proxies market data from Yahoo Finance's public chart and search endpoints (a browser can't call them directly because of CORS). Responses are cached briefly (quotes 30s, history 5 min).
- `public/` holds the app (plain HTML/CSS/JS, no build step).
- **Signed out:** transactions and watchlist are saved in the browser's `localStorage`.
- **Signed in:** the browser gets an ID token from Google; the server checks its signature against Google's public keys, then sets a signed, HttpOnly session cookie (30 days). Each change is saved to `data/users/<google-id>.json`. If you edit on two devices at once, the last save wins; switching back to a tab reloads the latest copy.
- `npm test` runs the sign-in and storage tests.

Tickers use Yahoo symbols: `AAPL`, `BRK-B`, `^GSPC` (indexes), `BTC-USD` (crypto), `SHOP.TO` / `VOD.L` / `RELIANCE.NS` (non-US exchanges).

*Quotes may be delayed. Yahoo's endpoints are unofficial and can change. Not financial advice.*
