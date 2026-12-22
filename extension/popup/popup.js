const $ = (id) => document.getElementById(id);
const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

// ---- This page ----
async function renderPage() {
  const { extensionEnabled, userProfile } = await chrome.storage.local.get(['extensionEnabled', 'userProfile']);
  const on = extensionEnabled !== false;
  $('master-toggle').checked = on;
  $('status-text').textContent = on ? 'On' : 'Off';
  $('trigger-adapt').disabled = !on;
  const labels = self.AdaptCore.describeProfile(userProfile);
  $('settings-list').replaceChildren(...(labels.length ? labels : ['Nothing turned on yet']).map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
  const tab = await activeTab();
  const state = tab?.id && await chrome.tabs.sendMessage(tab.id, { action: 'get_state' }).catch(() => null);
  $('trigger-adapt').textContent = state?.adapted ? 'Restore this page' : 'Adapt this page';
}

$('master-toggle').addEventListener('change', async (e) => {
  await chrome.storage.local.set({ extensionEnabled: e.target.checked });
  renderPage();
});

$('trigger-adapt').addEventListener('click', async () => {
  const tab = await activeTab();
  const reply = await chrome.runtime.sendMessage({ action: 'to_tab', tabId: tab?.id, message: { action: 'toggle_adapt' } });
  if (reply?.ok) window.close();
  else $('page-msg').textContent = 'The browser does not let extensions change this page. Try a normal website.';
});

// ---- Account ----
async function renderAuth() {
  const { authToken, authEmail } = await chrome.storage.local.get(['authToken', 'authEmail']);
  $('auth-signed-in').hidden = !authToken;
  $('auth-signed-out').hidden = Boolean(authToken);
  $('auth-who').textContent = authToken ? authEmail : '';
}
function authMsg(text, isError = false) {
  $('auth-msg').textContent = text;
  $('auth-msg').classList.toggle('error', isError);
}

// Enter submits as "Sign in", the first button. The browser checks the email and password length.
$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const signup = e.submitter?.id === 'auth-signup';
  authMsg(signup ? 'Creating your account' : 'Signing in');
  const reply = await chrome.runtime.sendMessage({
    action: signup ? 'auth_signup' : 'auth_login', email: $('auth-email').value.trim(), password: $('auth-password').value,
  });
  authMsg(reply.ok ? '' : reply.error, !reply.ok);
  if (reply.ok) $('auth-password').value = '';
  renderAuth();
});
$('auth-logout').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ action: 'auth_logout' });
  renderAuth();
});

renderPage();
renderAuth();
