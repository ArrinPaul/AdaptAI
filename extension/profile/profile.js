// Settings page: every change saves at once and shows in the preview.
const $ = (id) => document.getElementById(id);
const PAGE_LINES = 1.2; // the lowest slider step means "keep the page's own spacing"

function fill(profile) {
  const p = self.AdaptCore.normalizeProfile(profile);
  $('high-contrast').checked = p.visual.highContrast;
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
    visual: { highContrast: $('high-contrast').checked, fontScale: Number($('font-scale').value), lineHeight: lines > PAGE_LINES ? lines : null },
    cognitive: { dyslexicFont: $('dyslexic').checked, simplifyText: $('simplify').checked },
    motor: { targetExpansion: $('targets').checked },
    audio: { speechRate: Number($('speech-rate').value) },
  };
}

function preview() {
  const p = read();
  $('font-scale-out').textContent = `${p.visual.fontScale}×`;
  $('line-height-out').textContent = p.visual.lineHeight ? `${p.visual.lineHeight}` : 'as on the page';
  $('speech-rate-out').textContent = `${p.audio.speechRate}×`;
  const s = $('sample');
  s.classList.toggle('contrast', p.visual.highContrast);
  s.classList.toggle('dyslexic', p.cognitive.dyslexicFont);
  s.classList.toggle('targets', p.motor.targetExpansion);
  s.style.setProperty('--s', p.visual.fontScale);
  s.style.setProperty('--l', p.visual.lineHeight ?? 1.4);
}

$('settings-form').addEventListener('input', preview);
$('settings-form').addEventListener('change', async () => {
  await chrome.storage.local.set({ userProfile: read() });
  $('save-msg').textContent = 'Saved';
});
$('settings-form').addEventListener('submit', (e) => e.preventDefault());

$('server-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const say = (text, bad) => { $('server-msg').textContent = text; $('server-msg').classList.toggle('error', Boolean(bad)); };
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

chrome.storage.local.get(['userProfile', 'backendUrl']).then(({ userProfile, backendUrl }) => {
  fill(userProfile);
  $('backend-url').value = backendUrl || '';
  $('welcome').hidden = !location.search.includes('welcome');
  preview();
});
