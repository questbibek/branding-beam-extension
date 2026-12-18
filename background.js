// BEAM Quick Credentials — service worker.
//
// Two credentials, two planes:
//   * The dashboard session (cookie `ss_ws_token`, a JWT the BrandingBeam web app
//     sends as `Authorization: Bearer`). Used for exactly one thing: minting the
//     salesperson's own workspace token via POST /api-backend/workspace-tokens —
//     the same call Settings › API Access › New Token makes.
//   * The workspace token (`sswt_…`). Used for everything else, against the
//     documented external API.
//
// Nothing here logs a token, and nothing talks to any host but BrandingBeam.

const API = 'https://api.brandingbeam.com/api';
const DASHBOARDS = ['https://brandingbeam.com', 'https://app.brandingbeam.com'];
const LIST_TTL_MS = 60_000;
const TIMEOUT_MS = 20_000;

const listCache = new Map(); // workspaceKey -> { at, rows }

// ---------------------------------------------------------------- helpers

function decodeJwt(jwt) {
  try {
    const part = String(jwt || '').split('.')[1];
    if (!part) return null;
    const bin = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
}

const first = (...vals) => vals.find((v) => v !== undefined && v !== null && String(v).trim() !== '');

/** A key that identifies the workspace a dashboard session is on. */
function workspaceKeyOf(payload) {
  const id = first(
    payload.workspaceId,
    payload.workspace_id,
    payload.wsId,
    payload.wid,
    payload.workspace?.id,
    typeof payload.workspace === 'string' ? payload.workspace : undefined
  );
  if (id) return String(id);
  // Unknown claim names: every claim except the time-based ones is stable for
  // one user on one workspace, so the rest of the payload is the key.
  const stable = Object.keys(payload)
    .filter((k) => !['iat', 'exp', 'nbf', 'jti'].includes(k))
    .sort()
    .map((k) => `${k}=${JSON.stringify(payload[k])}`)
    .join('&');
  return stable || 'default';
}

async function cookie(origin, name) {
  try {
    const c = await chrome.cookies.get({ url: `${origin}/`, name });
    return c?.value ? decodeURIComponent(c.value) : '';
  } catch {
    return '';
  }
}

const expired = (p) => Boolean(p?.exp) && p.exp * 1000 < Date.now();

/** Who is logged in to the dashboard, and on which workspace. */
async function getSession() {
  let loggedInOrigin = '';
  for (const origin of DASHBOARDS) {
    const ws = await cookie(origin, 'ss_ws_token');
    const login = await cookie(origin, 'ss_token');
    const wp = decodeJwt(ws);
    const lp = decodeJwt(login);
    if (ws && wp && !expired(wp)) {
      return {
        status: 'ready',
        origin,
        wsJwt: ws,
        workspaceKey: workspaceKeyOf(wp),
        workspaceName: String(first(wp.workspaceName, wp.workspace?.name, '') || ''),
        email: String(first(wp.email, lp?.email, '') || ''),
      };
    }
    if (login && lp && !expired(lp) && !loggedInOrigin) loggedInOrigin = origin;
  }
  if (loggedInOrigin) return { status: 'noWorkspace', origin: loggedInOrigin };
  return { status: 'loggedOut', origin: DASHBOARDS[0] };
}

async function loadStore() {
  const { tokens = {}, lastWs = '' } = await chrome.storage.local.get(['tokens', 'lastWs']);
  return { tokens, lastWs };
}

/** The session plus the stored token for its workspace (or the last one used). */
async function context() {
  const session = await getSession();
  const { tokens, lastWs } = await loadStore();
  const key = session.workspaceKey || lastWs || Object.keys(tokens)[0] || '';
  return { session, key, entry: key ? tokens[key] : undefined, tokens };
}

async function saveToken(key, entry) {
  const { tokens } = await loadStore();
  tokens[key] = entry;
  await chrome.storage.local.set({ tokens, lastWs: key });
  listCache.delete(key);
}

const mask = (t) => (t ? `${t.slice(0, 8)}••••` : '');

const fail = (error, kind = 'error', status = 0) => ({ ok: false, error, kind, status });

async function readBody(res) {
  const text = await res.text().catch(() => '');
  try {
    return { text, data: text ? JSON.parse(text) : null };
  } catch {
    return { text, data: null };
  }
}

function messageOf(data, text, status) {
  const m = data?.message ?? data?.error;
  if (Array.isArray(m)) return m.join('. ');
  return String(m || (text || '').slice(0, 200) || `HTTP ${status}`);
}

/** One call to the documented external API with a workspace token. */
async function api(token, method, path, body) {
  if (!token) return fail('No workspace token yet.', 'noToken');
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: {
        'X-Workspace-Token': token,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return fail(`Could not reach BrandingBeam (${err.name === 'TimeoutError' ? 'timed out' : 'network error'}).`, 'network');
  }
  const { text, data } = await readBody(res);
  if (res.status === 401 || res.status === 403) {
    return fail('Token invalid or revoked — get a new one.', 'auth', res.status);
  }
  if (!res.ok) return fail(messageOf(data, text, res.status), res.status >= 500 ? 'network' : 'error', res.status);
  // Some builds wrap the payload in { success, data }, some answer it bare.
  const payload = data && typeof data === 'object' && data.data !== undefined ? data.data : data;
  return { ok: true, data: payload ?? {} };
}

const STATE = {
  open: 'connected', connected: 'connected', online: 'connected',
  connecting: 'connecting', qr: 'connecting', qrcode: 'connecting',
  pending: 'pending',
  close: 'disconnected', closed: 'disconnected', disconnected: 'disconnected', logout: 'disconnected',
  refused: 'error', error: 'error',
};
const normState = (raw) => STATE[String(raw || '').trim().toLowerCase()] || String(raw || '').toLowerCase() || 'unknown';

function normInstance(row) {
  return {
    id: String(first(row?.id, row?._id, row?.instanceId, '') || ''),
    name: String(first(row?.name, row?.instanceName, '') || ''),
    phone: String(first(row?.phoneNumber, row?.number, row?.phone, row?.ownerJid, row?.owner, '') || '').replace(/@.*$/, ''),
    profileName: String(row?.profileName || ''),
    type: String(row?.type || ''),
    state: normState(first(row?.status, row?.state, row?.connectionStatus)),
    // The key itself is never readable again; only its prefix is.
    apiKeyPrefix: String(row?.apiKeyPrefix || ''),
    apiEnabled: Boolean(row?.apiEnabled),
    // What BEAM's Quick Reference calls "Instance" (e.g. 40288f62-hairplay-ckes).
    evolutionInstance: String(first(row?.evolutionInstance, row?.evolutionInstanceName, row?.instanceName, '') || ''),
  };
}

function asDataUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('data:image/')) return raw;
  return /^[A-Za-z0-9+/=\s]+$/.test(raw) ? `data:image/png;base64,${raw.replace(/\s+/g, '')}` : '';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------- login gate
