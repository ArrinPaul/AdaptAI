const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const BLOCKED = 'The browser does not let extensions change this page. Try a normal website.';

async function render() {
  const { extensionEnabled, userProfile, autoAdapt, skipSites = [] } = await chrome.storage.local.get(['extensionEnabled', 'userProfile', 'autoAdapt', 'skipSites']);
  const on = extensionEnabled !== false;
  $('master-toggle').checked = on;
  applyToPage(userProfile);
  $('status-text').textContent = on ? 'On' : 'Off';
  $('finish-setup').hidden = Boolean(userProfile);
  $('trigger-adapt').classList.toggle('btn-main', Boolean(userProfile)); // one main action at a time
  const labels = self.AdaptCore.describeProfile(userProfile);
  fillList($('settings-list'), labels.length ? labels : ['Nothing turned on yet']);

  const tab = await activeTab();
  const url = URL.canParse(tab?.url || '') ? new URL(tab.url) : null;
  const usable = ['http:', 'https:', 'file:'].includes(url?.protocol);
  $('trigger-adapt').disabled = !on || !usable;
  $('page-msg').textContent = on && !usable ? BLOCKED : '';
  const state = usable && await chrome.tabs.sendMessage(tab.id, { action: 'get_state' }).catch(() => null);
  $('trigger-adapt').textContent = state?.adapted ? 'Restore this page' : 'Adapt this page';

  $('site-row').hidden = !(on && userProfile && autoAdapt !== false && url?.hostname && usable);
  $('site-label').textContent = `Adapt ${url?.hostname} automatically`;
  $('site-auto').checked = !skipSites.includes(url?.hostname);
}

$('master-toggle').addEventListener('change', async (e) => {
  await chrome.storage.local.set({ extensionEnabled: e.target.checked });
  render();
});

$('site-auto').addEventListener('change', async (e) => {
  const { hostname } = new URL((await activeTab()).url);
  const { skipSites = [] } = await chrome.storage.local.get('skipSites');
  const others = skipSites.filter((s) => s !== hostname);
  await chrome.storage.local.set({ skipSites: e.target.checked ? others : [...others, hostname] });
  setTimeout(render, 150); // the page needs a moment to change before we ask for its state
});

$('trigger-adapt').addEventListener('click', async () => {
  const tab = await activeTab();
  const reply = await chrome.runtime.sendMessage({ action: 'to_tab', tabId: tab?.id, message: { action: 'toggle_adapt' } });
  if (reply?.ok) window.close();
  else $('page-msg').textContent = BLOCKED;
});

render();
showShortcuts($('shortcuts'));
showAccount($('account'));
