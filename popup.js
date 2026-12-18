let st = null; // last `state` answer
let rows = [];
let selectedId = '';
let tokenPlain = ''; // only while "Show" is on

// ------------------------------------------------------------ token

function renderToken() {
  const canMint = st.session.status === 'ready';
  show($('tokenCard'), st.hasToken || canMint);
  show($('tokenHave'), st.hasToken);
  show($('tokenNone'), !st.hasToken);
  $('tokenValue').textContent = tokenPlain || st.tokenMasked;
  $('tokenShow').textContent = tokenPlain ? 'Hide' : 'Show';
  show($('tabs'), st.hasToken);
  if (!st.hasToken) {
    show($('tab-pick'), false);
    show($('tab-new'), false);
  } else if ($('tab-pick').classList.contains('hidden') && $('tab-new').classList.contains('hidden')) {
    switchTab('pick');
  }
}

/** The token, creating it from the dashboard login if there is none yet. */
async function ensureToken(errEl) {
  errEl.textContent = '';
  const res = await send('getToken', { mintIfMissing: st.session.status === 'ready' });
  if (!res.ok) {
    errEl.textContent =
      res.kind === 'noToken' ? 'No workspace token yet — log in to BrandingBeam and press "Get my workspace token".' : res.error;
    return '';
  }
  if (!st.hasToken) {
    st = await send('state');
    renderToken();
    loadList();
  }
  return res.token;
}

// Opens Settings › API Access and lets the page do New Token › Create Token;
// the token is then shown on that page with a Copy button.
$('mint').addEventListener('click', async () => {
  $('mint').disabled = true;
  const res = await send('startAutoMint');
  if (res.ok) window.close();
  else {
    $('mint').disabled = false;
    $('tokenErr').textContent = res.error;
  }
});

$('tokenShow').addEventListener('click', async () => {
  if (tokenPlain) {
    tokenPlain = '';
  } else {
    const res = await send('getToken');
    tokenPlain = res.ok ? res.token : '';
  }
  renderToken();
});

$('tokenCopy').addEventListener('click', async () => {
  const token = await ensureToken($('tokenErr'));
  if (token && (await copyText(token))) flash($('tokenCopy'));
});

// ------------------------------------------------------------ QR pairing
//
// One pairing session at a time per screen: fetch the QR (again every 20 s, or
// on every status poll while BEAM has not produced one yet), poll the status
// every 3 s, stop on "connected" or after 5 minutes.

const dashUrl = (id) => `${st?.session?.origin || 'https://brandingbeam.com'}/channels/${id}`;

function makePairing(el, { onState, onConnected } = {}) {
  let id = '';
  let qrTimer = 0;
  let pollTimer = 0;
  let started = 0;
  let hasImage = false;
  let empties = 0;

  const halt = () => {
    clearInterval(qrTimer);
    clearInterval(pollTimer);
    id = '';
  };

  async function loadQr() {
    const my = id;
    if (!my) return;
    const res = await send('qr', { id: my });
    if (id !== my) return;
    if (!res.ok) {
      el.text.textContent = res.error;
      return;
    }
    if (res.image) {
      hasImage = true;
      el.img.src = res.image;
      show(el.img, true);
      if (el.open) show(el.open, false);
      el.text.textContent = 'On the phone: WhatsApp › Settings › Linked devices › Link a device, then scan this.';
    } else {
      hasImage = false;
      show(el.img, false);
      empties += 1;
      const givingUp = empties >= 4;
      el.text.textContent = givingUp
        ? 'BEAM has not sent a QR for this channel. Try Connect on the channel in BEAM.'
        : 'Waiting for the QR…';
      if (el.open) show(el.open, givingUp);
    }
  }

  async function poll() {
    const my = id;
    if (!my) return;
    if (Date.now() - started > 5 * 60_000) {
      halt();
      show(el.img, false);
      el.text.textContent = 'Stopped waiting after 5 minutes. Press Connect again to get a fresh QR.';
      return;
    }
    const res = await send('status', { id: my });
    if (id !== my || !res.ok) return;
    onState?.(res.state);
    if (res.state === 'connected') {
      halt();
      show(el.box, false);
      onConnected?.(res.phone);
      return;
    }
    if (!hasImage) loadQr();
  }

  return {
    start(newId) {
      halt();
      id = newId;
      started = Date.now();
      hasImage = false;
      empties = 0;
      show(el.box, true);
      show(el.img, false);
      if (el.open) {
        el.open.href = dashUrl(newId);
        show(el.open, false);
      }
      el.text.textContent = 'Loading QR…';
      loadQr();
      qrTimer = setInterval(loadQr, 20_000);
      pollTimer = setInterval(poll, 3_000);
    },
    stop() {
      halt();
      show(el.box, false);
    },
    get active() {
      return Boolean(id);
    },
  };
}

