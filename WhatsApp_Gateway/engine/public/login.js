const byId = (id) => document.getElementById(id);
const steps = ['passwordStep', 'codeStep', 'recoveryStep'];
let setupMode = false;

// The next person on this computer must not see the previous one's chats.
try {
  localStorage.removeItem('whatsapp_gateway_ui_boot_cache_v1');
  sessionStorage.removeItem('whatsapp_gateway_ui_session_v1');
} catch {
  // Storage can be blocked; then nothing was stored either.
}

let ticket = '';

function showStep(id) {
  if (id !== 'passwordStep') byId('stage').textContent = 'Account security';
  for (const step of steps) byId(step).classList.toggle('hidden', step !== id);
  byId(id).querySelector('input')?.focus();
}

function showError(text) {
  byId('authError').textContent = text;
}

async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}

/** Run one submit at a time and show its error. */
function onSubmit(formId, action) {
  byId(formId).addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    button.disabled = true;
    showError('');
    try {
      await action();
    } catch (err) {
      showError(err.message);
    } finally {
      button.disabled = false;
    }
  });
}

function setRecoveryMode(enabled) {
  byId('codeLabel').textContent = enabled ? 'Recovery code' : '6-digit code';
  byId('code').inputMode = enabled ? 'text' : 'numeric';
  byId('code').value = '';
  byId('recoveryToggle').textContent = enabled ? 'Use an authenticator code' : 'Use a recovery code';
}

onSubmit('passwordStep', async () => {
  const username = byId('username').value;
  const password = byId('password').value;
  if (setupMode && password !== byId('confirmPassword').value) throw new Error('Passwords do not match.');
  const data = await post(setupMode ? '/api/auth/setup' : '/api/auth/login', { username, password });
  ticket = data.ticket;
  const enroll = data.step === 'enroll';
  byId('enrollBox').classList.toggle('hidden', !enroll);
  byId('recoveryToggle').classList.toggle('hidden', enroll);
  byId('codeTitle').textContent = enroll ? 'Set up two-factor authentication' : 'Two-factor authentication';
  if (enroll) {
    byId('enrollQr').src = data.qrDataUrl;
    byId('enrollSecret').textContent = data.secret.match(/.{1,4}/g).join(' ');
  }
  setRecoveryMode(false);
  showStep('codeStep');
});

onSubmit('codeStep', async () => {
  let data;
  try {
    data = await post('/api/auth/verify', { ticket, code: byId('code').value });
  } catch (err) {
    byId('code').value = '';
    if (err.status === 410) await start();
    throw err;
  }
  if (!data.recoveryCodes) {
    window.location.replace('/');
    return;
  }
  byId('recoveryCodes').textContent = data.recoveryCodes.join('\n');
  showStep('recoveryStep');
});

byId('recoveryToggle').addEventListener('click', () => {
  setRecoveryMode(byId('codeLabel').textContent === '6-digit code');
  byId('code').focus();
});

byId('copyCodes').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(byId('recoveryCodes').textContent);
    byId('copyCodes').textContent = 'Copied';
  } catch {
    showError('Could not copy. Select the codes and copy them.');
  }
});

for (const eye of document.querySelectorAll('.auth-eye')) {
  eye.addEventListener('click', () => {
    const input = byId(eye.dataset.shows);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.setAttribute('aria-pressed', String(show));
    eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    input.focus();
  });
}

byId('finish').addEventListener('click', () => window.location.replace('/'));

async function start(state) {
  try {
    if (!state) state = await (await fetch('/api/auth/state')).json();
  } catch {
    showError('Cannot reach the gateway.');
    return;
  }
  if (state.needsSetup && !state.setupAllowed) {
    showError('No account exists yet. Create the first account on the computer that runs the gateway.');
    return;
  }
  setupMode = state.needsSetup;
  if (setupMode) {
    byId('stage').textContent = 'First-time setup';
    byId('intro').textContent = 'Choose a username and password.';
  }
  byId('passwordTitle').textContent = setupMode ? 'Create master account' : 'Sign in';
  byId('passwordLabel').textContent = setupMode ? 'Password (at least 10 characters)' : 'Password';
  byId('password').value = '';
  byId('password').autocomplete = setupMode ? 'new-password' : 'current-password';
  byId('password').minLength = setupMode ? 10 : 0;
  byId('confirmPassword').required = setupMode;
  byId('confirmField').classList.toggle('hidden', !setupMode);
  showStep('passwordStep');
}

// The server already knows which form to show. Recheck only after a ticket expires.
const initialMode = document.body.dataset.loginMode;
delete document.body.dataset.loginMode;
void start(['login', 'setup', 'restricted'].includes(initialMode) ? {
  needsSetup: initialMode !== 'login',
  setupAllowed: initialMode === 'setup',
} : undefined);
