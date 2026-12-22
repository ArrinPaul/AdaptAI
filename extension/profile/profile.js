// Settings page: every change saves at once and shows in the preview.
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
  showSample($('sample'), p);
  const page = Number(document.documentElement.style.getPropertyValue('--size')) || 1;
  $('sample').style.setProperty('--s', p.visual.fontScale / page); // real size, whatever size the page is
}

$('settings-form').addEventListener('input', preview);
$('settings-form').addEventListener('change', async () => {
  await chrome.storage.local.set({ userProfile: read(), autoAdapt: $('auto-adapt').checked });
  applyToPage(read()); // after a slider is let go, so it does not move while being dragged
  preview();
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

// ---- Sites the reader turned off in the popup ----
function showSkipped(sites) {
  $('skip-block').hidden = !sites.length;
  $('skip-list').replaceChildren(...sites.map((site) => {
    const li = document.createElement('li');
    li.className = 'set';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn small';
    button.textContent = 'Adapt again';
    button.setAttribute('aria-label', `Adapt ${site} again`);
    button.addEventListener('click', async () => {
      const { skipSites = [] } = await chrome.storage.local.get('skipSites');
      const left = skipSites.filter((x) => x !== site);
      await chrome.storage.local.set({ skipSites: left });
      showSkipped(left);
    });
    li.append(site, button);
    return li;
  }));
}

chrome.storage.local.get(['userProfile', 'autoAdapt', 'skipSites', 'backendUrl']).then((stored) => {
  fill(stored.userProfile);
  applyToPage(stored.userProfile);
  $('auto-adapt').checked = stored.autoAdapt !== false;
  $('backend-url').value = stored.backendUrl || '';
  showSkipped(stored.skipSites || []);
  showShortcuts($('shortcuts'));
  preview();
});