// ------------------------------------------------------------ channel detail

function badge(el, state) {
  el.className = `badge ${state || ''}`;
  el.textContent = state || '';
  show(el, Boolean(state));
}

let detail = null; // the instance in the card
let detailLoaded = false; // has GET /v1/instances/:id answered for it
let shownKey = ''; // an instance key, only while on screen; never stored

const detailPairing = makePairing(
  { box: $('dQrBox'), img: $('dQrImg'), text: $('dQrText'), open: $('dQrOpen') },
  {
    onState: (state) => {
      if (!detail) return;
      detail.state = state;
      badge($('detailBadge'), state);
    },
    onConnected: (phone) => {
      if (!detail) return;
      if (phone) detail.phone = phone;
      $('dConnected').textContent = `Connected${phone ? ` — ${phone}` : ''}. The instance ID is ready to use.`;
      show($('dConnected'), true);
      renderDetail(detail, $('detailHint').textContent);
      loadList(true);
    },
  }
);

function resetChannelState() {
  detailPairing.stop();
  detailLoaded = false;
  shownKey = '';
  $('keyValue').textContent = '';
  show($('keyResult'), false);
  show($('keyConfirm'), false);
  show($('dConnected'), false);
  $('keyErr').textContent = '';
}

function renderDetail(inst, hint = '') {
  if (inst.id !== selectedId) resetChannelState();
  selectedId = inst.id;
  detail = inst;
  show($('detail'), true);
  $('detailName').textContent = inst.name || 'Channel';
  $('detailPhone').textContent = [inst.phone, inst.profileName].filter(Boolean).join(' · ');
  show($('detailPhone'), Boolean(inst.phone || inst.profileName));
  badge($('detailBadge'), inst.state);
  $('detailId').textContent = inst.id;
  $('detailEvo').textContent = inst.evolutionInstance || '';
  show($('evoRow'), Boolean(inst.evolutionInstance));
  $('detailHint').textContent = hint;
  show($('detailHint'), Boolean(hint));
  $('detailErr').textContent = '';
  document.querySelectorAll('#list li').forEach((li) => li.classList.toggle('selected', li.dataset.id === inst.id));

  // Connect / re-login and the API key need the workspace token.
  const sections = document.querySelectorAll('#detail .section');
  sections.forEach((s) => show(s, st.hasToken));
  if (!st.hasToken) return;

  const connected = inst.state === 'connected';
  const known = Boolean(inst.state) && inst.state !== 'unknown';
  show($('connectBtn'), known && !connected && !detailPairing.active);
  $('connectBtn').textContent = inst.state === 'connecting' ? 'Show QR to finish pairing' : 'Connect — show QR';
  $('connectBtn').classList.toggle('primary', inst.state === 'disconnected' || inst.state === 'error');
  show($('reloginNote'), connected && !detailPairing.active);
  $('reloginLink').href = dashUrl(inst.id);

  renderKey();
}

