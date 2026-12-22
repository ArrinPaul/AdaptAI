const $ = (id) => document.getElementById(id);
const SLOW_MS = 1200; // average time per click, or any two misses, that suggests larger targets

function showStep(n) {
  document.querySelectorAll('.step').forEach((el) => { el.hidden = el.id !== `step-${n}`; });
  $('progress').textContent = `Step ${n} of 4`;
  $(`step-${n}`).querySelector('h1').focus(); // so screen readers announce the new step
  if (n === 3) startMotorTest();
  if (n === 4) renderResult();
}

function readProfile() {
  const form = new FormData($('profile-form'));
  const visual = form.get('visual');
  const cognitive = form.getAll('cognitive');
  return {
    visual: {
      highContrast: visual === 'high_contrast' || visual === 'both',
      fontScale: visual === 'scaled_text' || visual === 'both' ? 1.5 : 1,
      lineHeight: cognitive.includes('spacing') ? 1.8 : null,
    },
    cognitive: { dyslexicFont: cognitive.includes('dyslexic'), simplifyText: cognitive.includes('simplified') },
    motor: { targetExpansion: $('targets').checked },
    audio: { speechRate: 1 },
  };
}

function renderResult() {
  const profile = readProfile();
  profile.motor.targetExpansion = false; // shown by its own checkbox
  const labels = self.AdaptCore.describeProfile(profile);
  $('result').replaceChildren(...(labels.length ? labels : ['Pages keep their normal look']).map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
}

// ---- Click test: three hits, timed, counting misses ----
let clicks, misses, startedAt;
function startMotorTest() {
  clicks = 0;
  misses = 0;
  startedAt = performance.now();
  $('motor-target-btn').disabled = false;
  $('btn-calc-persona').textContent = 'Skip';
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
  $('targets').checked = slow;
  $('targets-why').textContent = slow
    ? 'Turned on, because the small dot took a while to hit.'
    : 'Left off, because you hit the small dot easily.';
  $('motor-hint').textContent = 'Done';
  e.target.disabled = true;
  $('btn-calc-persona').textContent = 'Next';
});

$('btn-next-2').addEventListener('click', () => showStep(2));
$('btn-next-3').addEventListener('click', () => showStep(3));
$('btn-calc-persona').addEventListener('click', () => showStep(4));
document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => showStep(Number(b.dataset.back))));

$('profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await chrome.storage.local.set({ userProfile: readProfile(), extensionEnabled: true });
  location.href = '../profile/profile.html?welcome';
});
