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
      <div class="agree"><input type="checkbox" id="auth-agree"><label for="auth-agree">I am 18 or older, and I accept the terms and the privacy policy</label></div>
      <p class="links"><a data-policy="terms" href="https://arrinpaul.github.io/AdaptAI/terms" target="_blank">Terms</a><a data-policy="privacy" href="https://arrinpaul.github.io/AdaptAI/privacy" target="_blank">Privacy policy</a></p>
      <button class="btn btn-main" id="auth-google">Sign in with Google</button>
      <p class="msg">AdaptAI does not receive your name or email address.</p>
    </form>
    <div id="auth-signed-in" hidden>
      <p class="msg">You are signed in with Google</p>
      <div class="pair"><button type="button" class="btn" id="auth-logout">Sign out</button><button type="button" class="btn" id="auth-delete">Delete account</button></div>
      <button type="button" class="link" id="auth-export">Download my data</button>
    </div>
    <div id="delete-ask" hidden>
      <p class="msg">This deletes your account for good. Your settings on this computer stay.</p>
      <div class="pair"><button type="button" class="btn" id="delete-cancel">Cancel</button><button type="button" class="btn danger" id="delete-go">Delete account</button></div>
    </div>
    <p class="msg" id="auth-msg" role="status"></p>`;
  self.AdaptStrings.translateTree(container, t);

  let deleting = false; // while asking whether to delete the account
  const say = (text, isError = false) => { $('auth-msg').textContent = text ? t(text) : ''; $('auth-msg').classList.toggle('error', isError); };
  async function render() {
    const { authToken } = await chrome.storage.local.get('authToken');
    $('auth-form').hidden = Boolean(authToken);
    $('auth-signed-in').hidden = !authToken || deleting;
    $('delete-ask').hidden = !authToken || !deleting;
  }
  let busy = false;
  // Runs one account step. Returns the reply when it worked, and shows the reason when it did not.
  async function step(name, details, working) {
    if (busy) return null; // a second press would send it twice
    say(working);
    busy = true;
    const reply = await chrome.runtime.sendMessage({ action: 'account', step: name, ...details }).catch(() => null) || { ok: false, error: 'No reply' };
    busy = false;
    chrome.storage.session.remove('authError'); // shown right here
    say(reply.ok ? '' : reply.error, !reply.ok);
    await render(); // a sign-in that has ended shows the form again
    return reply.ok ? reply : null;
  }

  $('auth-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!$('auth-agree').checked) { say('Confirm that you are 18 or older and accept the terms', true); $('auth-agree').focus(); return; }
    step('google', { adult: true, terms: self.AdaptCore.TERMS_VERSION }, 'Opening Google. This can take a minute');
  });
  $('auth-logout').addEventListener('click', async () => { await chrome.runtime.sendMessage({ action: 'sign_out' }); say(''); render(); });
  const ask = async (on) => { deleting = on; say(''); await render(); $(on ? 'delete-cancel' : 'auth-delete').focus(); };
  $('auth-delete').addEventListener('click', () => ask(true));
  $('delete-cancel').addEventListener('click', () => ask(false));
  $('delete-go').addEventListener('click', async () => {
    const reply = await step('delete', {}, 'Deleting');
    deleting = false;
    await render();
    if (reply) say('Your account is deleted');
  });
  $('auth-export').addEventListener('click', async () => {
    const reply = await step('export', {}, 'Checking');
    if (!reply) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(reply.data, null, 2)], { type: 'application/json' }));
    link.download = 'adaptai-my-data.json';
    link.click();
  });
  chrome.storage.onChanged.addListener((changes) => { if (changes.authToken) render(); }); // signed in from another AdaptAI page
  render();
  // Why the last sign-in failed, when the menu was closed at that moment.
  chrome.storage.session.get('authError').then(({ authError }) => {
    if (!authError) return;
    chrome.storage.session.remove('authError');
    say(authError, true);
    const box = container.closest('details');
    if (box) box.open = true;
  });
}