function renderKey() {
  const inst = detail;
  const prefix = inst.apiKeyPrefix;
  const b = $('keyBadge');
  if (!detailLoaded) {
    b.className = 'badge';
    b.textContent = '';
    show(b, false);
    $('keyPrefix').textContent = 'Checking…';
    $('keyGen').disabled = true;
    $('keyGen').textContent = 'Generate API key';
    return;
  }
  show(b, true);
  b.className = `badge ${prefix && inst.apiEnabled ? 'connected' : ''}`;
  b.textContent = prefix ? (inst.apiEnabled ? 'API on' : 'API off') : 'no key';
  $('keyPrefix').textContent = prefix
    ? `Current key: ${prefix}•••• — BEAM keeps only this prefix, so the full key can't be shown again.`
    : 'This channel has no API key yet.';
  $('keyGen').disabled = false;
  $('keyGen').textContent = prefix ? 'Generate new key (replaces current)' : 'Generate API key';
}

async function selectChannel(id, hint = '', { connect = false } = {}) {
  const known = rows.find((r) => r.id === id);
  renderDetail(known ? { ...known } : { id }, hint);
  if (connect) startConnect();
  if (!st.hasToken) return;
  // Always ask for the one instance: fresher status, and the fields the list may lack.
  const res = await send('instance', { id });
  if (selectedId !== id) return;
  if (res.ok) {
    detailLoaded = true;
    renderDetail({ ...(known || {}), ...res.instance }, hint);
  } else if (res.status === 404 || res.status === 500) {
    $('detailErr').textContent = 'This workspace token cannot see that channel. Is the dashboard on another workspace?';
  } else {
    $('detailErr').textContent = res.error;
  }
}

function startConnect() {
  if (!selectedId) return;
  show($('connectBtn'), false);
  show($('reloginNote'), false);
  show($('dConnected'), false);
  detailPairing.start(selectedId);
}

$('connectBtn').addEventListener('click', startConnect);
$('dQrStop').addEventListener('click', () => {
  detailPairing.stop();
  if (detail) renderDetail(detail, $('detailHint').textContent);
});

$('detailCopy').addEventListener('click', async () => {
  if (await copyText(selectedId)) flash($('detailCopy'));
});

$('evoCopy').addEventListener('click', async () => {
  if (detail?.evolutionInstance && (await copyText(detail.evolutionInstance))) flash($('evoCopy'));
});

$('detailBoth').addEventListener('click', async () => {
  const btn = $('detailBoth');
  btn.disabled = true;
  const token = await ensureToken($('detailErr'));
  btn.disabled = false;
  if (token && (await copyText(tokenAndId(token, selectedId)))) flash(btn);
});

// ------------------------------------------------------------ instance API key

$('keyGen').addEventListener('click', () => {
  if (!detail || !detailLoaded) return;
  $('keyErr').textContent = '';
  const prefix = detail.apiKeyPrefix;
  const box = $('keyConfirm');
  if (prefix) {
    box.className = 'confirm danger';
    $('keyConfirmText').textContent =
      `This replaces the current key. Any app using ${prefix}… (and the webhook integration) stops working now. ` +
      'Only do this for a new channel or with the customer\'s agreement.';
    $('keyYes').className = 'danger';
    $('keyYes').textContent = 'Replace key';
  } else {
    box.className = 'confirm';
    $('keyConfirmText').textContent = `Generate an API key for "${detail.name || detail.id}"? It turns API access on.`;
    $('keyYes').className = 'primary';
    $('keyYes').textContent = 'Generate';
  }
  show(box, true);
  show($('keyGen'), false);
});

$('keyNo').addEventListener('click', () => {
  show($('keyConfirm'), false);
  show($('keyGen'), true);
});

