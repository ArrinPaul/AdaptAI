// Settings page: every change saves at once and shows in the preview.
// With ?site=example.com it edits the settings of that site only.
const site = new URLSearchParams(location.search).get('site');
const PAGE_LINES = 1.2; // the lowest slider step means "keep the page's own spacing"

function fill(profile) {
  const p = self.AdaptCore.normalizeProfile(profile);
  $('theme').value = p.visual.theme;
  $('ai-language').value = p.cognitive.language;
  $('explain').checked = p.tools.explain;
  $('font-scale').value = p.visual.fontScale;
  $('line-height').value = p.visual.lineHeight ?? PAGE_LINES;
  $('simplify').checked = p.cognitive.simplifyText;
  $('dyslexic').checked = p.cognitive.dyslexicFont;
  $('speech-rate').value = p.audio.speechRate;
  $('targets').checked = p.motor.targetExpansion;
}

// Which stored value each control changes
const FIELDS = {
  theme: ['visual', 'theme'], 'font-scale': ['visual', 'fontScale'], 'line-height': ['visual', 'lineHeight'],
  dyslexic: ['cognitive', 'dyslexicFont'], simplify: ['cognitive', 'simplifyText'], 'ai-language': ['cognitive', 'language'],
  explain: ['tools', 'explain'], targets: ['motor', 'targetExpansion'], 'speech-rate': ['audio', 'speechRate'],
};
function read() {
  const lines = Number($('line-height').value);
  return {
    visual: { theme: $('theme').value, fontScale: Number($('font-scale').value), lineHeight: lines > PAGE_LINES ? lines : null },
    cognitive: { dyslexicFont: $('dyslexic').checked, simplifyText: $('simplify').checked, language: $('ai-language').value },
    tools: { explain: $('explain').checked },
    motor: { targetExpansion: $('targets').checked },
    audio: { speechRate: Number($('speech-rate').value) },
  };
}

function preview() {
  const p = read();
  $('font-scale-out').textContent = `${p.visual.fontScale}×`;
  $('line-height-out').textContent = p.visual.lineHeight ? `${p.visual.lineHeight}` : t('as on the page');
  $('speech-rate-out').textContent = `${p.audio.speechRate}×`;
  for (const id of ['font-scale', 'line-height', 'speech-rate']) $(id).setAttribute('aria-valuetext', $(`${id}-out`).textContent);
  showSample($('sample'), p);
  const page = Number(document.documentElement.style.getPropertyValue('--size')) || 1;
  $('sample').style.setProperty('--s', p.visual.fontScale / page); // real size, whatever size the page is
}

$('settings-form').addEventListener('input', preview);
// A site's own settings, also when they are not in use now. Changing one puts them back in use.
const settingsOf = (stored) => (site && stored.siteSettings?.[site]) || stored.userProfile;
// Saves only what was changed, over the newest stored settings, so a change made in another tab is not lost.
async function save(id) {
  const stored = await chrome.storage.local.get(['userProfile', 'siteSettings']);
  if (id === 'auto-adapt') { await chrome.storage.local.set({ autoAdapt: $(id).checked }); return; }
  const [group, name] = FIELDS[id];
  const profile = self.AdaptCore.normalizeProfile(settingsOf(stored));
  profile[group][name] = read()[group][name];
  await chrome.storage.local.set(site ? { siteSettings: { ...stored.siteSettings, [site]: profile } } : { userProfile: profile });
}
let saving = Promise.resolve(); // one at a time
let waiting = 0; // saves on their way: until they are done the controls here are newer than the storage
let general; // the reader's usual settings: this page always wears those, also when it edits one site
$('settings-form').addEventListener('change', async (e) => {
  if (e.target.id === 'language') return; // saves itself and reloads
  if (e.target.id === 'ai-consent') {
    if (e.target.checked) await chrome.storage.local.set({ aiConsent: { version: self.AdaptCore.AI_CONSENT_VERSION, date: new Date().toISOString() } });
    else await chrome.storage.local.remove('aiConsent');
    $('save-msg').textContent = t('Saved');
    return;
  }
  waiting++;
  try { await (saving = saving.catch(() => {}).then(() => save(e.target.id))); } finally { waiting--; }
  const top = document.activeElement.getBoundingClientRect().top;
  applyToPage(site ? general : read()); // after a slider is let go, so it does not move while being dragged
  preview();
  scrollBy(0, document.activeElement.getBoundingClientRect().top - top); // the page may have grown: keep the control where it was
  $('save-msg').textContent = t('Saved');
});
// Plus and minus, for hands that find a slider hard
document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
  const slider = b.parentElement.querySelector('input');
  if (b.dataset.step === '1') slider.stepUp(); else slider.stepDown();
  slider.dispatchEvent(new Event('change', { bubbles: true }));
}));
// Changed somewhere else: show it here.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  if (changes.userProfile || changes.siteSettings || changes.autoAdapt || changes.aiConsent) {
    const stored = await chrome.storage.local.get(SHOWN);
    if (!waiting) show(stored);
  }
  if (changes.skipSites || changes.siteSettings) showAllSites();
});
// The "Allow AI features" link goes to that switch. For a single site it opens the general settings instead.
document.querySelectorAll('.waits a').forEach((a) => a.addEventListener('click', (e) => { if (!site) { e.preventDefault(); $('ai-consent').focus(); } }));
$('settings-form').addEventListener('submit', (e) => e.preventDefault());

