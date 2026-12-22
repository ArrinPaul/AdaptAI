const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const BLOCKED = 'The browser does not let extensions change this page. Try a normal website.';
const READER = chrome.runtime.getURL('pdf/reader.html');
const siteKeys = ['skipSites', 'siteSettings', 'userProfile'];

async function render() {
  const stored = await chrome.storage.local.get(['extensionEnabled', 'autoAdapt', ...siteKeys]);
  const on = stored.extensionEnabled !== false;
  $('master-toggle').checked = on;
  $('status-text').textContent = on ? t('On') : t('Off');
  $('finish-setup').hidden = Boolean(stored.userProfile);
  $('trigger-adapt').classList.toggle('btn-main', Boolean(stored.userProfile)); // one main action at a time

  const tab = await activeTab();
  const url = URL.canParse(tab?.url || '') ? new URL(tab.url) : null;
  const inReader = tab?.url?.startsWith(READER);
  const usable = inReader || ['http:', 'https:', 'file:'].includes(url?.protocol);
  const site = !inReader && usable && url.hostname;
  applyToPage(stored.userProfile);
  const labels = describe(self.AdaptCore.profileFor(stored, site));
  fillList($('settings-list'), labels.length ? labels : [t('Nothing turned on yet')]);

  const state = usable && await chrome.tabs.sendMessage(tab.id, { action: 'get_state' }).catch(() => null);
  const pdf = state?.pdf || (usable && !inReader && /\.pdf$/i.test(url.pathname));
  $('trigger-adapt').disabled = !on || !usable;
  $('trigger-adapt').dataset.pdf = pdf ? tab.url : '';
  $('trigger-adapt').textContent = pdf ? t('Read this PDF in AdaptAI') : state?.adapted ? t('Restore this page') : t('Adapt this page');
  $('page-msg').textContent = on && !usable ? t(BLOCKED) : '';

  $('site-row').hidden = !(on && stored.userProfile && site && !pdf);
  $('site-label').textContent = t('On {0}', site);
  $('site-mode').value = stored.skipSites?.includes(site) ? 'off' : Object.hasOwn(stored.siteSettings || {}, site) ? 'own' : 'same';
}

$('master-toggle').addEventListener('change', async (e) => {
  await chrome.storage.local.set({ extensionEnabled: e.target.checked });
  render();
});

$('site-mode').addEventListener('change', async (e) => {
  const mode = e.target.value;
  const site = new URL((await activeTab()).url).hostname;
  const { skipSites = [], siteSettings = {}, userProfile } = await chrome.storage.local.get(siteKeys);
  const others = skipSites.filter((s) => s !== site);
  if (mode === 'own') siteSettings[site] ??= userProfile;
  if (mode === 'same') delete siteSettings[site];
  await chrome.storage.local.set({ skipSites: mode === 'off' ? [...others, site] : others, siteSettings });
  if (mode === 'own') chrome.tabs.create({ url: `profile/profile.html?site=${encodeURIComponent(site)}` });
  else setTimeout(render, 150); // the page needs a moment to change before we ask for its state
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
});
