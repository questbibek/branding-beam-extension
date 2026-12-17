let plain = '';

async function render() {
  const st = await send('state');
  if (!st.ok) {
    $('err').textContent = st.error;
    return;
  }
  const s = st.session;
  $('who').textContent = [s.workspaceName, s.email].filter(Boolean).join(' · ') || (s.status === 'ready' ? 'Logged in to BrandingBeam' : 'Not logged in to BrandingBeam');
  show($('have'), st.hasToken);
  show($('none'), !st.hasToken);
  $('mintBtn').disabled = s.status !== 'ready';
  $('value').textContent = plain || st.tokenMasked;
  $('showBtn').textContent = plain ? 'Hide' : 'Show';
  if (st.hasToken) {
    $('status').textContent = `Saved${st.tokenCreatedAt ? ` on ${new Date(st.tokenCreatedAt).toLocaleDateString()}` : ''}.`;
  } else {
    $('status').textContent =
      s.status === 'ready'
        ? 'No token saved yet. One click creates your own token from your BrandingBeam login.'
        : 'No token saved yet. Log in to BrandingBeam (and open a workspace) first, or paste a token below.';
  }
}

async function test() {
  $('err').textContent = '';
  $('msg').textContent = 'Checking…';
  const res = await send('list', { force: true });
  $('msg').textContent = res.ok ? `Connected — ${res.rows.length} channel${res.rows.length === 1 ? '' : 's'}.` : '';
  if (!res.ok) $('err').textContent = res.error;
}

$('mintBtn').addEventListener('click', async () => {
  $('err').textContent = '';
  const res = await send('startAutoMint');
  if (!res.ok) $('err').textContent = res.error;
});

$('showBtn').addEventListener('click', async () => {
  if (plain) plain = '';
  else {
    const res = await send('getToken');
    plain = res.ok ? res.token : '';
  }
  render();
});

$('copyBtn').addEventListener('click', async () => {
  const res = await send('getToken');
  if (res.ok && (await copyText(res.token))) flash($('copyBtn'));
});

$('testBtn').addEventListener('click', test);

$('removeBtn').addEventListener('click', async () => {
  if (!confirm('Remove the saved workspace token from this browser? (It stays valid in BrandingBeam until revoked there.)')) return;
  plain = '';
  await send('removeToken');
  $('msg').textContent = '';
  render();
});

$('saveBtn').addEventListener('click', async () => {
  $('pasteErr').textContent = '';
  $('saveBtn').disabled = true;
  const res = await send('saveManual', { token: $('paste').value });
  $('saveBtn').disabled = false;
  if (!res.ok) {
    $('pasteErr').textContent = res.error;
    return;
  }
  $('paste').value = '';
  $('msg').textContent = `Connected — ${res.count} channel${res.count === 1 ? '' : 's'}.`;
  render();
});

render();
