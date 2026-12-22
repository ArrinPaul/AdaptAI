// Pieces used by more than one AdaptAI page: account form, shortcut display, settings list, preview.
const $ = (id) => document.getElementById(id);

function fillList(list, texts) {
  list.replaceChildren(...texts.map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
}

function showSample(el, profile) {
  const p = self.AdaptCore.normalizeProfile(profile);
  el.classList.toggle('contrast', p.visual.highContrast);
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
  root.classList.toggle('contrast', p.visual.highContrast);
  root.classList.toggle('dyslexic', p.cognitive.dyslexicFont);
  root.classList.toggle('spacing', Boolean(p.visual.lineHeight));
}

// Shows the keys the browser really assigned. It drops ours without warning when something else uses them.
async function showShortcuts(container) {
  const commands = await chrome.commands.getAll();
  const rows = [['trigger_adaptation', 'Adapt or restore a page'], ['activate_ai_assistant', 'Ask about a page']].map(([name, label]) => {
    const row = document.createElement('div');
    row.className = 'shortcut';
    const keys = commands.find((c) => c.name === name)?.shortcut;
    const key = document.createElement(keys ? 'kbd' : 'span');
    key.textContent = keys || 'Not set';
    row.append(label, key);
    return row;
  });
  const change = document.createElement('button');
  change.type = 'button';
  change.className = 'link';
  change.textContent = 'Change shortcuts';
  change.addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
  container.replaceChildren(...rows, change);
}

function showAccount(container) {
  container.innerHTML = `
    <div id="auth-signed-out">
      <form id="auth-form">
        <label class="field"><span>Email</span><input id="auth-email" type="email" autocomplete="email" required></label>
        <label class="field"><span>Password, 8 or more characters</span><input id="auth-password" type="password" autocomplete="current-password" minlength="8" required></label>
        <div class="pair"><button class="btn" id="auth-login">Sign in</button><button class="btn" id="auth-signup">Create account</button></div>
      </form>
    </div>
    <div id="auth-signed-in" class="line" hidden><span class="msg" id="auth-who"></span><button type="button" class="btn small" id="auth-logout">Sign out</button></div>
    <p class="msg" id="auth-msg" role="status"></p>`;
  const say = (text, isError = false) => { $('auth-msg').textContent = text; $('auth-msg').classList.toggle('error', isError); };
  async function render() {
    const { authToken, authEmail } = await chrome.storage.local.get(['authToken', 'authEmail']);
    $('auth-signed-in').hidden = !authToken;
    $('auth-signed-out').hidden = Boolean(authToken);
    $('auth-who').textContent = authToken ? `Signed in as ${authEmail}` : '';
  }
  // Enter submits as "Sign in", the first button. The browser checks the email and password length.
  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const signup = e.submitter?.id === 'auth-signup';
    say(signup ? 'Creating your account' : 'Signing in');
    const reply = await chrome.runtime.sendMessage({
      action: signup ? 'auth_signup' : 'auth_login', email: $('auth-email').value.trim(), password: $('auth-password').value,
    });
    say(reply.ok ? '' : reply.error, !reply.ok);
    if (reply.ok) $('auth-password').value = '';
    render();
  });
  $('auth-logout').addEventListener('click', async () => { await chrome.runtime.sendMessage({ action: 'auth_logout' }); render(); });
  render();
}
