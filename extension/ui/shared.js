// Pieces used by more than one AdaptAI page: account form, shortcut display, preview.
const $ = (id) => document.getElementById(id);

// Changing the language reloads the page. Setup keeps its answers in sessionStorage, so nothing is lost.
async function showLanguages(select) {
  const { language = 'auto' } = await chrome.storage.local.get('language');
  const options = [['auto', t('Same as the browser')], ...Object.entries(self.AdaptStrings.UI_LANGUAGES)];
  select.replaceChildren(...options.map(([value, name]) => new Option(name, value, false, value === language)));
  select.addEventListener('change', async () => { await chrome.storage.local.set({ language: select.value }); location.reload(); });
}

function showSample(el, profile) {
  const p = self.AdaptCore.normalizeProfile(profile);
  el.dataset.theme = p.visual.theme;
  el.classList.toggle('dyslexic', p.cognitive.dyslexicFont);
  el.classList.toggle('targets', p.motor.targetExpansion);
  el.style.setProperty('--s', p.visual.fontScale);
  el.style.setProperty('--l', p.visual.lineHeight ?? 1.4);
}

// Shows the reader's settings on this AdaptAI page itself.
function applyToPage(profile) {
  const p = self.AdaptCore.normalizeProfile(profile || {});
  const root = document.documentElement;
  root.style.setProperty('--size', Math.min(p.visual.fontScale, 1.6));
  root.dataset.theme = p.visual.theme;
  root.classList.toggle('dyslexic', p.cognitive.dyslexicFont);
  root.classList.toggle('spacing', Boolean(p.visual.lineHeight));
}

// Every AdaptAI page calls this first. t() translates one text.
let t = (text) => text;
async function loadLanguage() {
  const { language } = await chrome.storage.local.get('language');
  t = self.AdaptStrings.translator(language);
  document.documentElement.lang = t.language;
  document.title = t(document.title);
  self.AdaptStrings.translateTree(document.body, t);
}

// Shows the keys the browser really assigned. It drops ours without warning when something else uses them.
async function showShortcuts(container) {
  const commands = await chrome.commands.getAll();
  const rows = [['trigger_adaptation', 'Adapt or restore a page'], ['activate_ai_assistant', 'Ask about a page']].map(([name, label]) => {
    const row = document.createElement('div');
    row.className = 'shortcut';
    const keys = commands.find((c) => c.name === name)?.shortcut;
    const key = document.createElement(keys ? 'kbd' : 'span');
    key.textContent = keys || t('Not set');
    row.append(t(label), key);
    return row;
  });
  const change = document.createElement('button');
  change.type = 'button';
  change.className = 'link';
  change.textContent = t('Change shortcuts');
  change.addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
  container.replaceChildren(...rows, change);
}

// ---- Policies, in a pop-up. The toolbar menu is too small for that, so there the links open the website. ----
function showPolicy(name) {
  let dialog = $('policy');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'policy';
    dialog.setAttribute('aria-labelledby', 'policy-title');
    dialog.innerHTML = `<div class="bar"><button type="button" class="btn">Close</button></div><div class="text" lang="en"></div>`;
    self.AdaptStrings.translateTree(dialog.firstChild, t);
    dialog.addEventListener('click', (e) => { if (e.target === dialog || e.target.closest('.bar button')) dialog.close(); }); // Close, or the dimmed area
    document.body.append(dialog);
  }
  const text = dialog.querySelector('.text');
  text.innerHTML = self.AdaptPolicies[name]; // our own text, bundled with the extension
  text.querySelectorAll('a[href^="http"]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
  const title = text.querySelector('h1');
  title.id = 'policy-title';
  title.tabIndex = -1;
  if (!dialog.open) dialog.showModal();
  text.scrollTop = 0;
  title.focus();
}
document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-policy], #policy a');
  const name = link?.dataset.policy || link?.getAttribute('href');
  if (!self.AdaptPolicies || !Object.hasOwn(self.AdaptPolicies, name)) return;
  e.preventDefault();
  showPolicy(name);
});

