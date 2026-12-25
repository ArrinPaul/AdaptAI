const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const BLOCKED = 'The browser does not let extensions change this page. Try a normal website.';
const READER = chrome.runtime.getURL('pdf/reader.html');
const siteKeys = ['skipSites', 'siteSettings', 'userProfile'];

async function render() {
  const stored = await chrome.storage.local.get(['extensionEnabled', 'autoAdapt', 'aiConsent', 'termsAccepted', ...siteKeys]);
  const on = stored.extensionEnabled !== false;
  $('master-toggle').checked = on;
  $('status-text').textContent = on ? t('AdaptAI is on') : t('AdaptAI is off');
  const ready = Boolean(stored.userProfile) && stored.termsAccepted?.version === self.AdaptCore.TERMS_VERSION; // new terms ask again
  $('finish-setup').hidden = ready;
  $('trigger-adapt').classList.toggle('btn-main', ready); // one main action at a time

  const tab = await activeTab();
  const address = tab?.url || tab?.pendingUrl || ''; // a tab that is still opening has only the second
  const url = URL.canParse(address) ? new URL(address) : null;
  const inReader = address.startsWith(READER);
  const usable = inReader || ['http:', 'https:', 'file:'].includes(url?.protocol);
  const site = !inReader && usable && url.hostname;
  applyToPage(stored.userProfile);
  const rows = self.AdaptCore.describeProfile(self.AdaptCore.profileFor(stored, site)).map(([name, value]) => {
    const li = document.createElement('li');
    let shown = document.createElement('b');
    shown.textContent = t(value);
    if (name === 'Plain language' && stored.aiConsent?.version !== self.AdaptCore.AI_CONSENT_VERSION) { // chosen, but waiting for a yes
      shown = Object.assign(document.createElement('a'), { href: '../profile/profile.html', target: '_blank', textContent: t('Allow AI features') });
    }
    li.append(t(name), shown);
    return li;
  });
  const left = Boolean(stored.skipSites?.includes(site));
  if (left) rows.splice(0, rows.length, Object.assign(document.createElement('li'), { textContent: t('Leave as it is') }));
  if (!rows.length) rows.push(Object.assign(document.createElement('li'), { textContent: t('Nothing turned on yet') }));
  $('settings-list').replaceChildren(...rows);
  const own = self.AdaptCore.hasOwnSettings(stored.siteSettings, site);
  $('link-profile').href = `../profile/profile.html${own ? `?site=${encodeURIComponent(site)}` : ''}`;

  const state = usable && await chrome.tabs.sendMessage(tab.id, { action: 'get_state' }).catch(() => null);
  const pdf = state?.pdf || (usable && !inReader && /\.pdf$/i.test(url.pathname));
  const canChange = usable && !(inReader && !state); // the reader has nothing to change until a PDF is open
  $('trigger-adapt').disabled = !on;
  $('trigger-adapt').hidden = on && !canChange;
  $('trigger-adapt').dataset.pdf = pdf ? address : '';
  $('trigger-adapt').textContent = pdf ? t('Read this PDF in AdaptAI') : state?.adapted ? t('Restore this page') : t('Adapt this page');
  if (on && !usable) $('status-text').textContent = t('On for other sites');
  $('blocked').hidden = !on || usable;
  $('page-msg').textContent = '';

  $('site-row').hidden = !(on && stored.userProfile && site && !pdf);
  $('site-label').textContent = t('Settings for {0}', site);
  $('site-mode').value = left ? 'off' : own ? 'own' : 'same';
}

$('master-toggle').addEventListener('change', async (e) => {
  await chrome.storage.local.set({ extensionEnabled: e.target.checked });
  render();
});

$('site-mode').addEventListener('change', async (e) => {
  const mode = e.target.value;
  const tab = await activeTab();
  const site = new URL(tab.url || tab.pendingUrl).hostname;
  const { skipSites = [], siteSettings = {}, userProfile } = await chrome.storage.local.get(siteKeys);
  const others = skipSites.filter((s) => s !== site);
  if (mode === 'own') siteSettings[site] = { ...(siteSettings[site] || userProfile), paused: false };
  if (mode === 'same' && siteSettings[site]) siteSettings[site].paused = true; // kept, for when the reader comes back to them
  await chrome.storage.local.set({ skipSites: mode === 'off' ? [...others, site] : others, siteSettings });
  // No new tab here: arrow keys pass through every choice, and each one counts as chosen.
  setTimeout(async () => { await render(); if (mode === 'own') $('page-msg').textContent = t('Press Change below to choose its settings'); }, 150); // the page needs a moment to change before we ask for its state
});

$('trigger-adapt').addEventListener('click', async (e) => {
  const { pdf } = e.target.dataset;
  const tab = await activeTab();
  const reply = await chrome.runtime.sendMessage(pdf ? { action: 'open_pdf', url: pdf } : { action: 'to_tab', tabId: tab?.id, message: { action: 'toggle_adapt' } });
  if (reply?.ok) window.close();
  else $('page-msg').textContent = t(BLOCKED);
});

loadLanguage().then(() => {
  render();
  showShortcuts($('shortcuts'));
  showAccount($('account'));
  // Opens by itself when a code from an email is waiting to be typed
  chrome.storage.local.get('authVerified').then((s) => { if (s.authVerified === false) $('account-box').open = true; });
});
