# Stock App

**Author:** Soumyadeep Sarkar · [LinkedIn](https://www.linkedin.com/in/soumyadeep-sarkar-b6a784b6) · Idea and design by me, code written with [Claude Code](https://claude.com/claude-code)

**Live:** https://stock-app-portfolio.netlify.app

A browser app for following the market and tracking the stocks you own. Works on phones, tablets and desktops, and can be installed to your home screen.

**Markets**
- S&P 500, Dow, Nasdaq, Russell 2000, VIX, 10Y yield, gold and Bitcoin with intraday sparklines, plus whether the market is open, in pre-market or after hours.
- Sector heatmap (today's move of the 11 S&P sector ETFs) and top gainers, losers and most active stocks.
- Latest market headlines, and a **News** tab with headlines about your own stocks.

**Every stock, ETF, index or coin** (search with `/` or `⌘K`)
- Interactive chart from 1 day to all-time: line or candlesticks, volume, 50- and 200-day moving averages, comparison with the S&P 500, and pre-/after-market trading. Drag across it (or use the arrow keys) to read prices.
- Key statistics (market cap, P/E, EPS, dividend yield, beta, margins, cash and debt and more), analyst ratings and 12-month price targets, earnings per share against estimates, revenue and earnings by year or quarter, company profile, and an ETF's top holdings and sectors.
- Upcoming earnings and ex-dividend dates, and recent news.

**Portfolio**
- Log buys and sells (with fees and notes); edit or delete them later. Sales can't exceed what you held at the time.
- Value over time (1D to all-time), compared with putting the same money into the S&P 500.
- Today's change, total and realized return, cost basis, holdings sortable by any column, closed positions, and allocation by stock, sector or asset type.
- **Stock splits are applied automatically**, so older purchases match today's share prices.
- Dividends received (estimated from ex-dividend dates and the shares you held) and expected income over the next year.
- Export to CSV for spreadsheets, or back up and restore as JSON.

**Watchlist and alerts**
- Watchlist with sparklines, 52-week range and volume, in your own order or sorted by gain or loss.
- **Price alerts**: get a notification when a stock rises or falls to your target while the app is open.

**Everywhere**
- Light and dark themes (or follow the system), a bottom tab bar on phones, keyboard shortcuts (`/` search, `N` new transaction).
- **Sign in with Google** (optional) to save your portfolio, watchlist and alerts to your own Google Drive and use them on any device.

## How it fits together

```
  Browser (phone / desktop)
   ├── site files ........ Netlify (public/)            or GitHub Pages
   ├── market data ....... Netlify Function (/api/*)    or a Cloudflare Worker  → Yahoo Finance
   └── saved portfolio ... the user's Google Drive (hidden app folder, via Google sign-in)
```

Browsers aren't allowed to call Yahoo Finance directly, so a small server-side function fetches market data for the site. On Netlify it runs on the same site as the app, so it needs no extra setup. Portfolios are saved in each user's own Google Drive, in a hidden app-only folder that only this app can see, so there's no database to run. People who don't sign in keep their portfolio in their browser.

The market-data code lives in one file, [`worker/market-worker.mjs`](worker/market-worker.mjs). Netlify, Cloudflare and the local server all use it. It serves:

| Endpoint | What it returns |
| --- | --- |
| `/api/quotes?symbols=AAPL,MSFT` | Price, day change, sparkline, market state, pre-/after-market price |
| `/api/history?symbol=AAPL&range=1y` | Price bars (open, high, low, close, volume), dividends and splits |
| `/api/summary?symbol=AAPL` | Key statistics, analyst ratings, earnings, financials, profile, ETF holdings |
| `/api/events?symbols=AAPL,NVDA` | Full dividend and split history (for portfolio maths) |
| `/api/profiles?symbols=AAPL,SPY` | Sector, industry and asset type (for allocation) |
| `/api/news?symbols=AAPL` | Recent headlines (no symbols: general market news) |
| `/api/movers?type=gainers` | Top gainers, `losers` or `active` |
| `/api/search?q=apple` | Ticker search |

Fundamentals (`/api/summary`, `/api/profiles`) and sometimes movers need a Yahoo Finance session, which the function sets up on its own. If Yahoo refuses it, those sections are hidden and everything else keeps working.

## Publish on Netlify (recommended)

1. **Create the site:** at [app.netlify.com](https://app.netlify.com/), choose **Add new project → Import an existing project → GitHub**, then pick this repo and the branch to deploy (e.g. `main`). Netlify reads `netlify.toml`, so leave the build settings as they are and click **Deploy**.
2. That's it for market data: the site and its `/api/*` function deploy together. Your site URL looks like `https://your-site.netlify.app` (rename it under **Project configuration → Change project name**).
3. **Google sign-in (optional):** create a client ID as described in [Google sign-in setup](#google-sign-in-setup) below, adding your Netlify URL (e.g. `https://your-site.netlify.app`) as an authorized JavaScript origin. Then in Netlify go to **Project configuration → Environment variables**, add `GOOGLE_CLIENT_ID`, and redeploy (**Deploys → Trigger deploy**).

Every push to the chosen branch redeploys automatically.

## Or: publish on GitHub Pages

GitHub Pages can't run functions, so market data comes from a free Cloudflare Worker instead.

1. **Deploy the Worker (≈5 min, free).** In [dash.cloudflare.com](https://dash.cloudflare.com/) go to **Workers & Pages → Create → Create Worker** and click **Deploy**. Then click **Edit code**, replace the sample with the contents of [`worker/market-worker.mjs`](worker/market-worker.mjs), deploy, and copy the URL (e.g. `https://stock-app-data.your-name.workers.dev`). *(Recommended)* Under **Settings → Variables**, set `ALLOWED_ORIGINS` = `https://soumyathinking-ux.github.io`. Prefer the command line? Run `cd worker && npx wrangler deploy`.
2. **Repository variables:** go to **Settings → Secrets and variables → Actions → Variables** and add `STOCK_API_BASE` (the Worker URL) and optionally `GOOGLE_CLIENT_ID`. These values aren't secret: anyone who loads the site can see them.
3. **Turn on Pages:** go to **Settings → Pages → Source** and choose **GitHub Actions**. Then merge into `main`; every push to `main` deploys. The site appears at `https://soumyathinking-ux.github.io/Stock-App/`.

## Google sign-in setup

Optional. Without it, the app works and saves in the browser.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. **APIs & Services → Library**: search for **Google Drive API** and click **Enable**.
3. **APIs & Services → OAuth consent screen** (also called "Google Auth Platform"): set it up as **External**, with an app name and your email. Under **Data access / Scopes**, add `.../auth/drive.appdata`.
   - While the app is in **Testing**, only the Google accounts you list under **Test users** can sign in. To let anyone sign in, click **Publish app**. Google may ask you to verify the app first.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application.** Under **Authorized JavaScript origins**, add your site's address (e.g. `https://your-site.netlify.app` or `https://soumyathinking-ux.github.io`), plus `http://localhost:3000` and `http://localhost` for local testing.
5. Copy the **Client ID** (ends with `.apps.googleusercontent.com`) and set it as `GOOGLE_CLIENT_ID` on Netlify or in the GitHub repo variables.

## Using it on your phone

Open the site and add it to your home screen. It then opens full-screen like an app.
- **iPhone / iPad (Safari):** Share button → **Add to Home Screen**.
- **Android (Chrome):** ⋮ menu → **Add to Home screen** / **Install app**.

The app works in any modern browser (Chrome, Safari, Firefox, Edge, Samsung Internet).

### About sign-in and syncing

- Google only gives web apps short-lived access, so after you reopen the app it shows your last-synced portfolio straight away, along with a **⟳ sync** button. Tap it to fetch the latest copy from Drive. Edits made before you tap are kept on the device and uploaded when you do.
- If the same portfolio is changed on two devices before syncing, the app asks which version to keep.
- Signing out removes the copy from that device. Your data stays in your Google Drive.
- To delete the saved data entirely, open Google Drive → ⚙ Settings → **Manage apps** → find this app → **Delete hidden app data**.

## Run it locally

Requires Node.js 18+. There are no dependencies to install.

```bash
npm start                    # http://localhost:3000, live data
npm run demo                 # realistic fake data for every page, works offline
GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com npm start   # with sign-in
npm test                     # tests for the market-data code, server and portfolio maths
```

Locally, `server.js` serves `public/` and answers `/api/*` with the same market-data code, so you don't need Netlify or Cloudflare for development.

## Project layout

| Path | What it is |
| --- | --- |
| `public/` | The website: plain HTML, CSS and JavaScript modules, with no build step. `config.js` holds the Worker URL and Google client ID. |
| `public/js/main.js` | App shell: page routing, top bar and tab bar, account menu, refresh loop, keyboard shortcuts |
| `public/js/views/` | One file per page: `home`, `portfolio`, `watchlist`, `news`, `stock` (detail page) |
| `public/js/store.js` | App state, saving (browser and Google Drive), live quotes, price alerts |
| `public/js/portfolio.js` | Portfolio maths: positions, splits, dividends, value history, S&P 500 comparison, CSV |
| `public/js/chart.js` | The interactive price chart, sparklines, donut and bar charts |
| `public/js/components.js` | Transaction and alert dialogs, symbol search, the `⌘K` search palette |
| `public/js/api.js`, `format.js`, `ui.js` | Market-data client, number and date formatting, dialogs, toasts and themes |
| `public/drive.js` | Google sign-in and saving to Google Drive |
| `public/sw.js`, `manifest.webmanifest`, `icons/` | Home-screen install and offline support |
| `worker/market-worker.mjs` | Market-data code that fetches from Yahoo Finance (also deployable as a Cloudflare Worker) |
| `netlify/functions/market.mjs`, `netlify.toml` | Netlify setup: serves `/api/*` from the code above |
| `mock/market-mock.js` | Realistic fake data for `npm run demo` |
| `scripts/write-config.mjs` | Writes `public/config.js` from environment variables at deploy time |
| `server.js` | Local development server |
| `test/` | Tests for the market-data code, the server and the portfolio maths |
| `.github/workflows/pages.yml` | Deploys `public/` to GitHub Pages (alternative to Netlify) |

*Market data comes from Yahoo Finance's unofficial public endpoints. It may be delayed, and the endpoints can change without notice. Not financial advice.*

## How I built this

I came up with this app and designed how it works. [Claude Code](https://claude.com/claude-code), Anthropic's AI coding agent, wrote the code from my instructions.

- **My part:** the idea, what the app should do (market overview, portfolio tracking with profit and loss, watchlist, saving across devices), how it should feel on a phone, and how it should be hosted.
- **Claude Code's part:** the front end, the serverless market-data function, Google sign-in with Drive storage, the automated tests and the deployment setup, built to that design.

**What this shows:** product thinking for a full-stack web app (installable PWA, serverless functions, OAuth sign-in, cloud deployment) and delivering it by directing an AI agent.

This is how I like to work: turn an idea into a clear specification, then steer an AI agent through each iteration until the result does what I need. It is the same approach I bring to enterprise automation.

## Author

**Soumyadeep Sarkar**: [Connect on LinkedIn](https://www.linkedin.com/in/soumyadeep-sarkar-b6a784b6)