//
// The extension is only usable while BrandingBeam is logged in. A cookie that
// is present and unexpired is not proof: the server may have ended the session.
// So it is checked once with the dashboard's own API (cached for a minute).
// Only a 401 counts as logged out; a network hiccup does not lock anyone out.

const VERIFY_TTL_MS = 60_000;
let verified = { jwt: '', at: 0, ok: true };

async function liveSession() {
  const session = await getSession();
  if (session.status !== 'ready') return session;
  const fresh = verified.jwt === session.wsJwt && Date.now() - verified.at < VERIFY_TTL_MS;
  if (!fresh) {
    let ok = true;
    try {
      const res = await fetch(`${session.origin}/api-backend/workspace-tokens`, {
        credentials: 'include',
        headers: { Authorization: `Bearer ${session.wsJwt}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      });
      ok = res.status !== 401;
    } catch {
      ok = true;
    }
    verified = { jwt: session.wsJwt, at: Date.now(), ok };
  }
  return verified.ok ? session : { status: 'loggedOut', origin: session.origin };
}

const LOGIN_MSG = {
  loggedOut: 'Log in to BrandingBeam first, then try again.',
  noWorkspace: 'Open a workspace in BrandingBeam first, then try again.',
};

/** null when logged in, otherwise the failure to hand back. */
async function loginRequired() {
  const s = await liveSession();
  return s.status === 'ready' ? null : fail(LOGIN_MSG[s.status], s.status);
}

// ---------------------------------------------------------------- actions

async function state() {
  const { entry } = await context();
  const session = await liveSession();
  return {
    ok: true,
    session: {
      status: session.status,
      origin: session.origin,
      workspaceName: session.workspaceName || entry?.workspaceName || '',
      email: session.email || '',
    },
    hasToken: Boolean(entry?.token),
    tokenMasked: mask(entry?.token),
    tokenCreatedAt: entry?.createdAt || '',
  };
}

/** Create the salesperson's own workspace token from their dashboard session. */
async function mint() {
  const session = await liveSession();
  if (session.status !== 'ready') return fail(LOGIN_MSG[session.status], session.status);

  // Reuse a token that still works rather than piling up new ones.
  const { tokens } = await loadStore();
  const existing = tokens[session.workspaceKey];
  if (existing?.token) {
    const check = await api(existing.token, 'GET', '/v1/instances');
    if (check.ok) return { ok: true, token: existing.token, reused: true };
    if (check.kind !== 'auth') return check;
  }

  const name = tokenName(session);
  let res;
  try {
    res = await fetch(`${session.origin}/api-backend/workspace-tokens`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${session.wsJwt}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return fail('Could not reach BrandingBeam. Check your connection and try again.', 'network');
  }
  const { text, data } = await readBody(res);
  if (res.status === 401) return fail('Your BrandingBeam login has expired. Log in again, then retry.', 'loggedOut', 401);
  if (res.status === 403) {
    return fail(`BrandingBeam refused: ${messageOf(data, text, 403)}. Your role may not be allowed to create tokens — ask a workspace admin.`, 'error', 403);
  }
  if (!res.ok) return fail(messageOf(data, text, res.status), 'error', res.status);

  const token = String(first(data?.token, data?.data?.token, data?.plainToken, '') || '');
  if (!token.startsWith('sswt_')) return fail('BrandingBeam created a token but did not return it. Check Settings › API Access.');

  await saveToken(session.workspaceKey, {
    token,
    workspaceName: session.workspaceName,
    createdAt: new Date().toISOString(),
    source: 'auto',
  });
  return { ok: true, token, reused: false };
}

async function getToken({ mintIfMissing = false } = {}) {
  const gate = await loginRequired();
  if (gate) return gate;
  // context() picks the token of the workspace the dashboard is on right now.
  const { entry } = await context();
  if (entry?.token) return { ok: true, token: entry.token };
  if (mintIfMissing) return mint();
  return fail('No workspace token yet.', 'noToken');
}

async function saveManual({ token }) {
  const t = String(token || '').trim();
  if (!t.startsWith('sswt_')) return fail('That does not look like a workspace token (it should start with sswt_).');
  const gate = await loginRequired();
  if (gate) return gate;
  const check = await api(t, 'GET', '/v1/instances');
  if (!check.ok) return check;
  const session = await getSession();
  const { lastWs } = await loadStore();
  const key = session.workspaceKey || lastWs || 'manual';
  await saveToken(key, {
    token: t,
    workspaceName: session.workspaceName || '',
    createdAt: new Date().toISOString(),
    source: 'manual',
  });
  const rows = Array.isArray(check.data) ? check.data : check.data?.instances || [];
  return { ok: true, count: rows.length };
}

async function removeToken() {
  const { key, tokens } = await context();
  if (key) delete tokens[key];
  listCache.delete(key);
  await chrome.storage.local.set({ tokens });
  return { ok: true };
}

async function withToken(fn) {
  const t = await getToken();
  if (!t.ok) return t;
  return fn(t.token);
}

async function list({ force = false } = {}) {
  const { key } = await context();
  const hit = listCache.get(key);
  if (!force && hit && Date.now() - hit.at < LIST_TTL_MS) return { ok: true, rows: hit.rows, cached: true };
  return withToken(async (token) => {
    const res = await api(token, 'GET', '/v1/instances');
    if (!res.ok) return res;
    const raw = Array.isArray(res.data) ? res.data : res.data?.instances || res.data?.items || [];
    const rows = raw.map(normInstance).filter((r) => r.id);
    listCache.set(key, { at: Date.now(), rows });
    return { ok: true, rows };
  });
}

async function instance({ id }) {
  if (!UUID.test(String(id || ''))) return fail('Not a channel id.');
  return withToken(async (token) => {
    const res = await api(token, 'GET', `/v1/instances/${encodeURIComponent(id)}`);
    if (!res.ok) return res;
    return { ok: true, instance: normInstance({ id, ...res.data }) };
  });
}

async function create({ name }) {
  const label = String(name || '').trim();
  if (!label) return fail('Give the channel a name first.');
  return withToken(async (token) => {
    const res = await api(token, 'POST', '/v1/instances', { name: label, type: 'whatsapp_qr' });
    if (!res.ok) return res;
    const inst = normInstance(res.data);
    if (!inst.id) return fail('BrandingBeam created the channel but did not say which one. Check the Channels page.');
    const { key } = await context();
    listCache.delete(key);
    return { ok: true, instance: { ...inst, name: inst.name || label } };
  });
}

async function qr({ id }) {
  return withToken(async (token) => {
    const res = await api(token, 'GET', `/v1/instances/${encodeURIComponent(id)}/qr`);
    if (!res.ok) return res;
    const d = res.data || {};
    return { ok: true, image: asDataUrl(first(d.base64, d.qrcode?.base64, d.qr, '')), count: Number(d.count) || 0 };
  });
}

async function status({ id }) {
  return withToken(async (token) => {
    const res = await api(token, 'GET', `/v1/instances/${encodeURIComponent(id)}/status`);
    if (!res.ok) return res;
    const d = res.data;
    const raw = typeof d === 'string' ? d : first(d?.status, d?.state, d?.connectionStatus);
    return {
      ok: true,
      state: normState(raw),
      phone: typeof d === 'object' ? normInstance(d).phone : '',
    };
  });
}

// ---------------------------------------------------------------- page automation
//
// "Get my workspace token" opens Settings › API Access and lets content.js
// click New Token › name it › Create Token, then read the token off the page.
// The tab to automate is remembered here so that only a page *we* opened, in
// the next few minutes, ever clicks anything by itself.

const AUTO_TTL_MS = 5 * 60_000;

function tokenName(session) {
  const who = session.email ? ` – ${session.email}` : '';
  return `Quick Credentials${who} – ${new Date().toISOString().slice(0, 10)}`;
}

async function startAutoMint() {
  const gate = await loginRequired();
  if (gate) return gate;
  const session = await getSession();
  const url = `${session.origin}/settings/api-access`;
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  const onDashboard = active?.url && DASHBOARDS.some((o) => active.url.startsWith(`${o}/`));
  const tab = onDashboard ? await chrome.tabs.update(active.id, { url, active: true }) : await chrome.tabs.create({ url });
  await chrome.storage.session.set({ autoMint: { tabId: tab.id, at: Date.now() } });
  return { ok: true };
}

async function claimAutoMint(_msg, sender) {
  const { autoMint } = await chrome.storage.session.get('autoMint');
  if (!autoMint || autoMint.tabId !== sender?.tab?.id || Date.now() - autoMint.at > AUTO_TTL_MS) {
    return { ok: true, pending: false };
  }
  await chrome.storage.session.remove('autoMint');
  return { ok: true, pending: true, name: tokenName(await getSession()) };
}

async function saveCaptured({ token }) {
  const t = String(token || '').trim();
  if (!/^sswt_[A-Za-z0-9_-]{10,}$/.test(t)) return fail('That is not a workspace token.');
  const session = await getSession();
  const { lastWs } = await loadStore();
  await saveToken(session.workspaceKey || lastWs || 'manual', {
    token: t,
    workspaceName: session.workspaceName || '',
    createdAt: new Date().toISOString(),
    source: 'page',
  });
  return { ok: true };
}

/**
 * Generate (or rotate) the instance API key. BEAM returns it once; it is handed
 * straight to the popup and never stored. Rotating kills the previous key.
 */
async function apiKey({ id }) {
  if (!UUID.test(String(id || ''))) return fail('Not a channel id.');
  return withToken(async (token) => {
    const res = await api(token, 'POST', `/v1/instances/${encodeURIComponent(id)}/api-key`);
    if (!res.ok) return res;
    const d = typeof res.data === 'string' ? { apiKey: res.data } : res.data || {};
    const key = String(first(d.apiKey, d.key, d.plainKey, d.token, '') || '');
    if (!key) return fail('BEAM did not return a key. Check the channel\'s API Access tab.');
    const { key: ws } = await context();
    listCache.delete(ws); // the prefix changed
    return { ok: true, key, prefix: String(d.apiKeyPrefix || key.slice(0, 12)) };
  });
}

const HANDLERS = {
  state, mint, getToken, saveManual, removeToken, list, instance, create, qr, status, apiKey,
  startAutoMint, claimAutoMint, saveCaptured,
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = HANDLERS[msg?.type];
  if (!fn) return false;
  fn(msg, sender)
    .then(sendResponse)
    .catch((err) => sendResponse(fail(String(err?.message || err))));
  return true;
});

// Any change to the dashboard login means the cached list may be for another workspace.
chrome.cookies.onChanged.addListener(({ cookie: c }) => {
  if (c.name === 'ss_ws_token' || c.name === 'ss_token') {
    listCache.clear();
    verified = { jwt: '', at: 0, ok: true };
  }
});
