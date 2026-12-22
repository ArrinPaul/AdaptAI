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
  if (n === 4) showSample($('sample'), readProfile());
  if (n === 5) showReady();
}

// ---- Answers ----
const readAnswers = () => {
  const data = new FormData(form);
  return { visual: data.get('visual'), cognitive: data.getAll('cognitive'), targets: data.has('targets'), auto: data.has('auto') };
};
function fillAnswers(a) {
  form.elements.visual.value = a.visual;
  form.querySelectorAll('[name=cognitive]').forEach((el) => { el.checked = a.cognitive.includes(el.value); });
  form.elements.targets.checked = a.targets;
  form.elements.auto.checked = a.auto;
}
function answersFrom({ userProfile, autoAdapt }) {
  const p = self.AdaptCore.normalizeProfile(userProfile);
  const larger = p.visual.fontScale > 1;
  return {
    visual: larger && p.visual.highContrast ? 'both' : larger ? 'scaled_text' : p.visual.highContrast ? 'high_contrast' : 'standard',
    cognitive: [p.cognitive.dyslexicFont && 'dyslexic', p.visual.lineHeight && 'spacing', p.cognitive.simplifyText && 'simplified'].filter(Boolean),
    targets: p.motor.targetExpansion,
    auto: autoAdapt !== false,
  };
}
function readProfile() {
  const a = readAnswers();
  const before = self.AdaptCore.normalizeProfile(saved.userProfile || {});
  const larger = a.visual === 'scaled_text' || a.visual === 'both';
  return {
    visual: {
      highContrast: a.visual === 'high_contrast' || a.visual === 'both',
      // Running setup again keeps sizes that were fine-tuned on the settings page.
      fontScale: larger ? (before.visual.fontScale > 1 ? before.visual.fontScale : 1.5) : 1,
      lineHeight: a.cognitive.includes('spacing') ? before.visual.lineHeight ?? 1.8 : null,
    },
    cognitive: { dyslexicFont: a.cognitive.includes('dyslexic'), simplifyText: a.cognitive.includes('simplified') },
    motor: { targetExpansion: a.targets },
    audio: before.audio,
  };
}

form.addEventListener('change', () => {
  sessionStorage.setItem('setup', JSON.stringify(readAnswers()));
  showSample($('sample'), readProfile());
});
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (currentStep() !== 4) { location.hash = currentStep() + 1; return; } // Enter in an earlier step
  await chrome.storage.local.set({ userProfile: readProfile(), autoAdapt: readAnswers().auto, extensionEnabled: true });
  sessionStorage.removeItem('setup');
  location.hash = 5;
});

// ---- Click test: three hits, timed, counting misses ----
let clicks, misses, startedAt;
function startMotorTest() {
  clicks = 0;
  misses = 0;
  startedAt = performance.now();
  $('motor-target-btn').disabled = false;
  $('motor-next').textContent = 'Skip';
  $('motor-hint').textContent = 'It moves after each click. If small targets are hard to hit, AdaptAI will suggest larger buttons.';
}
$('motor-area').addEventListener('click', (e) => {
  if (clicks >= 3) return;
  if (e.target !== $('motor-target-btn')) { misses++; return; }
  clicks++;
  if (clicks < 3) {
    e.target.style.left = `${10 + Math.random() * 75}%`;
    e.target.style.top = `${10 + Math.random() * 70}%`;
    $('motor-hint').textContent = `${3 - clicks} more`;
    return;
  }
  const slow = (performance.now() - startedAt) / 3 > SLOW_MS || misses >= 2;
  form.elements.targets.checked = slow;
  form.dispatchEvent(new Event('change'));
  $('targets-why').textContent = slow ? 'Turned on, because the small dot took a while to hit.' : 'Left off, because you hit the small dot easily.';
  $('motor-hint').textContent = 'Done';
  e.target.disabled = true;
  $('motor-next').textContent = 'Next';
  $('motor-next').focus();
});

// ---- Ready ----
async function showReady() {
  const { userProfile, autoAdapt } = await chrome.storage.local.get(['userProfile', 'autoAdapt']);
  if (!userProfile) { location.hash = 1; return; } // opened directly, before finishing
  $('ready-hint').textContent = autoAdapt !== false
    ? 'Your settings now apply to every site you open. The toolbar in the corner of each page can restore it.'
    : 'Press Adapt in the corner of any page to use your settings.';
  $('account-block').hidden = !self.AdaptCore.normalizeProfile(userProfile).cognitive.simplifyText;
}

document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.go; }));
window.addEventListener('hashchange', showStep);

chrome.storage.local.get(['userProfile', 'autoAdapt']).then((stored) => {
  saved = stored;
  const draft = sessionStorage.getItem('setup');
  if (draft) fillAnswers(JSON.parse(draft));
  else if (stored.userProfile) fillAnswers(answersFrom(stored));
  showAccount($('account'));
  showShortcuts($('shortcuts'));
  showStep();
});