$('keyYes').addEventListener('click', async () => {
  const id = selectedId;
  const label = $('keyYes').textContent;
  $('keyYes').disabled = true;
  $('keyNo').disabled = true;
  $('keyYes').textContent = 'Generating…';
  const res = await send('apiKey', { id });
  $('keyYes').disabled = false;
  $('keyNo').disabled = false;
  $('keyYes').textContent = label;
  show($('keyConfirm'), false);
  show($('keyGen'), true);
  if (selectedId !== id) return;
  if (!res.ok) {
    $('keyErr').textContent = res.error;
    return;
  }
  shownKey = res.key;
  $('keyValue').textContent = res.key;
  show($('keyResult'), true);
  detail.apiKeyPrefix = res.prefix;
  detail.apiEnabled = true;
  renderKey();
});

$('keyCopy').addEventListener('click', async () => {
  if (shownKey && (await copyText(shownKey))) flash($('keyCopy'));
});

$('keyBoth').addEventListener('click', async () => {
  if (shownKey && (await copyText(`Instance API key: ${shownKey}\nInstance ID: ${selectedId}`))) flash($('keyBoth'));
});

// ------------------------------------------------------------ tabs

function switchTab(name) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  show($('tab-pick'), name === 'pick');
  show($('tab-new'), name === 'new');
  if (name === 'new') $('newName').focus();
}
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

// ------------------------------------------------------------ list

let needsOnly = false;
const needsConnect = (r) => r.state === 'disconnected' || r.state === 'error';

