// The step lives in the address (#1 to #5), so the browser's Back button and a reload both work.
// Answers are kept in sessionStorage until they are saved.
const SLOW_MS = 1200; // average time per click, or any two misses, that suggests larger targets
const form = $('profile-form');
let saved = {}; // what is already stored, when setup is run again

const currentStep = () => { const n = Number(location.hash.slice(1)); return n >= 1 && n <= 5 ? n : 1; };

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
  form.elements.theme.value = a.theme;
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
function readProfile() {
  const a = readAnswers();
  const before = self.AdaptCore.normalizeProfile(saved.userProfile || {});
  return {
    visual: {
      // Themes chosen on the settings page are not all offered here, so none may be selected.
      theme: a.theme || before.visual.theme,
      // Running setup again keeps sizes that were fine-tuned on the settings page.
      fontScale: nearestSize(before.visual.fontScale) === a.size ? before.visual.fontScale : Number(a.size),
      lineHeight: a.cognitive.includes('spacing') ? before.visual.lineHeight ?? 1.8 : null,
    },
    cognitive: { dyslexicFont: a.cognitive.includes('dyslexic'), simplifyText: a.cognitive.includes('simplified'), language: before.cognitive.language },
    motor: { targetExpansion: a.targets },
    audio: before.audio,
    tools: before.tools,
  };
}

// Shows the answers on this page at once, so nobody has to finish setup in text they cannot read.
function applyHere() {
  const p = readProfile();
  applyToPage(p);
  showSample($('sample'), p);
  $('sample').style.setProperty('--s', 1); // the page around it is already at this size
}
form.addEventListener('change', (e) => {
  sessionStorage.setItem('setup', JSON.stringify(readAnswers()));
  const top = e.target.getBoundingClientRect?.().top;
  applyHere();
  // Resizing moves everything: keep the choice just made under the pointer.
  if (top !== undefined && e.target !== form) scrollBy(0, e.target.getBoundingClientRect().top - top);
});
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (currentStep() !== 4) { location.hash = currentStep() + 1; return; } // Enter in an earlier step
  if (!$('accept').checked) {
    $('accept-msg').textContent = t('Tick the box to accept the terms and policies, then save');
    $('accept').focus();
    return;
  }
  await chrome.storage.local.set({ termsAccepted: { version: TERMS_VERSION, date: new Date().toISOString() }, userProfile: readProfile(), autoAdapt: readAnswers().auto, extensionEnabled: true, showTip: true });
  sessionStorage.removeItem('setup');
  location.hash = 5;
});

// ---- Terms and policies ----
const { TERMS_VERSION } = self.AdaptCore;
$('accept').addEventListener('change', () => { $('accept-msg').textContent = ''; });
function showPolicy(name) {
  const text = $('policy-text');
  text.innerHTML = self.AdaptPolicies[name]; // our own text, bundled with the extension
  text.querySelectorAll('a[href^="http"]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
  const title = text.querySelector('h1');
  title.id = 'policy-title';
  title.tabIndex = -1;
  if (!$('policy').open) $('policy').showModal();
  text.scrollTop = 0;
  title.focus();
}
document.querySelectorAll('[data-policy]').forEach((b) => b.addEventListener('click', () => showPolicy(b.dataset.policy)));
$('policy').addEventListener('click', (e) => {
  if (e.target === $('policy')) $('policy').close(); // the dimmed area
  const name = e.target.closest('a')?.getAttribute('href');
  if (Object.hasOwn(self.AdaptPolicies, name)) { e.preventDefault(); showPolicy(name); } // from one policy to another
});
$('policy-close').addEventListener('click', () => $('policy').close());

// ---- Click test: three hits, timed, counting misses ----
let clicks, misses, startedAt;
function startMotorTest() {
  clicks = 0;
  misses = 0;
  startedAt = performance.now();
  $('motor-target-btn').disabled = false;
  $('motor-next').textContent = t('Skip');
  $('motor-hint').textContent = t('It moves after each click. If small targets are hard to hit, AdaptAI will suggest larger buttons.');
}
$('motor-area').addEventListener('click', (e) => {
  if (clicks >= 3) return;
  if (e.target !== $('motor-target-btn')) { misses++; return; }
  clicks++;
  if (clicks < 3) {
    e.target.style.left = `${10 + Math.random() * 75}%`;
    e.target.style.top = `${10 + Math.random() * 70}%`;
    $('motor-hint').textContent = t('{0} more', 3 - clicks);
    return;
  }
  const slow = (performance.now() - startedAt) / 3 > SLOW_MS || misses >= 2;
  form.elements.targets.checked = slow;
  form.dispatchEvent(new Event('change'));
  $('targets-why').textContent = slow ? t('Turned on, because the small dot took a while to hit.') : t('Left off, because you hit the small dot easily.');
  $('motor-hint').textContent = t('Done');
  e.target.disabled = true;
  $('motor-next').textContent = t('Next');
  $('motor-next').focus();
});

// ---- Ready ----
async function showReady() {
  const { userProfile, autoAdapt } = await chrome.storage.local.get(['userProfile', 'autoAdapt']);
  if (!userProfile) { location.hash = 1; return; } // opened directly, before finishing
  $('ready-hint').textContent = autoAdapt !== false
    ? t('Your settings now apply to every site you open. The toolbar in the corner of each page can restore it.')
    : t('Press Adapt in the corner of any page to use your settings.');
  $('account-block').hidden = !self.AdaptCore.normalizeProfile(userProfile).cognitive.simplifyText;
}

document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.go; }));
window.addEventListener('hashchange', showStep);

Promise.all([chrome.storage.local.get(['userProfile', 'autoAdapt', 'termsAccepted']), loadLanguage()]).then(([stored]) => {
  showLanguages($('language'));
  saved = stored;
  $('accept').checked = stored.termsAccepted?.version === TERMS_VERSION; // new terms ask again
  const draft = sessionStorage.getItem('setup');
  if (draft) fillAnswers(JSON.parse(draft));
  else if (stored.userProfile) fillAnswers(answersFrom(stored));
  applyHere();
  showAccount($('account'));
  showShortcuts($('shortcuts'));
  showStep();
});
