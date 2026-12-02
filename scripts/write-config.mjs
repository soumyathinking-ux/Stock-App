// Writes public/config.js from environment variables at deploy time.
// Used by Netlify (build command) and the GitHub Pages workflow.
//   STOCK_API_BASE    market-data API URL; leave empty when the API is on the
//                     same site (Netlify, local server)
//   GOOGLE_CLIENT_ID  Google OAuth Web client ID; empty hides sign-in
import { writeFileSync } from 'node:fs';

const config = {
  apiBase: (process.env.STOCK_API_BASE || '').trim(),
  googleClientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
};
writeFileSync(new URL('../public/config.js', import.meta.url),
  `window.STOCK_APP_CONFIG = ${JSON.stringify(config, null, 2)};\n`);
console.log('Wrote public/config.js:', config);
if (!config.googleClientId) console.log('Note: GOOGLE_CLIENT_ID not set - Google sign-in will be hidden.');