function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const digits = q.replace(/\D/g, '');
  const needCount = rows.filter(needsConnect).length;
  const pill = $('needsFilter');
  show(pill, needCount > 0);
  pill.textContent = needsOnly ? `Showing ${needCount} that need Connect · show all` : `${needCount} need Connect`;
  pill.classList.toggle('on', needsOnly);
  if (!needCount) needsOnly = false;

  const hits = rows
    .filter(
      (r) =>
        !q ||
        r.name.toLowerCase().includes(q) ||
        r.profileName.toLowerCase().includes(q) ||
        r.id.toLowerCase().startsWith(q) ||
        (digits && r.phone.replace(/\D/g, '').includes(digits))
    )
    .filter((r) => !needsOnly || needsConnect(r));
  const ul = $('list');
  ul.replaceChildren(
    ...hits.map((r) => {
      const li = document.createElement('li');
      li.dataset.id = r.id;
      li.classList.toggle('selected', r.id === selectedId);
      const info = document.createElement('div');
      info.className = 'info';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = r.name || r.id;
      const phone = document.createElement('div');
      phone.className = 'phone';
      phone.textContent = r.phone || 'no number yet';
      info.append(name, phone);
      const b = document.createElement('span');
      badge(b, r.state);
      li.append(info, b);
      if (needsConnect(r)) {
        const c = document.createElement('button');
        c.className = 'row-btn primary';
        c.textContent = 'Connect';
        c.title = 'Show the QR to connect this channel';
        c.addEventListener('click', (e) => {
          e.stopPropagation();
          selectChannel(r.id, '', { connect: true });
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        li.append(c);
      }
      li.addEventListener('click', () => {
        selectChannel(r.id);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      return li;
    })
  );
  const empty = $('listEmpty');
  empty.textContent = rows.length ? 'Nothing matches that.' : 'No channels in this workspace yet.';
  show(empty, hits.length === 0);
}

$('needsFilter').addEventListener('click', () => {
  needsOnly = !needsOnly;
  renderList();
});

async function loadList(force = false) {
  if (!st.hasToken) return;
  $('listErr').textContent = '';
  show($('listRetry'), false);
  $('refresh').disabled = true;
  const res = await send('list', { force });
  $('refresh').disabled = false;
  if (!res.ok) {
    $('listErr').textContent = res.error;
    show($('listRetry'), res.kind === 'network');
    if (res.kind === 'auth') {
      // Revoked or expired. Logged in? Replace it (mint() re-checks and swaps it).
      if (st.session.status === 'ready' && !force) {
        const again = await send('mint');
        if (again.ok) return loadList(true);
      }
      $('tokenErr').textContent = 'Token invalid or revoked — log in to BrandingBeam and reopen this, or paste a new one in Settings (⚙).';
    }
    return;
  }
  rows = res.rows;
  renderList();
  // Fill in a detected channel's name/status if its own lookup hasn't answered yet.
  const sel = rows.find((r) => r.id === selectedId);
  if (sel && !detailLoaded) renderDetail({ ...detail, ...sel }, $('detailHint').textContent);
}

$('search').addEventListener('input', renderList);
$('refresh').addEventListener('click', () => loadList(true));
$('listRetry').addEventListener('click', () => loadList(true));

// ------------------------------------------------------------ new channel

let creating = false;
let created = null;

const newPairing = makePairing(
  { box: $('qrBox'), img: $('qrImg'), text: $('qrText') },
  {
    onState: (state) => badge($('newBadge'), state),
    onConnected: (phone) => {
      $('newConnected').textContent = `Connected${phone ? ` — ${phone}` : ''}. The instance ID is ready to use.`;
      show($('newConnected'), true);
      loadList(true);
    },
  }
);

$('newStart').addEventListener('click', () => {
  const name = $('newName').value.trim();
  $('newErr').textContent = '';
  if (!name) {
    $('newErr').textContent = 'Give the channel a name first.';
    return;
  }
  $('newConfirmText').textContent = `Create channel "${name}" in BEAM?`;
  show($('newConfirm'), true);
  show($('newStart'), false);
});

$('newNo').addEventListener('click', () => {
  show($('newConfirm'), false);
  show($('newStart'), true);
});

$('newName').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('newStart').click();
});

$('newYes').addEventListener('click', async () => {
  if (creating) return;
  creating = true;
  $('newYes').disabled = true;
  $('newNo').disabled = true;
  $('newYes').textContent = 'Creating…';
  const res = await send('create', { name: $('newName').value.trim() });
  creating = false;
  $('newYes').disabled = false;
  $('newNo').disabled = false;
  $('newYes').textContent = 'Create';
  show($('newConfirm'), false);
  show($('newStart'), true);
  if (!res.ok) {
    $('newErr').textContent = res.error;
    return;
  }
  $('newName').value = '';
  created = res.instance;
  show($('newResult'), true);
  $('newResName').textContent = created.name;
  $('newId').textContent = created.id;
  badge($('newBadge'), created.state || 'pending');
  show($('newConnected'), false);
  newPairing.start(created.id);
});

$('newCopy').addEventListener('click', async () => {
  if (created && (await copyText(created.id))) flash($('newCopy'));
});

$('newBoth').addEventListener('click', async () => {
  if (!created) return;
  const token = await ensureToken($('newErr'));
  if (token && (await copyText(tokenAndId(token, created.id)))) flash($('newBoth'));
});

// ------------------------------------------------------------ start

$('optionsLink').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});
$('openDash').addEventListener('click', () => {
  chrome.tabs.create({ url: st?.session?.status === 'noWorkspace' ? `${st.session.origin}/workspaces` : `${st?.session?.origin || 'https://brandingbeam.com'}/login` });
});

async function init() {
  st = await send('state');
  if (!st.ok) {
    $('tokenErr').textContent = st.error;
    return;
  }
  const s = st.session;
  $('who').textContent =
    [s.workspaceName, s.email].filter(Boolean).join(' · ') ||
    (s.status === 'ready' ? 'Logged in to BrandingBeam' : 'Not logged in to BrandingBeam');

  // Nothing works until BrandingBeam is logged in: show only the login card.
  if (s.status !== 'ready') {
    show($('signin'), true);
    if (s.status === 'noWorkspace') {
      $('signinTitle').textContent = 'Pick a workspace';
      $('signinText').textContent = 'You are logged in, but no workspace is open. Open one in BrandingBeam, then open this again.';
      $('openDash').textContent = 'Open workspaces';
    }
    return;
  }
  renderToken();

  // A channel open in the current tab is preselected.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const m = tab?.url && CHANNEL_RE.exec(tab.url);
  if (m) selectChannel(m[1].toLowerCase(), 'Detected from the channel open in this tab.');

  loadList();
}

init();