function showAccount(container) {
  container.innerHTML = `
    <form id="auth-form">
      <label class="field"><span>Email</span><input id="auth-email" type="email" autocomplete="email" required></label>
      <label class="field"><span id="password-label">Password, 8 or more characters</span><input id="auth-password" type="password" autocomplete="current-password" minlength="8" required></label>
      <div class="agree"><input type="checkbox" id="auth-agree"><label for="auth-agree">For a new account: I am 18 or older, and I accept the terms and the privacy policy</label></div>
      <p class="links"><a data-policy="terms" href="https://arrinpaul.github.io/AdaptAI/terms" target="_blank">Terms</a><a data-policy="privacy" href="https://arrinpaul.github.io/AdaptAI/privacy" target="_blank">Privacy policy</a></p>
      <div class="pair"><button class="btn" id="auth-login">Sign in</button><button class="btn btn-main" id="auth-signup">Create account</button></div>
      <button type="button" class="link" id="auth-forgot">Forgot your password?</button>
    </form>
    <form id="code-form" hidden>
      <p class="msg" id="code-hint"></p>
      <label class="field"><span>Six-digit code</span><input id="auth-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
      <label class="field" id="new-password-field"><span>New password, 8 or more characters</span><input id="new-password" type="password" autocomplete="new-password" minlength="8"></label>
      <button class="btn">Continue</button>
      <button type="button" class="link" id="code-resend">Send a new code</button>
      <button type="button" class="link" id="code-cancel">Cancel</button>
    </form>
    <form id="delete-form" hidden>
      <p class="msg" id="delete-hint">This deletes your account for good. Your settings on this computer stay.</p>
      <p class="msg" id="export-hint">Type your password to download everything the server holds about you.</p>
      <label class="field"><span>Your password</span><input id="delete-password" type="password" autocomplete="current-password" required></label>
      <div class="pair"><button type="button" class="btn" id="delete-cancel">Cancel</button><button class="btn danger" id="delete-go">Delete account</button><button class="btn" id="export-go">Download</button></div>
    </form>
    <div id="auth-signed-in" hidden>
      <p class="msg" id="auth-who"></p>
      <div class="pair"><button type="button" class="btn" id="auth-logout">Sign out</button><button type="button" class="btn" id="auth-delete">Delete account</button></div>
      <button type="button" class="link" id="auth-export">Download my data</button>
    </div>
    <p class="msg" id="auth-msg" role="status"></p>`;
  self.AdaptStrings.translateTree(container, t);

  let view = 'form'; // form | verify | reset | delete | export, while not simply signed in
  let email = '';
  const say = (text, isError = false) => { $('auth-msg').textContent = text ? t(text) : ''; $('auth-msg').classList.toggle('error', isError); };
  async function render() {
    const { authToken, authEmail, authVerified } = await chrome.storage.local.get(['authToken', 'authEmail', 'authVerified']);
    if (authToken) email = authEmail;
    if (authToken && authVerified === false && view === 'form') view = 'verify';
    const codeView = view === 'verify' || view === 'reset';
    $('auth-form').hidden = Boolean(authToken) || codeView;
    $('code-form').hidden = !codeView;
    $('delete-form').hidden = view !== 'delete' && view !== 'export';
    for (const id of ['delete-hint', 'delete-go']) $(id).hidden = view !== 'delete';
    for (const id of ['export-hint', 'export-go']) $(id).hidden = view !== 'export';
    $('auth-signed-in').hidden = !authToken || view !== 'form';
    $('auth-who').textContent = authToken ? t('Signed in as {0}', authEmail) : '';
    $('new-password-field').hidden = view !== 'reset';
    $('new-password').required = view === 'reset';
    $('code-cancel').hidden = view === 'verify' && !authToken;
    $('code-hint').textContent = t('We sent a code to {0}. It works for 15 minutes.', email);
  }
  const NO_MAIL = 'This server cannot send email. Whoever runs it can read the code in its window.';
  let lastReply;
  let busy = false;
  let ticket; // belongs to the last code asked for
  // Runs one account step. Returns true when it worked, and shows the reason when it did not.
  async function step(name, details, working) {
    if (busy) return false; // a second press would send it twice
    say(working);
    busy = true;
    const reply = await chrome.runtime.sendMessage({ action: 'account', step: name, email, ...details }).catch(() => null) || { ok: false, error: 'No reply' };
    busy = false;
    lastReply = reply;
    if (reply.ticket) ticket = reply.ticket;
    say(reply.ok ? reply.mailError || (reply.mailOff ? NO_MAIL : '') : reply.error, !reply.ok || Boolean(reply.mailError || reply.mailOff));
    return reply.ok;
  }
  const show = (next) => { view = next; container.querySelectorAll('input:not(#auth-email, #auth-agree)').forEach((el) => { el.value = ''; }); return render(); };

  // Enter submits as "Sign in", the first button. The browser checks the email and password length.
  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    email = $('auth-email').value.trim();
    const signup = e.submitter?.id === 'auth-signup';
    if (signup && !$('auth-agree').checked) { say('Confirm that you are 18 or older and accept the terms', true); $('auth-agree').focus(); return; }
    const agreed = signup ? { adult: true, terms: self.AdaptCore.TERMS_VERSION } : {};
    if (await step(signup ? 'signup' : 'login', { password: $('auth-password').value, ...agreed }, signup ? 'Creating your account' : 'Signing in')) show('form');
  });
  $('auth-forgot').addEventListener('click', async () => {
    email = $('auth-email').value.trim();
    if (!email || !$('auth-email').checkValidity()) { say('Type your email first', true); $('auth-email').focus(); return; }
    if (await step('forgot', {}, 'Sending a code')) show('reset');
  });
  $('code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('auth-code').value;
    const ok = view === 'reset' ? await step('reset', { code, ticket, password: $('new-password').value }, 'Checking') : await step('verify', { code }, 'Checking');
    if (ok) show('form');
  });
  // A reset code also confirms the address, so one kind of code is enough.
  $('code-resend').addEventListener('click', async () => { if (await step('forgot', {}, 'Sending a code') && !lastReply.mailOff) say('A new code is on its way'); });
  $('code-cancel').addEventListener('click', async () => { if (view === 'verify') await chrome.runtime.sendMessage({ action: 'sign_out' }); say(''); show('form'); });
  $('auth-logout').addEventListener('click', async () => { await chrome.runtime.sendMessage({ action: 'sign_out' }); show('form'); });
  $('auth-export').addEventListener('click', () => { say(''); show('export'); });
  $('auth-delete').addEventListener('click', () => { say(''); show('delete'); });
  $('delete-cancel').addEventListener('click', () => { say(''); show('form'); });
  $('delete-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (view === 'export') {
      if (!await step('export', { password: $('delete-password').value }, 'Checking')) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(lastReply.data, null, 2)], { type: 'application/json' }));
      link.download = 'adaptai-my-data.json';
      link.click();
      show('form');
      return;
    }
    if (await step('delete', { password: $('delete-password').value }, 'Deleting')) { await show('form'); say('Your account is deleted'); }
  });
  render();
}