$('server-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const say = (text, bad) => { $('server-msg').textContent = t(text); $('server-msg').classList.toggle('error', Boolean(bad)); };
  const value = $('backend-url').value.trim();
  const url = value ? new URL(value) : null;
  // Passwords go to this address, so plain http is allowed only on this computer.
  if (url && (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password)) { say('This address is not a server address. Use one like https://example.com', true); return; }
  if (url?.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) { say('Use an address that starts with https', true); return; }
  // A token from one server must never be sent to another.
  const { backendUrl = '' } = await chrome.storage.local.get('backendUrl');
  const next = url ? url.href.replace(/\/+$/, '') : '';
  if (next !== backendUrl) await chrome.storage.local.remove(['authToken', 'authEmail', 'authVerified']);
  if (next) await chrome.storage.local.set({ backendUrl: next }); else await chrome.storage.local.remove('backendUrl');
  say(next === backendUrl ? 'Saved' : next ? 'Saved. Sign in again from the AdaptAI menu' : 'Saved. Using this computer');
});

// ---- Sites that are treated differently ----
function showSites(block, list, sites, action, onClick) {
  $(block).hidden = !sites.length;
  $(list).replaceChildren(...sites.map((name) => {
    const li = document.createElement('li');
    li.className = 'set';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn small';
    button.textContent = t(action);
    button.setAttribute('aria-label', `${t(action)}: ${name}`);
    button.addEventListener('click', async () => { await onClick(name); await showAllSites(); ($(list).querySelector('button') || $('title')).focus(); });
    let label = name;
    if (list === 'own-list') { label = document.createElement('a'); label.href = `?site=${encodeURIComponent(name)}`; label.textContent = name; }
    li.append(label, button);
    return li;
  }));
}
async function showAllSites() {
  const { skipSites = [], siteSettings = {} } = await chrome.storage.local.get(['skipSites', 'siteSettings']);
  showSites('skip-block', 'skip-list', skipSites, 'Adapt again', async (name) => {
    const now = await chrome.storage.local.get('skipSites');
    await chrome.storage.local.set({ skipSites: (now.skipSites || []).filter((s) => s !== name) });
  });
  showSites('own-block', 'own-list', Object.keys(siteSettings), 'Remove', async (name) => {
    const now = await chrome.storage.local.get('siteSettings');
    delete now.siteSettings?.[name];
    await chrome.storage.local.set({ siteSettings: now.siteSettings || {} });
  });
}

const SHOWN = ['userProfile', 'siteSettings', 'autoAdapt', 'backendUrl', 'aiConsent', 'termsAccepted'];
function show(stored) {
  general = stored.userProfile;
  fill(settingsOf(stored));
  $('ai-consent').checked = stored.aiConsent?.version === self.AdaptCore.AI_CONSENT_VERSION;
  $('auto-adapt').checked = stored.autoAdapt !== false;
  preview();
}
Promise.all([chrome.storage.local.get(SHOWN), loadLanguage()]).then(([stored]) => {
  // Setup asks to accept the terms, and it was closed before that.
  if (!stored.userProfile && stored.termsAccepted?.version !== self.AdaptCore.TERMS_VERSION) { location.replace('../onboarding/onboarding.html'); return; }
  $('ai-language').replaceChildren(new Option(t('Same as the page'), 'same'), ...Object.entries(self.AdaptCore.LANGUAGES).map(([code, [, name]]) => new Option(name, code)));
  applyToPage(stored.userProfile);
  document.querySelectorAll('.general').forEach((el) => { el.hidden = Boolean(site); });
  if (site) {
    $('title').textContent = t('Settings for {0}', site);
    $('site-note').textContent = t('These apply on this site only.');
    $('site-note').hidden = false;
  }
  $('all-settings').hidden = !site;
  document.querySelectorAll('[data-step]').forEach((b) => b.setAttribute('aria-label', `${b.getAttribute('aria-label')}: ${b.closest('.set').querySelector('label').textContent}`)); // "Less" alone says nothing
  $('backend-url').value = stored.backendUrl || '';
  showLanguages($('language'));
  showAllSites();
  showShortcuts($('shortcuts'));
  show(stored);
});
