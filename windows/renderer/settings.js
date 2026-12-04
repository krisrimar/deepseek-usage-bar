'use strict';

const $ = (id) => document.getElementById(id);

let state = null;
let tooltipBuilt = false;

function setStatus(id, message, isError = false) {
  const node = $(id);
  node.textContent = message ?? '';
  node.classList.toggle('error', Boolean(isError));
}

function renderTooltipOptions(s) {
  const container = $('tooltip-options');
  if (!tooltipBuilt) {
    for (const item of s.menuBarChoices) {
      const row = document.createElement('label');
      row.className = 'check-row';

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.id = item.id;
      input.addEventListener('change', saveTooltipSelection);

      const copy = document.createElement('span');
      copy.className = 'check-copy';
      const label = document.createElement('span');
      label.className = 'check-label';
      label.textContent = item.label;
      const help = document.createElement('span');
      help.className = 'check-help';
      help.textContent = item.help;
      copy.append(label, help);

      row.append(input, copy);
      container.append(row);
    }
    tooltipBuilt = true;
  }
  const selected = new Set(s.menuBarItems);
  for (const input of container.querySelectorAll('input')) {
    input.checked = selected.has(input.dataset.id);
  }
}

async function saveTooltipSelection() {
  const selected = [];
  for (const input of $('tooltip-options').querySelectorAll('input')) {
    if (input.checked) selected.push(input.dataset.id);
  }
  const next = await window.api.setMenuBarItems(selected);
  if (next) render(next);
}

function renderCredentials(s) {
  const apiPreview = $('api-key-preview-row');
  const tokenPreview = $('token-preview-row');
  apiPreview.hidden = !s.hasAPIKey;
  tokenPreview.hidden = !s.hasUserToken;
  $('api-key-preview').textContent = s.apiKeyPreview;
  $('token-preview').textContent = s.tokenPreview;

  // Say what is actually on disk, not merely whether DPAPI is available now:
  // a value saved in a session without DPAPI stays plaintext across restarts.
  let protection;
  if (s.hasPlaintextAtRest) {
    protection =
      'Stored unencrypted — Windows credential encryption was unavailable when it was saved. Clear and save it again to encrypt it.';
  } else if (s.encryptionAvailable) {
    protection =
      'Stored encrypted with Windows DPAPI, tied to your Windows account.';
  } else {
    protection =
      'Windows credential encryption is unavailable in this session — new values are stored unencrypted.';
  }
  $('api-key-protection').textContent = protection;
  $('token-protection').textContent = s.hasUserToken
    ? `${protection} Session tokens expire; a rejected one is cleared automatically.`
    : `${protection} Paste the value DevTools shows for userToken.`;
}

function render(s) {
  if (!s) return;
  state = s;
  renderTooltipOptions(s);
  renderCredentials(s);
  $('about-version').textContent = `Version ${s.version} — ${s.platform}`;
}

function wireSave(kind, inputId, saveId, statusId) {
  const input = $(inputId);
  const save = $(saveId);

  input.addEventListener('input', () => {
    save.disabled = input.value.trim().length === 0;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !save.disabled) saveCredential(kind, inputId, statusId);
  });

  save.addEventListener('click', () => saveCredential(kind, inputId, statusId));

  $(`${kind === 'apiKey' ? 'api-key' : 'token'}-paste`).addEventListener('click', async () => {
    const raw = await window.api.readClipboard();
    if (!raw || !raw.trim()) {
      setStatus(statusId, 'Clipboard is empty.', true);
      return;
    }
    $(inputId).value = raw.trim();
    save.disabled = false;
    await saveCredential(kind, inputId, statusId);
  });

  $(`${kind === 'apiKey' ? 'api-key' : 'token'}-clear`).addEventListener('click', async () => {
    setStatus(statusId, 'Clearing…');
    const next = await window.api.clearCredential(kind);
    if (next) render(next);
    setStatus(statusId, 'Cleared.');
  });
}

async function saveCredential(kind, inputId, statusId) {
  const input = $(inputId);
  const value = input.value.trim();
  if (!value) return;

  setStatus(statusId, 'Saving…');
  // Only this row's button: saving one credential must not disturb a value
  // the user has typed into the other field.
  const saveButton = $(`${kind === 'apiKey' ? 'api-key' : 'token'}-save`);
  saveButton.disabled = true;
  try {
    const next = await window.api.saveCredential(kind, value);
    input.value = '';
    if (next) render(next);
    setStatus(statusId, next && next.errorText ? `Saved. ${next.errorText}` : 'Saved.');
  } catch (error) {
    setStatus(statusId, error.message, true);
  } finally {
    saveButton.disabled = input.value.trim().length === 0;
  }
}

async function init() {
  wireSave('apiKey', 'api-key-input', 'api-key-save', 'api-key-status');
  wireSave('userToken', 'token-input', 'token-save', 'token-status');

  $('diagnostics-btn').addEventListener('click', async () => {
    await window.api.copyDiagnostics();
    setStatus('diagnostics-status', 'Copied to the clipboard.');
    setTimeout(() => setStatus('diagnostics-status', ''), 1800);
  });

  $('quit-btn').addEventListener('click', () => window.api.quit());

  window.api.onState(render);
  render(await window.api.getState());
}

init();
