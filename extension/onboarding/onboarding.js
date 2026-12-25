// The step lives in the address (#1 to #5), so the browser's Back button and a reload both work.
// Answers are kept in sessionStorage until they are saved.
const SLOW_MS = 1200; // average time per click, or any two misses, that suggests larger targets
const form = $('profile-form');
let saved = {};            // what is stored now
const touched = new Set(); // the answers changed here and not saved yet

const currentStep = () => { const n = Number(location.hash.slice(1)); return [1, 2, 3, 4, 5].includes(n) ? n : 1; };

function showStep() {
  const n = currentStep();
  document.querySelectorAll('.step').forEach((el) => { el.hidden = el.id !== `step-${n}`; });
  document.querySelectorAll('#steps li').forEach((li, i) => {
    li.className = i + 1 < n ? 'done' : '';
    if (i + 1 === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
  scrollTo(0, 0);
  $(`step-${n}`).querySelector('h1').focus({ preventScroll: true }); // so screen readers announce the new step
  if (n === 3) startMotorTest();
  if (n === 5) showReady();
}

// ---- Answers ----
const readAnswers = () => {
  const data = new FormData(form);
  return { size: data.get('size'), theme: data.get('theme'), cognitive: data.getAll('cognitive'), targets: data.has('targets'), auto: data.has('auto') };
};
function fillAnswers(a) {
  form.elements.size.value = a.size;
  form.querySelectorAll('[name=theme]').forEach((el) => { el.checked = el.value === a.theme; }); // none, for a theme that only the settings page offers
  form.querySelectorAll('[name=cognitive]').forEach((el) => { el.checked = a.cognitive.includes(el.value); });
  form.elements.targets.checked = a.targets;
  form.elements.auto.checked = a.auto;
}
// The settings page allows any size. Setup shows the closest of its three.
const nearestSize = (scale) => (scale <= 1 ? '1' : scale < 1.45 ? '1.3' : '1.6');
function answersFrom({ userProfile, autoAdapt }) {
  const p = self.AdaptCore.normalizeProfile(userProfile);
  return {
    size: nearestSize(p.visual.fontScale),
    theme: p.visual.theme,
    cognitive: [p.cognitive.dyslexicFont && 'dyslexic', p.visual.lineHeight && 'spacing', p.cognitive.simplifyText && 'simplified'].filter(Boolean),
    targets: p.motor.targetExpansion,
    auto: autoAdapt !== false,
  };
}
// Only what was changed here. Everything else keeps its newest stored value, whatever other tab it came from.
function readProfile() {
  const a = readAnswers();
  const before = self.AdaptCore.normalizeProfile(saved.userProfile || {});
  const cognitive = touched.has('cognitive') ? { dyslexicFont: a.cognitive.includes('dyslexic'), simplifyText: a.cognitive.includes('simplified') } : {};
  const spacing = a.cognitive.includes('spacing') ? before.visual.lineHeight ?? 1.8 : null;
  return {
    ...before,
    visual: {
      theme: touched.has('theme') ? a.theme : before.visual.theme,
      fontScale: touched.has('size') && nearestSize(before.visual.fontScale) !== a.size ? Number(a.size) : before.visual.fontScale,
      lineHeight: touched.has('cognitive') ? spacing : before.visual.lineHeight,
    },
    cognitive: { ...before.cognitive, ...cognitive },
    motor: { targetExpansion: touched.has('targets') ? a.targets : before.motor.targetExpansion },
  };
}
const savedKey = () => JSON.stringify(saved.userProfile ?? null);
function keepDraft() {
  if (touched.size) sessionStorage.setItem('setup', JSON.stringify({ answers: readAnswers(), touched: [...touched], savedKey: savedKey() }));
  else sessionStorage.removeItem('setup');
}

// Shows the answers on this page at once, so nobody has to finish setup in text they cannot read.
function applyHere() {
  const p = readProfile();
  applyToPage(p);
  showSample($('sample'), p);
  $('sample').style.setProperty('--s', 1); // the page around it is already at this size
}
form.addEventListener('change', (e) => {
  touched.add(e.target === form ? 'targets' : e.target.name);
  if (e.target.name === 'targets') $('targets-why').textContent = t('Buttons and links get more space around them.');
  keepDraft();
  const top = e.target.getBoundingClientRect?.().top;
  applyHere();
  // Resizing moves everything: keep the choice just made under the pointer.
  if (top !== undefined && e.target !== form) scrollBy(0, e.target.getBoundingClientRect().top - top);
});
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (currentStep() !== 4) { location.hash = currentStep() + 1; return; } // Enter in an earlier step
  saved = await chrome.storage.local.get(['userProfile', 'autoAdapt']);
  const autoAdapt = touched.has('auto') ? readAnswers().auto : saved.autoAdapt !== false;
  const userProfile = readProfile();
  touched.clear();
  keepDraft();
  await chrome.storage.local.set({ userProfile, autoAdapt, extensionEnabled: true, showTip: true });
  location.hash = 5;
});
// Settings changed in another tab: show them here, except for the answers given in this one.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes.userProfile || changes.autoAdapt)) return;
  if (changes.userProfile) saved.userProfile = changes.userProfile.newValue;
  if (changes.autoAdapt) saved.autoAdapt = changes.autoAdapt.newValue;
  if (!saved.userProfile) return;
  const mine = readAnswers(), stored = answersFrom(saved);
  fillAnswers(Object.fromEntries(Object.keys(stored).map((k) => [k, touched.has(k) ? mine[k] : stored[k]])));
  keepDraft();
  applyHere();
});

