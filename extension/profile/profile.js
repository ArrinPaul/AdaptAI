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
  showSample($('sample'), p);
  const page = Number(document.documentElement.style.getPropertyValue('--size')) || 1;
  $('sample').style.setProperty('--s', p.visual.fontScale / page); // real size, whatever size the page is
}

$('settings-form').addEventListener('input', preview);
$('settings-form').addEventListener('change', async (e) => {
  if (e.target.id === 'language') return; // saves itself and reloads
  if (e.target.id === 'ai-consent') {
    if (e.target.checked) await chrome.storage.local.set({ aiConsent: { version: self.AdaptCore.AI_CONSENT_VERSION, date: new Date().toISOString() } });
    else await chrome.storage.local.remove('aiConsent');
    $('save-msg').textContent = t('Saved');
    return;
  }
  if (site) {
    const { siteSettings = {} } = await chrome.storage.local.get('siteSettings');
    await chrome.storage.local.set({ siteSettings: { ...siteSettings, [site]: read() } });
  } else await chrome.storage.local.set({ userProfile: read(), autoAdapt: $('auto-adapt').checked });
  const top = document.activeElement.getBoundingClientRect().top;
  applyToPage(read()); // after a slider is let go, so it does not move while being dragged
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
// The "Allow AI features" link goes to that switch. For a single site it opens the general settings instead.
document.querySelectorAll('.waits a').forEach((a) => a.addEventListener('click', (e) => { if (!site) { e.preventDefault(); $('ai-consent').focus(); } }));
$('settings-form').addEventListener('submit', (e) => e.preventDefault());

$('server-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const say = (text, bad) => { $('server-msg').textContent = t(text); $('server-msg').classList.toggle('error', Boolean(bad)); };
  const value = $('backend-url').value.trim();
  if (!value) { await chrome.storage.local.remove('backendUrl'); say('Saved. Using this computer'); return; }
  const url = new URL(value);
  // Passwords go to this address, so plain http is allowed only on this computer.
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) { say('Use an address that starts with https', true); return; }
  // A token from one server must never be sent to another.
  await chrome.storage.local.remove(['authToken', 'authEmail']);
  await chrome.storage.local.set({ backendUrl: url.href.replace(/\/+$/, '') });
  say('Saved. Sign in again from the AdaptAI menu');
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
    button.addEventListener('click', async () => { await onClick(name); showAllSites(); });
    let label = name;
    if (list === 'own-list') { label = document.createElement('a'); label.href = `?site=${encodeURIComponent(name)}`; label.textContent = name; }
    li.append(label, button);
    return li;
  }));
}
async function showAllSites() {
  const { skipSites = [], siteSettings = {} } = await chrome.storage.local.get(['skipSites', 'siteSettings']);
  showSites('skip-block', 'skip-list', skipSites, 'Adapt again', (name) => chrome.storage.local.set({ skipSites: skipSites.filter((s) => s !== name) }));
  showSites('own-block', 'own-list', Object.keys(siteSettings), 'Remove', (name) => { delete siteSettings[name]; return chrome.storage.local.set({ siteSettings }); });
}

Promise.all([chrome.storage.local.get(['userProfile', 'siteSettings', 'autoAdapt', 'backendUrl', 'aiConsent']), loadLanguage()]).then(([stored]) => {
  $('ai-language').replaceChildren(new Option(t('Same as the page'), 'same'), ...Object.entries(self.AdaptCore.LANGUAGES).map(([code, [, name]]) => new Option(name, code)));
  fill(self.AdaptCore.profileFor(stored, site));
  applyToPage(stored.userProfile);
  document.querySelectorAll('.general').forEach((el) => { el.hidden = Boolean(site); });
  if (site) {
    $('title').textContent = t('Settings for {0}', site);
    $('site-note').textContent = t('These apply on this site only.');
    $('site-note').hidden = false;
  }
  $('ai-consent').checked = stored.aiConsent?.version === self.AdaptCore.AI_CONSENT_VERSION;
  $('auto-adapt').checked = stored.autoAdapt !== false;
  $('backend-url').value = stored.backendUrl || '';
  showLanguages($('language'));
  showAllSites();
  showShortcuts($('shortcuts'));
  preview();
});
