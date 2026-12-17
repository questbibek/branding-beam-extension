// Shared by popup.html and options.html.

const CHANNEL_RE = /\/channels\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

function send(type, extra = {}) {
  return chrome.runtime.sendMessage({ type, ...extra }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
}

const $ = (id) => document.getElementById(id);
const show = (el, on = true) => el.classList.toggle('hidden', !on);

function tokenAndId(token, id) {
  return `Workspace token: ${token}\nInstance ID: ${id}`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/** Turn a button green with "Copied" for 1.5 s. */
function flash(btn, label = 'Copied') {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.textContent = label;
  btn.classList.add('done');
  clearTimeout(btn._flash);
  btn._flash = setTimeout(() => {
    btn.textContent = btn.dataset.label;
    btn.classList.remove('done');
  }, 1500);
}