// ---- Terms and policies: a pop-up over setup until they are accepted ----
const { TERMS_VERSION } = self.AdaptCore;
let accepted = false;
$('accept').addEventListener('change', () => { $('accept-msg').textContent = ''; });
$('welcome-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('accept').checked) {
    $('accept-msg').textContent = t('Tick the box to accept the terms and policies, then continue');
    $('accept').focus();
    return;
  }
  await chrome.storage.local.set({ termsAccepted: { version: TERMS_VERSION, date: new Date().toISOString() } });
  accepted = true;
  $('welcome').close();
  showStep();
});
$('welcome').addEventListener('close', () => { if (!accepted) $('welcome').showModal(); }); // closedby="none" ignores Escape. This is for browsers without it.

// ---- Click test: three hits, timed from the first one so that reading and scrolling do not count ----
let clicks, misses, startedAt, byKeyboard;
function startMotorTest() {
  clicks = 0;
  misses = 0;
  byKeyboard = false;
  $('motor-target-btn').disabled = false;
  $('motor-count').textContent = '0 / 3';
  $('motor-next').textContent = t('Skip');
  $('motor-next').classList.remove('btn-main');
  $('motor-hint').textContent = t('It moves after each click. If small targets are hard to hit, AdaptAI will suggest larger buttons.');
}
$('motor-area').addEventListener('click', (e) => {
  if (clicks >= 3) return;
  if (e.target !== $('motor-target-btn')) { misses++; return; }
  if (e.detail === 0) byKeyboard = true; // says nothing about hitting small targets
  if (!clicks) startedAt = performance.now();
  clicks++;
  $('motor-count').textContent = `${clicks} / 3`;
  if (clicks < 3) {
    e.target.style.left = `${10 + Math.random() * 75}%`;
    e.target.style.top = `${10 + Math.random() * 70}%`;
    $('motor-hint').textContent = t('{0} more', 3 - clicks);
    return;
  }
  const slow = !byKeyboard && ((performance.now() - startedAt) / 2 > SLOW_MS || misses >= 2);
  // Larger buttons that are already on stay on: the test may suggest them, never take them away.
  const wasOn = form.elements.targets.checked;
  if (slow && !wasOn) { form.elements.targets.checked = true; form.dispatchEvent(new Event('change')); }
  $('targets-why').textContent = t(slow && !wasOn ? 'Turned on, because the small dot took a while to hit.' : wasOn || byKeyboard ? 'Buttons and links get more space around them.' : 'Left off, because you hit the small dot easily.');
  $('motor-hint').textContent = t('Done');
  e.target.disabled = true;
  $('motor-next').textContent = t('Next');
  $('motor-next').classList.add('btn-main');
  $('motor-next').focus();
});

// ---- Ready ----
async function showReady() {
  const { userProfile, autoAdapt, authToken } = await chrome.storage.local.get(['userProfile', 'autoAdapt', 'authToken']);
  if (!userProfile) { location.hash = 1; return; } // opened directly, before finishing
  if (touched.size) { location.hash = 4; return; } // changed after saving: Save comes first
  $('account-block').querySelector('summary').textContent = t(authToken ? 'Your account' : 'Create your account');
  $('ready-hint').textContent = autoAdapt !== false
    ? t('Your settings now apply to every site you open. To see a page as it was, press Restore in its corner.')
    : t('Press Adapt in the corner of any page to use your settings.');
  $('account-block').hidden = !self.AdaptCore.normalizeProfile(userProfile).cognitive.simplifyText;
}

document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.go; }));
window.addEventListener('hashchange', showStep);

Promise.all([chrome.storage.local.get(['userProfile', 'autoAdapt', 'termsAccepted']), loadLanguage()]).then(([stored]) => {
  showLanguages($('language'));
  showLanguages($('welcome-language'));
  saved = stored;
  if (stored.userProfile) fillAnswers(answersFrom(stored));
  const draft = JSON.parse(sessionStorage.getItem('setup') || 'null');
  if (draft?.touched && draft.savedKey === savedKey()) { // an old draft never beats newer settings
    fillAnswers(draft.answers);
    draft.touched.forEach((name) => touched.add(name));
  } else sessionStorage.removeItem('setup');
  applyHere();
  showAccount($('account'));
  showShortcuts($('shortcuts'));
  showStep();
  if (stored.termsAccepted?.version !== TERMS_VERSION) $('welcome').showModal(); // new terms ask again
});
