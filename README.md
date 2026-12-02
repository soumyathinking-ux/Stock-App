# Stock App

A browser app for keeping an eye on the market and tracking the stocks you own. Works on phones, tablets and desktops, and can be installed to your home screen.

- **Market overview**: S&P 500, Dow, Nasdaq, Russell 2000, VIX, 10Y yield, gold and Bitcoin, with intraday sparklines.
- **Portfolio**: log buys and sells (with fees) and see shares, average cost, value, today's change, and unrealized/realized P/L (average-cost method).
- **Charts**: tap any market card, holding or watchlist item for a 1D–5Y chart. Drag across the chart to see prices.
- **Watchlist** and **ticker search** (type "apple" to find AAPL; the current price is filled in for you).
- **Sign in with Google** (optional) to save your portfolio to your own Google Drive and use it on any device.
- **Export / Import** to back up your transactions as JSON.

Once set up, the site lives at **https://soumyathinking-ux.github.io/Stock-App/**

## How it fits together

```
  Browser (phone / desktop)
   ├── site files ........ GitHub Pages            (public/)
   ├── market data ....... your Cloudflare Worker  (worker/market-worker.mjs) → Yahoo Finance
   └── saved portfolio ... the user's Google Drive (hidden app folder, via Google sign-in)
```

GitHub Pages can only host static files, and browsers aren't allowed to call Yahoo Finance directly, so a small free Cloudflare Worker fetches market data for the site. Portfolios are saved in each user's own Google Drive, in a hidden app-only folder that only this app can see, so there's no database to run. People who don't sign in keep their portfolio in their browser.

## Put it online (one-time setup)

### 1. Deploy the market-data Worker (≈5 min, free)

1. Sign up or log in at [dash.cloudflare.com](https://dash.cloudflare.com/).
2. Go to **Workers & Pages → Create → Create Worker**, name it e.g. `stock-app-data`, and click **Deploy**.
3. Click **Edit code**, delete the sample code, and paste in the entire contents of [`worker/market-worker.mjs`](worker/market-worker.mjs). Click **Deploy**.
4. Copy the Worker's URL, e.g. `https://stock-app-data.your-name.workers.dev`. Opening it in a browser should show `{"ok":true,...}`.
5. *(Recommended)* Under the Worker's **Settings → Variables**, add `ALLOWED_ORIGINS` = `https://soumyathinking-ux.github.io` so only your site can use it.

Prefer the command line? Run `cd worker && npx wrangler deploy` instead.

### 2. Create a Google sign-in client (optional, ≈10 min)

Skip this if you don't need sign-in. The app still works and saves in the browser.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. **APIs & Services → Library**: search for **Google Drive API** and click **Enable**.
3. **APIs & Services → OAuth consent screen** (also called "Google Auth Platform"): set it up as **External**, with an app name and your email. Under **Data access / Scopes**, add `.../auth/drive.appdata`.
   - While the app is in **Testing**, only the Google accounts you list under **Test users** can sign in. To let anyone sign in, click **Publish app**. Google may ask you to verify the app first, depending on the scopes.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application.** Under **Authorized JavaScript origins**, add:
   - `https://soumyathinking-ux.github.io`
   - `http://localhost:3000` and `http://localhost` (for local testing)
5. Copy the **Client ID** (ends with `.apps.googleusercontent.com`).

### 3. Tell the site about them

In this GitHub repo: **Settings → Secrets and variables → Actions → Variables tab → New repository variable**:

| Name | Value |
| --- | --- |
| `STOCK_API_BASE` | your Worker URL from step 1 |
| `GOOGLE_CLIENT_ID` | the client ID from step 2 (leave unset to hide sign-in) |

These values aren't secret: they're visible to anyone who loads the site.

### 4. Turn on GitHub Pages

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. Merge this branch into `main`. Every push to `main` deploys automatically (see the **Actions** tab). To redeploy after changing a variable, open **Actions → Deploy to GitHub Pages → Run workflow**.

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
npm run demo                 # fake prices, works offline
GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com npm start   # with sign-in
npm test                     # tests for the Worker and local server
```

Locally, `server.js` serves `public/` and answers `/api/*` with the same Worker code, so you don't need Cloudflare for development.

## Project layout

| Path | What it is |
| --- | --- |
| `public/` | The website: plain HTML/CSS/JS with no build step. `config.js` holds the Worker URL and Google client ID. |
| `public/drive.js` | Google sign-in and saving to Google Drive |
| `public/sw.js`, `manifest.webmanifest`, `icons/` | Home-screen install and offline support |
| `worker/market-worker.mjs` | The Cloudflare Worker that fetches market data |
| `server.js` | Local development server |
| `.github/workflows/pages.yml` | Deploys `public/` to GitHub Pages |

*Market data comes from Yahoo Finance's unofficial public endpoints. It may be delayed, and the endpoints can change without notice. Not financial advice.*
