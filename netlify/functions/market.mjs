// Netlify Function serving the app's market-data API (/api/quotes, /api/history,
// /api/search) from the same site, using the same code as the Cloudflare Worker.
import { handleApi } from '../../worker/market-worker.mjs';

export default (req, context) =>
  handleApi(req, {
    // Only this site's pages may call the API from a browser. Override with an
    // ALLOWED_ORIGINS environment variable (comma-separated) if needed.
    ALLOWED_ORIGINS: Netlify.env.get('ALLOWED_ORIGINS') || context.site?.url || '*',
  });

export const config = { path: '/api/*' };
