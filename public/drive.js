'use strict';

// Google sign-in + saving the portfolio as a hidden app file in the user's own
// Google Drive (the "appDataFolder", which only this app can see). Runs fully in
// the browser, so it works on static hosting like GitHub Pages.
//
// Google only gives browsers short-lived (~1 hour) access tokens and opens its
// sign-in window as a popup, so authorize() must be called straight from a
// click/tap handler (no `await` before it) or popup blockers will stop it.

const Drive = (() => {
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const SCOPES = `${DRIVE_SCOPE} openid email profile`;
  const FILE_NAME = 'stock-app-portfolio.json';
  const API = 'https://www.googleapis.com';

  let tokenClient = null;
  let token = null;
  let tokenExpires = 0;
  let fileId = null;
  let pending = null; // { resolve, reject } for the in-flight authorize()

  function load(clientId) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPES,
          callback: (resp) => {
            const p = pending; pending = null;
            if (!p) return;
            if (resp.error) return p.reject(new Error(resp.error_description || resp.error));
            if (!google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
              return p.reject(new Error('Please allow access to the app\'s Google Drive storage — that\'s where your portfolio is saved.'));
            }
            token = resp.access_token;
            tokenExpires = Date.now() + (Number(resp.expires_in) - 60) * 1000;
            p.resolve();
          },
          error_callback: (err) => {
            const p = pending; pending = null;
            if (!p) return;
            const closed = err?.type === 'popup_closed' || err?.type === 'popup_failed_to_open';
            const e = new Error(closed
              ? (err.type === 'popup_failed_to_open' ? 'The Google sign-in window was blocked. Allow pop-ups for this site and try again.' : 'Sign-in was cancelled.')
              : (err?.message || 'Google sign-in failed.'));
            e.cancelled = err?.type === 'popup_closed';
            p.reject(e);
          },
        });
        resolve();
      };
      s.onerror = () => reject(new Error("Couldn't load Google sign-in"));
      document.head.appendChild(s);
    });
  }

  const ready = () => Boolean(tokenClient);
  const connected = () => Boolean(token) && Date.now() < tokenExpires;

  /** Opens Google's sign-in popup. Call directly from a click/tap handler. */
  function authorize({ hint } = {}) {
    return new Promise((resolve, reject) => {
      if (!tokenClient) return reject(new Error('Google sign-in is still loading — try again in a moment.'));
      if (pending) pending.reject(Object.assign(new Error('Superseded'), { cancelled: true }));
      pending = { resolve, reject };
      tokenClient.requestAccessToken({ prompt: '', ...(hint ? { login_hint: hint } : {}) });
    });
  }

  async function gfetch(path, opts = {}) {
    if (!connected()) throw Object.assign(new Error('Not connected to Google'), { needsAuth: true });
    const res = await fetch(API + path, {
      ...opts,
      headers: { ...opts.headers, Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      token = null;
      throw Object.assign(new Error('Google session expired'), { needsAuth: true });
    }
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.error?.message || `Google Drive error ${res.status}`);
    }
    return res;
  }

  async function profile() {
    const p = await (await gfetch('/oauth2/v3/userinfo')).json();
    return { email: p.email || '', name: p.name || p.email || 'Google user', picture: p.picture || '' };
  }

  async function findFile() {
    const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
    const { files } = await (await gfetch(
      `/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id)&orderBy=modifiedTime desc&pageSize=1`,
    )).json();
    fileId = files?.[0]?.id || null;
    return fileId;
  }

  /** Returns the saved portfolio object, or null if none saved yet. */
  async function read() {
    if (!fileId && !(await findFile())) return null;
    try {
      return await (await gfetch(`/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`)).json();
    } catch (e) {
      if (/404|not found/i.test(e.message)) { fileId = null; return null; }
      throw e;
    }
  }

  async function write(data) {
    const body = JSON.stringify(data);
    if (!fileId) await findFile();
    if (fileId) {
      await gfetch(`/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body,
      });
      return;
    }
    const boundary = `stockapp${Math.random().toString(36).slice(2)}`;
    const meta = { name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' };
    const multipart =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
    const res = await gfetch('/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart,
    });
    fileId = (await res.json()).id;
  }

  function signOut() {
    token = null;
    tokenExpires = 0;
    fileId = null;
  }

  return { load, ready, connected, authorize, profile, read, write, signOut };
})();
