// Floating chip on BrandingBeam channel pages: the channel's instance ID, one
// click to copy it, one click to copy it together with the workspace token.
//
// The dashboard is a Next.js SPA, so navigation never reloads this script;
// the URL is polled instead. (A content script runs in its own JS world, so
// patching history.pushState here would not see the page's own calls.)

(() => {
  const CHANNEL_RE = /\/channels\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

  let host = null;
  let ui = null;
  let currentId = '';
  let lastHref = '';

  const CSS = `
    :host { all: initial; }
    .chip {
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
      display: flex; align-items: center; gap: 6px;
      background: #fff; color: #111827; border-radius: 12px; padding: 6px 6px 6px 10px;
      box-shadow: 0 4px 18px rgba(0,0,0,.14), 0 0 0 1px rgba(0,0,0,.05);
      font: 12px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .lbl { color: #6b7280; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
    button {
      font: inherit; border: 1px solid #d1d5db; background: #fff; color: #111827;
      border-radius: 8px; padding: 4px 8px; cursor: pointer; white-space: nowrap;
    }
    button:hover { background: #f9fafb; }
    button.primary { background: #4f46e5; border-color: #4f46e5; color: #fff; font-weight: 600; }
    button.done { background: #059669; border-color: #059669; color: #fff; }
    button.x { border: 0; color: #9ca3af; padding: 4px 6px; }
    .err {
      position: absolute; right: 0; bottom: calc(100% + 6px); max-width: 320px;
      background: #fef2f2; color: #b91c1c; border-radius: 8px; padding: 6px 8px; display: none;
      box-shadow: 0 2px 8px rgba(0,0,0,.08);
    }
    .err.on { display: block; }
  `;

  function build() {
    host = document.createElement('div');
    host.id = 'beam-quick-credentials';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>${CSS}</style>
      <div class="chip">
        <span class="lbl">Instance ID</span><code class="id"></code>
        <button class="copy" title="Copy the instance ID">Copy</button>
        <button class="both primary" title="Copy workspace token and instance ID">Token + ID</button>
        <button class="x" title="Hide">✕</button>
        <div class="err"></div>
      </div>`;
    ui = {
      id: root.querySelector('.id'),
      copy: root.querySelector('.copy'),
      both: root.querySelector('.both'),
      x: root.querySelector('.x'),
      err: root.querySelector('.err'),
    };
    ui.copy.addEventListener('click', async () => {
      if (await copy(currentId)) flash(ui.copy);
    });
    ui.both.addEventListener('click', async () => {
      ui.err.classList.remove('on');
      const label = ui.both.textContent;
      ui.both.textContent = '…';
      let res;
      try {
        res = await chrome.runtime.sendMessage({ type: 'getToken', mintIfMissing: true });
      } catch {
        res = { ok: false, error: 'The extension was updated — reload this page.' };
      }
      ui.both.textContent = label;
      if (!res?.ok) {
        ui.err.textContent = res?.error || 'Could not get the workspace token.';
        ui.err.classList.add('on');
        return;
      }
      if (await copy(`Workspace token: ${res.token}\nInstance ID: ${currentId}`)) flash(ui.both);
    });
    ui.x.addEventListener('click', () => {
      host.dataset.dismissed = currentId;
      host.remove();
    });
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Clipboard API wants a focused document with fresh user activation;
      // after an await that is not guaranteed, so fall back.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) {
        ui.err.textContent = 'Could not copy — click the page and try again.';
        ui.err.classList.add('on');
      }
      return ok;
    }
  }

  function flash(btn) {
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = 'Copied';
    btn.classList.add('done');
    clearTimeout(btn._t);
    btn._t = setTimeout(() => {
      btn.textContent = btn.dataset.label;
      btn.classList.remove('done');
    }, 1500);
  }

  function update() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    if (/^\/settings\/api-access\/?$/.test(location.pathname)) maybeAutoMint();
    const m = CHANNEL_RE.exec(location.pathname);
    if (!m) {
      currentId = '';
      host?.remove();
      return;
    }
    currentId = m[1].toLowerCase();
    if (!host) build();
    if (host.dataset.dismissed === currentId) return;
    ui.id.textContent = `${currentId.slice(0, 8)}…`;
    ui.id.title = currentId;
    ui.err.classList.remove('on');
    if (!host.isConnected) document.documentElement.appendChild(host);
  }

  // ------------------------------------------------------------ token automation
  //
  // Runs only when the extension's popup asked for it on this tab, moments
  // ago (the background holds that flag and hands it out once). Then it does
  // what a person would: New Token › type a name › Create Token, and reads the
  // token out of the "Workspace Token Created" dialog.

  const TOKEN_RE = /^sswt_[A-Za-z0-9_-]{10,}$/;
  let autoRunning = false;

  async function maybeAutoMint() {
    if (autoRunning) return;
    let claim;
    try {
      claim = await chrome.runtime.sendMessage({ type: 'claimAutoMint' });
    } catch {
      return;
    }
    if (!claim?.pending) return;
    autoRunning = true;
    try {
      await autoMint(claim.name);
    } finally {
      autoRunning = false;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, what, timeout = 15_000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const hit = fn();
      if (hit) return hit;
      await sleep(150);
    }
    throw new Error(`Couldn't find ${what} on the page.`);
  }

  const buttonByText = (re) =>
    [...document.querySelectorAll('button')].find((b) => re.test((b.textContent || '').replace(/\s+/g, ' ').trim()));

  const tokensOnPage = () =>
    [...document.querySelectorAll('code, input, textarea')]
      .map((el) => ('value' in el && el.tagName !== 'CODE' ? el.value : el.textContent || '').trim())
      .filter((t) => TOKEN_RE.test(t));

  /** React ignores el.value = …; go through the native setter and fire input. */
  function typeInto(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    input.focus();
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function autoMint(name) {
    const panel = tokenPanel();
    try {
      panel.step('Opening "New Token"…');
      const before = new Set(tokensOnPage());
      (await waitFor(() => buttonByText(/^new token$/i), 'the "New Token" button')).click();

      panel.step('Naming the token…');
      const input = await waitFor(
        () =>
          document.querySelector('input[placeholder="e.g. Production App"]') ||
          document.querySelector('.fixed.inset-0 input[type="text"], .fixed.inset-0 input:not([type])'),
        'the token name field'
      );
      typeInto(input, name);

      panel.step('Creating the token…');
      const createBtn = await waitFor(() => {
        const b = buttonByText(/^create token$/i);
        return b && !b.disabled ? b : null;
      }, 'the "Create Token" button');
      createBtn.click();

      const token = await waitFor(
        () => {
          if (/Failed to create token/i.test(document.body.innerText)) {
            throw new Error('BrandingBeam said: "Failed to create token". Your role may not be allowed to create tokens — ask a workspace admin.');
          }
          return tokensOnPage().find((t) => !before.has(t));
        },
        'the new token',
        20_000
      );

      const saved = await chrome.runtime.sendMessage({ type: 'saveCaptured', token }).catch(() => null);
      panel.done(token, Boolean(saved?.ok));
    } catch (err) {
      panel.fail(err.message);
    }
  }

  function tokenPanel() {
    const h = document.createElement('div');
    h.id = 'beam-quick-credentials-token';
    const root = h.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .card {
          position: fixed; top: 16px; right: 16px; z-index: 2147483647; width: 360px;
          background: #fff; color: #111827; border-radius: 14px; padding: 14px 16px;
          box-shadow: 0 10px 40px rgba(0,0,0,.22), 0 0 0 1px rgba(0,0,0,.05);
          font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        }
        .head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
        h2 { font-size: 14px; margin: 0; }
        .x { border: 0; background: none; color: #9ca3af; font-size: 15px; cursor: pointer; padding: 2px 4px; }
        .msg { color: #6b7280; margin: 0; }
        .spin { display: inline-block; width: 11px; height: 11px; border: 2px solid #c7d2fe; border-top-color: #4f46e5;
                border-radius: 50%; animation: s .8s linear infinite; margin-right: 6px; vertical-align: -1px; }
        @keyframes s { to { transform: rotate(360deg); } }
        code { display: block; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all;
               background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 10px; margin: 4px 0 10px;
               user-select: all; }
        button.copy { width: 100%; font: inherit; font-weight: 600; padding: 9px; border-radius: 9px; cursor: pointer;
                      border: 1px solid #4f46e5; background: #4f46e5; color: #fff; }
        button.copy.done { background: #059669; border-color: #059669; }
        .ok { color: #047857; font-size: 12px; margin: 8px 0 0; }
        .err { color: #b91c1c; margin: 0 0 6px; }
        .hidden { display: none; }
      </style>
      <div class="card">
        <div class="head"><h2>BEAM Quick Credentials</h2><button class="x" title="Close">✕</button></div>
        <p class="msg"><span class="spin"></span><span class="text">Starting…</span></p>
        <div class="result hidden">
          <p class="msg">Your workspace token</p>
          <code class="token"></code>
          <button class="copy">Copy to clipboard</button>
          <p class="ok saved"></p>
        </div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    $('.x').addEventListener('click', () => h.remove());
    document.documentElement.appendChild(h);
    return {
      step(text) {
        $('.text').textContent = text;
      },
      done(token, saved) {
        $('.msg').classList.add('hidden');
        $('.result').classList.remove('hidden');
        $('.token').textContent = token;
        $('.saved').textContent = saved
          ? 'Saved in the extension — next time the popup copies it for you.'
          : 'Copy it now: the extension could not save it.';
        const btn = $('.copy');
        btn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(token);
          } catch {
            const ta = document.createElement('textarea');
            ta.value = token;
            ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
          btn.textContent = 'Copied';
          btn.classList.add('done');
          setTimeout(() => {
            btn.textContent = 'Copy to clipboard';
            btn.classList.remove('done');
          }, 1500);
        });
      },
      fail(text) {
        const msg = $('.msg');
        msg.className = 'err';
        msg.textContent = `${text} You can still do it by hand: New Token → name it → Create Token.`;
      },
    };
  }

  update();
  setInterval(update, 500);
})();
