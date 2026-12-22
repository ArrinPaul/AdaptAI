// Runs in every page: applies the reader's settings, and shows the toolbar and the assistant.
// Wrapped in a block, and skipped if a working copy is here, because it can be added to a page twice.
if (!self.adaptaiIsRunning?.()) {
self.adaptaiIsRunning = () => Boolean(chrome.runtime?.id);

const { normalizeProfile, profileFor, shouldAutoAdapt, fitParagraphs, MAX_PARAGRAPHS, THEMES, THEME_NAMES, AI_CONSENT_VERSION } = self.AdaptCore;
let t = self.AdaptStrings.translator();
const HOST_ID = 'adaptai-widget-host';

// ---------------------------------------------------------------
// Adapting the page
// ---------------------------------------------------------------
let originals = [];      // [{ el, nodes }] so links and their event listeners come back exactly
let adapted = false;
let automatic = false;   // adapted by itself, not by the reader pressing Adapt
let dismissed = false;   // the reader pressed Restore, so leave this page alone
let profile = normalizeProfile();
let run = 0;             // goes up on every adapt/restore, so a late AI reply is ignored
let lastRewrite = null;  // { key, paragraphs } so adapting again does not call the AI again

const isVisible = (el) => (el.checkVisibility ? el.checkVisibility() : true);

// Paragraphs and prose list items worth rewriting. Media, code and controls are never touched.
function getTargets() {
  const found = [];
  for (const el of document.querySelectorAll('p, main li, article li')) {
    if (found.length === MAX_PARAGRAPHS) break;
    if (el.closest('nav, footer, [contenteditable="true"], pre')) continue;
    if (el.querySelector('p, ul, ol, div, table, img, svg, video, iframe, input, button, select, textarea, code, math')) continue;
    if (el.textContent.trim().length > 40 && isVisible(el)) found.push(el);
  }
  return found;
}
const textOf = (el) => el.textContent.trim().replace(/\s+/g, ' ');

// Puts new text in a paragraph and re-links any original link whose words are still there.
function replaceText(el, text) {
  originals.push({ el, nodes: [...el.childNodes], dir: el.getAttribute('dir'), lang: el.getAttribute('lang') });
  el.dir = 'auto'; // the new text may be in another language
  if (profile.cognitive.language !== 'same') el.lang = profile.cognitive.language;
  const parts = [];
  let rest = text;
  for (const link of el.querySelectorAll('a[href]')) {
    const label = textOf(link);
    const at = label.length > 1 ? rest.toLowerCase().indexOf(label.toLowerCase()) : -1;
    if (at === -1) continue;
    const copy = link.cloneNode(false);
    copy.textContent = rest.slice(at, at + label.length);
    parts.push(rest.slice(0, at), copy);
    rest = rest.slice(at + label.length);
  }
  el.replaceChildren(...parts, rest);
}

// Contrast themes recolour all text, so every painted background must change with it.
function markBackgrounds(top) {
  const marks = []; // read every style first, then write: mixing the two makes big pages crawl
  for (const el of [top, ...top.querySelectorAll('*')]) {
    if (el.id === HOST_ID || el instanceof SVGElement || el.hasAttribute('data-adaptai-bg')) continue;
    const { backgroundColor, backgroundImage, maskImage } = getComputedStyle(el);
    if (maskImage && maskImage !== 'none') marks.push([el, 'icon']); // the background is the icon
    else if (backgroundImage.includes('gradient')) marks.push([el, 'gradient']);
    else if (backgroundColor !== 'rgba(0, 0, 0, 0)') marks.push([el, '']);
  }
  for (const [el, kind] of marks) el.setAttribute('data-adaptai-bg', kind);
}
let flags = [];      // what is on now, e.g. ['on', 'dark', 'scale']
let sizes = {};      // CSS variables that go with the flags
let repairs = 0;
let focusRefresh = null;
let changed = new Set(); // elements whose class changed, waiting to be checked
const themed = () => flags.includes('themed');

const isLoading = () => document.readyState === 'loading';
// While the page loads its colours are not known yet, so a theme covers everything instead of flashing.
const wanted = () => [...flags, ...(themed() && isLoading() ? ['loading'] : [])].join(' ');

function showFlags() {
  const root = document.documentElement; // looked up each time: some sites replace it
  for (const name of ['--adaptai-scale', '--adaptai-lines']) {
    if (sizes[name]) root.style.setProperty(name, sizes[name]); else root.style.removeProperty(name);
  }
  if (flags.length) root.dataset.adaptai = wanted(); else delete root.dataset.adaptai;
  if (!themed()) document.querySelectorAll('[data-adaptai-bg]').forEach((el) => el.removeAttribute('data-adaptai-bg'));
  else if (!isLoading()) markBackgrounds(document.body);
}

// Pages keep adding content and opening menus, and some rebuild themselves, which wipes out what we added.
const watcher = new MutationObserver((changes) => {
  if (!chrome.runtime?.id) { watcher.disconnect(); return; } // the extension was updated: the new copy takes over
  if (!document.documentElement) return;
  const lostToolbar = ui && document.body && !ui.host.isConnected;
  if ((lostToolbar || (document.documentElement.dataset.adaptai || '') !== wanted()) && repairs < 20) {
    repairs++; // the limit stops an endless fight with a page that keeps removing us
    if (lostToolbar) document.body.append(ui.host);
    showFlags();
    return;
  }
  if (focusOn && !focusRefresh && changes.some((c) => c.addedNodes.length)) {
    focusRefresh = setTimeout(() => { focusRefresh = null; if (focusOn) markFocus(); }, 500);
  }
  if (!themed() || isLoading()) return;
  for (const { type, target, addedNodes } of changes) {
    if (type === 'attributes') {
      if (!changed.size) setTimeout(checkChanged, 200);
      changed.add(target);
    }
    for (const n of addedNodes) if (n.nodeType === 1 && n.isConnected) markBackgrounds(n);
  }
});
function checkChanged() {
  const list = [...changed].filter((el) => el.isConnected);
  changed = new Set();
  if (!themed()) return;
  if (list.length > 30 || list.some((el) => el.contains(document.body))) markBackgrounds(document.body);
  else list.forEach(markBackgrounds);
}

function applySettings() {
  const p = profile;
  flags = ['on'];
  sizes = {};
  if (focusOn) flags.push('focus');
  if (p.visual.theme !== 'page') flags.push('themed', `theme-${p.visual.theme}`);
  if (p.visual.fontScale > 1) { flags.push('scale'); sizes['--adaptai-scale'] = p.visual.fontScale; }
  if (p.visual.lineHeight) { flags.push('lines'); sizes['--adaptai-lines'] = p.visual.lineHeight; }
  if (p.cognitive.dyslexicFont) flags.push('font');
  if (p.motor.targetExpansion) flags.push('targets');
  if (automatic && flags.filter((x) => x !== 'focus').length === 1) { flags = focusOn ? ['focus'] : []; adapted = false; automatic = false; } // nothing to change
  showFlags();
  updateToolbar();
}

function restoreText() {
  run++; // a rewrite still on its way is no longer wanted
  for (const { el, nodes, dir, lang } of originals) {
    el.replaceChildren(...nodes);
    for (const [name, value] of [['dir', dir], ['lang', lang]]) if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
  }
  originals = [];
}

function restorePage() {
  restoreText();
  adapted = false;
  automatic = false;
  flags = [];
  sizes = {};
  showFlags();
  stopSpeech();
  setFocus(false);
  setStatus('');
  updateToolbar();
}

const SETTINGS = ['extensionEnabled', 'autoAdapt', 'skipSites', 'userProfile', 'siteSettings', 'language'];
async function loadSettings() {
  if (!chrome.runtime?.id) { setStatus(t('AdaptAI was updated. Reload this page to use it')); return { enabled: false, auto: false }; }
  const stored = await chrome.storage.local.get(SETTINGS);
  profile = normalizeProfile(profileFor(stored, location.hostname));
  t = self.AdaptStrings.translator(stored.language);
  return { enabled: stored.extensionEnabled !== false, auto: shouldAutoAdapt(stored, location.hostname) };
}

// Automatic adapting changes only how the page looks. It never sends page text anywhere.
function adaptAutomatically() {
  adapted = true;
  automatic = true;
  applySettings();
}

async function toggleAdapt() {
  if (adapted) {
    const wasAutomatic = automatic;
    dismissed = true;
    restorePage();
    if (wasAutomatic) setStatus(t('To always leave this site as it is, open the AdaptAI menu'), 6000);
    return;
  }
  if (!(await loadSettings()).enabled) return;
  dismissed = false;
  adapted = true;
  applySettings();
  if (profile.cognitive.simplifyText) await rewritePage();
}

// Sends page text to the AI, so it runs only when the reader presses Adapt or Plain language.
async function rewritePage() {
  const targets = getTargets();
  const paragraphs = fitParagraphs(targets.map(textOf));
  if (!paragraphs.length) { setStatus(t('No long paragraphs found to rewrite'), 4000); return; }
  const thisRun = ++run;
  const { language } = profile.cognitive;
  const key = JSON.stringify([language, paragraphs]);
  if (lastRewrite?.key !== key) {
    setStatus(t('Rewriting in plain language'));
    const reply = await sendToAi({ action: 'rewrite', paragraphs, language });
    if (thisRun !== run) return;
    if (!reply.ok) { setStatus(`${t('Text not rewritten.')} ${t(reply.error)}`, 8000); return; }
    lastRewrite = { key, paragraphs: reply.paragraphs };
  }
  lastRewrite.paragraphs.forEach((text, i) => { if (text) replaceText(targets[i], text); });
  setStatus(t('Rewritten by AI. Restore shows the original'), 6000);
  updateToolbar();
}

// A quick change for this page only. The settings page changes it for good.
function setTheme(theme) {
  flags = flags.filter((f) => !f.startsWith('theme'));
  if (theme !== 'page') flags.push('themed', `theme-${theme}`);
  showFlags();
  updateToolbar();
}
const currentTheme = () => flags.find((f) => f.startsWith('theme-'))?.slice(6) || 'page';

// Never rejects: { ok: true, ... } or { ok: false, error }.
async function send(message) {
  try { return await chrome.runtime.sendMessage(message) || { ok: false, error: 'No reply' }; }
  catch { return { ok: false, error: 'AdaptAI was updated. Reload this page to use it' }; }
}

// Text from a page with a password or card form is never sent, whatever the reader pressed.
const isPrivatePage = () => [...document.querySelectorAll('input[type="password"], input[autocomplete^="cc-"]')].some(isVisible);

async function sendToAi(message) {
  if (isPrivatePage()) return { ok: false, error: 'This page has a sign-in or payment form, so its text was not sent' };
  let reply = await send(message);
  if (reply.error === 'AI_CONSENT') {
    if (!await askConsent()) return { ok: false, error: 'Nothing was sent' };
    reply = await send(message);
  }
  return reply;
}
// Shown once, before anything is sent. Closing it or doing nothing means no.
function askConsent() {
  ui.consent.hidden = false;
  setStatus('');
  ui.consent.focus(); // not a button, so a stray Enter cannot agree
  return new Promise((resolve) => {
    const answer = async (yes) => {
      if (yes) await chrome.storage.local.set({ aiConsent: { version: AI_CONSENT_VERSION, date: new Date().toISOString() } });
      if (ui) ui.consent.hidden = true;
      resolve(yes);
    };
    ui.answerConsent?.(false); // an earlier question that was never answered
    ui.answerConsent = (yes) => { ui.answerConsent = null; answer(yes); };
  });
}

// ---------------------------------------------------------------
// Finding the article, and focus mode
// ---------------------------------------------------------------
const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, dt, dd, figcaption';
const paragraphText = (el) => [...el.querySelectorAll('p')].reduce((n, p) => n + p.textContent.length, 0);

// The element that holds the article, or null when the page does not have one.
function findArticle() {
  const options = [...document.querySelectorAll('article, main, [role="main"]')].map((el) => [el, paragraphText(el)]);
  const [best] = options.sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 400) return null;
  // Prefer the smallest one that still holds nearly all of the text.
  return options.filter(([, n]) => n >= best[1] * 0.9).at(-1)[0];
}
function getReadable(limit = Infinity) {
  const found = [];
  for (const el of (findArticle() || document.body).querySelectorAll(BLOCKS)) {
    if (found.length >= limit) break;
    if (el.closest('nav, footer, aside, [aria-hidden="true"], [data-adaptai-hide]') || el.querySelector(BLOCKS)) continue;
    if (el.textContent.trim().length > 1 && isVisible(el)) found.push(el);
  }
  return found;
}

let focusOn = false;
let focusBlocks = [];
let focusTimer;
const CLUTTER = 'aside, nav, [role="complementary"], [role="navigation"], [role="banner"], ins.adsbygoogle, iframe[id*="google_ads"], [id^="div-gpt-ad"], [class~="ad"], [class~="ads"], [class~="advert"]';

function setFocus(on) {
  focusOn = on;
  for (const name of ['hide', 'dim']) document.querySelectorAll(`[data-adaptai-${name}]`).forEach((el) => el.removeAttribute(`data-adaptai-${name}`));
  focusBlocks = [];
  flags = flags.filter((f) => f !== 'focus');
  if (on) {
    markFocus();
    flags.push('focus');
  }
  showFlags();
  updateToolbar();
}
function markFocus() {
  const article = findArticle();
  if (article) {
    // Everything beside the article, at each level up to the page itself.
    for (let el = article; el && el !== document.body; el = el.parentElement) {
      for (const other of el.parentElement?.children || []) {
        if (other !== el && other.id !== HOST_ID && !other.matches('script, style, link, dialog')) other.setAttribute('data-adaptai-hide', '');
      }
    }
    article.querySelectorAll(CLUTTER).forEach((el) => el.setAttribute('data-adaptai-hide', ''));
  }
  focusBlocks = getReadable();
  focusOnMiddle();
}
function focusBlock(current) {
  for (const el of focusBlocks) el.toggleAttribute('data-adaptai-dim', el !== current);
}
// The paragraph nearest the middle of the window. Works with a mouse wheel, a keyboard or touch.
function focusOnMiddle() {
  const middle = window.innerHeight * 0.4;
  let best = null, distance = Infinity;
  for (const el of focusBlocks) {
    const { top, bottom } = el.getBoundingClientRect();
    const d = top > middle ? top - middle : bottom < middle ? middle - bottom : 0;
    if (d < distance) { best = el; distance = d; }
  }
  focusBlock(best);
}
window.addEventListener('scroll', () => {
  if (!focusOn || speech === 'playing' || focusTimer) return;
  focusTimer = setTimeout(() => { focusTimer = null; if (focusOn) focusOnMiddle(); }, 80);
}, { passive: true });
document.addEventListener('pointerover', (e) => {
  if (!focusOn || speech === 'playing') return;
  const el = focusBlocks.find((b) => b.contains(e.target));
  if (el) focusBlock(el);
}, { passive: true });

// ---------------------------------------------------------------
// Reading aloud, with the current word highlighted
// ---------------------------------------------------------------
let speech = 'idle'; // idle | playing | paused
let speechRun = 0;   // goes up when reading stops, so late events from the old run are ignored
function setSpeech(state) { speech = state; updateToolbar(); }

// The text of an element (or the selected part of it), and a way back from a position in it to the page.
function mapText(container, selection) {
  const parts = [];
  let text = '';
  const walk = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (node.parentElement.closest('script, style, noscript') || (selection && !selection.intersectsNode(node))) continue;
    const from = selection && node === selection.startContainer ? selection.startOffset : 0;
    const to = selection && node === selection.endContainer ? selection.endOffset : node.length;
    if (to <= from) continue;
    parts.push({ node, from, start: text.length, end: text.length + to - from });
    text += node.data.slice(from, to);
  }
  const place = (i, isEnd) => {
    const p = parts.find((x) => (isEnd ? i <= x.end : i < x.end)) || parts.at(-1);
    return [p.node, Math.min(p.from + i - p.start, p.node.length)];
  };
  return {
    text,
    range(start, end) {
      const r = document.createRange();
      r.setStart(...place(start, false));
      r.setEnd(...place(end, true));
      return r;
    },
  };
}
function highlight(name, range) {
  if (typeof Highlight === 'undefined') return; // older browsers read aloud without highlighting
  if (range) CSS.highlights.set(name, new Highlight(range)); else CSS.highlights.delete(name);
}

function stopSpeech() {
  speechRun++;
  window.speechSynthesis?.cancel();
  highlight('adaptai-line');
  highlight('adaptai-word');
  setSpeech('idle');
}

// Voices on this computer report each word as they speak it. Online voices often do not.
function pickVoice(lang) {
  const base = lang.slice(0, 2).toLowerCase();
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.slice(0, 2).toLowerCase() === base);
  return voices.find((v) => v.localService) || voices[0] || null;
}

async function toggleSpeech() {
  const synth = window.speechSynthesis;
  if (!synth) { setStatus(t('This browser cannot read aloud'), 4000); return; }
  if (speech === 'playing') { synth.pause(); setSpeech('paused'); return; }
  if (speech === 'paused') { synth.resume(); setSpeech('playing'); return; }

  const selection = window.getSelection();
  const range = selection.rangeCount && selection.toString().trim() ? selection.getRangeAt(0) : null;
  const around = range && (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement);
  // Start from the paragraph on screen, not from the top of a page that is already half read.
  let blocks = range ? [around] : getReadable();
  if (!range) {
    const first = blocks.findIndex((el) => el.getBoundingClientRect().bottom > 0);
    blocks = blocks.slice(Math.max(first, 0));
  }
  const items = blocks.map((el) => ({ el, map: mapText(el, range) })).filter(({ map }) => map.text.trim());
  if (!items.length) { setStatus(t('No text found to read'), 4000); return; }

  await loadSettings();
  synth.cancel();
  const thisRun = ++speechRun;
  setSpeech('playing');
  const speakNext = (i) => {
    if (thisRun !== speechRun) return;
    if (i === items.length) { stopSpeech(); return; }
    const { el, map } = items[i];
    const u = new SpeechSynthesisUtterance(map.text);
    u.rate = profile.audio.speechRate;
    u.lang = el.closest('[lang]')?.lang || document.documentElement.lang || navigator.language;
    u.voice = pickVoice(u.lang);
    u.onstart = () => {
      if (thisRun !== speechRun) return;
      highlight('adaptai-line', map.range(0, map.text.length));
      if (focusOn) focusBlock(el);
      const { top, bottom } = el.getBoundingClientRect();
      if (top < 0 || bottom > window.innerHeight - 100) {
        el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    };
    u.onboundary = (e) => {
      if (thisRun !== speechRun || e.name !== 'word') return;
      const length = e.charLength || map.text.slice(e.charIndex).match(/^\S*/)[0].length;
      if (length) highlight('adaptai-word', map.range(e.charIndex, e.charIndex + length));
    };
    u.onend = () => { highlight('adaptai-word'); speakNext(i + 1); };
    u.onerror = () => { if (thisRun === speechRun) { stopSpeech(); setStatus(t('This browser has no voice for this language'), 5000); } };
    synth.speak(u);
  };
  speakNext(0);
}
window.addEventListener('pagehide', () => window.speechSynthesis?.cancel());

// ---------------------------------------------------------------
// Explaining a selected word
// ---------------------------------------------------------------
let explainTimer;
function selectedWord() {
  if (!profile.tools.explain || !ui) return null;
  const selection = window.getSelection();
  const word = selection.toString().trim();
  if (!word || word.length > 40 || word.split(/\s+/).length > 3 || !/\p{L}/u.test(word)) return null;
  const at = selection.anchorNode?.nodeType === 1 ? selection.anchorNode : selection.anchorNode?.parentElement;
  if (!at || at.closest('input, textarea, [contenteditable="true"]') || at.closest(`#${HOST_ID}`)) return null;
  const block = at.closest(`${BLOCKS}, td, th, div`) || at;
  return { word, sentence: textOf(block).slice(0, 600), rect: selection.getRangeAt(0).getBoundingClientRect() };
}
document.addEventListener('selectionchange', () => {
  clearTimeout(explainTimer);
  explainTimer = setTimeout(() => {
    if (!ui || !ui.explainCard.hidden) return;
    const found = selectedWord();
    ui.explain.hidden = !found;
    if (found) placeNear(ui.explain, found.rect);
  }, 300);
});
function placeNear(el, rect) {
  el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 340))}px`;
  const below = rect.bottom + 8;
  if (below > window.innerHeight - 220) { el.style.top = 'auto'; el.style.bottom = `${window.innerHeight - rect.top + 8}px`; }
  else { el.style.bottom = 'auto'; el.style.top = `${below}px`; }
}
async function explainWord() {
  const found = selectedWord();
  if (!found) return;
  ui.explain.hidden = true;
  ui.explainWord.textContent = found.word;
  ui.explainText.textContent = t('Looking it up');
  ui.explainCard.hidden = false;
  placeNear(ui.explainCard, found.rect);
  ui.explainClose.focus();
  const reply = await sendToAi({ action: 'explain', word: found.word, sentence: found.sentence, language: profile.cognitive.language });
  if (ui) ui.explainText.textContent = reply.ok ? reply.text : t(reply.error);
}

// ---------------------------------------------------------------
// Toolbar and assistant, in a shadow root so page styles cannot reach them
// ---------------------------------------------------------------
const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  listen: icon('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>'),
  contrast: icon('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>'),
  focus: icon('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><path d="M8 12h8"/>'),
  shrink: icon('<path d="M9 6l6 6-6 6"/>'),
  stop: icon('<rect x="6" y="6" width="12" height="12" rx="1"/>'),
  ask: icon('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.5A8 8 0 1 1 21 12z"/>'),
  close: icon('<path d="M6 6l12 12M18 6 6 18"/>'),
  send: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
};

const WIDGET_CSS = `
:host { --surface: #fff; --raised: #f1f3f7; --ink: #172033; --ink-2: #4a556b; --line: rgba(23,32,51,.14); --edge: #7d879b; --accent: #2446a8; --on-accent: #fff; --mark: #ffe16b; }
@media (prefers-color-scheme: dark) { :host { --surface: #1c1f26; --raised: #272b34; --ink: #eef0f4; --ink-2: #b4bac6; --line: rgba(238,240,244,.14); --edge: #7b8495; --accent: #a9bdf7; --on-accent: #14161b; } }
* { box-sizing: border-box; margin: 0; font: inherit; letter-spacing: normal; }
[hidden] { display: none !important; }
.wrap { zoom: var(--size, 1); position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; max-width: calc(100vw / var(--size, 1) - 32px); font: 400 15px/1.5 'AdaptAI Atkinson', system-ui, sans-serif; color: var(--ink); text-align: left; }
.bar, .panel, .status, .card, .themes { background: var(--surface); border: 1px solid var(--line); box-shadow: 0 4px 16px rgba(10,14,24,.16); }
.bar { flex-wrap: wrap; justify-content: flex-end; display: flex; gap: 4px; padding: 4px; border-radius: 12px; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); cursor: pointer; transition: background-color .12s ease-out; }
button:hover { background: var(--raised); }
button:focus-visible, textarea:focus-visible { outline: 3px solid var(--accent); outline-offset: 1px; }
button[aria-pressed="true"] { background: var(--mark); color: #172033; }
button:disabled { opacity: .5; cursor: default; }
svg { width: 18px; height: 18px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.main { font-weight: 700; }
.status { padding: 8px 12px; border-radius: 8px; font-size: 14px; max-width: 320px; }
.tip { display: grid; gap: 12px; justify-items: start; padding: 16px; border-radius: 12px; width: 320px; max-width: 100%; background: var(--mark); color: #172033; box-shadow: 0 4px 16px rgba(10,14,24,.24); }
.tip button { background: #172033; color: #fff; }
.tip button:hover { background: #172033; }
.tip button:focus-visible { outline-color: #172033; outline-offset: 2px; }
.panel { display: flex; flex-direction: column; width: 360px; max-width: 100%; height: min(520px, calc(100vh / var(--size, 1) - 96px)); border-radius: 12px; overflow: hidden; }
.head { display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 8px 16px; border-bottom: 1px solid var(--line); font-weight: 700; }
.icon { width: 40px; padding: 0; }
.log { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 16px; }
.intro { color: var(--ink-2); }
.asks { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; margin-top: 12px; }
.asks button { border: 1px solid var(--edge); }
.q { align-self: flex-end; max-width: 88%; padding: 8px 12px; border-radius: 8px; background: var(--raised); }
.a { white-space: pre-wrap; overflow-wrap: anywhere; }
.a.wait, .a.err { color: var(--ink-2); }
.foot { padding: 12px; border-top: 1px solid var(--line); }
.quote { margin-bottom: 8px; font-size: 14px; line-height: 1.6; color: var(--ink-2); }
.quote mark { background: var(--mark); color: #172033; padding: 0 2px; }
.row { display: flex; gap: 8px; align-items: flex-end; }
textarea { flex: 1; min-height: 40px; max-height: 120px; padding: 8px 12px; resize: none; border: 1px solid var(--edge); border-radius: 8px; background: transparent; color: var(--ink); field-sizing: content; }
textarea::placeholder { color: var(--ink-2); opacity: 1; }
.go { background: var(--accent); color: var(--on-accent); }
.go:hover { background: var(--accent); opacity: .9; }
.themes { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 8px; border-radius: 12px; }
.themes button { justify-content: flex-start; }
.swatch { display: grid; place-items: center; width: 28px; height: 28px; border: 1px solid var(--edge); border-radius: 6px; font-weight: 700; font-size: 14px; }
.pop { position: fixed; z-index: 2147483647; font: 400 15px/1.5 'AdaptAI Atkinson', system-ui, sans-serif; color: var(--ink); }
#explain-btn { background: var(--accent); color: var(--on-accent); font-weight: 700; box-shadow: 0 2px 8px rgba(10,14,24,.3); }
.card { width: 320px; max-width: calc(100vw - 16px); padding: 8px 8px 16px 16px; border-radius: 12px; text-align: left; }
.consent { display: grid; gap: 8px; width: 360px; padding: 16px; }
.consent:focus { outline: none; }
.consent a { color: var(--accent); }
.consent div { justify-content: flex-start; margin-top: 4px; }
.consent .yes { background: var(--accent); color: var(--on-accent); font-weight: 700; }
.consent .no { border: 1px solid var(--edge); }
.bar.small > :not(#adapt-btn, #size-btn) { display: none; }
.card div { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.card b { font-weight: 700; overflow-wrap: anywhere; }
.card p { white-space: pre-wrap; padding-right: 8px; }
@media (max-width: 760px) { .bar .label { display: none; } }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;

let ui = null; // element lookup inside the shadow root, or null when the extension is off
let selectedText = '';
let asking = false;
let statusTimer;

function mountToolbar() {
  if (ui || !document.body) return;
  document.getElementById(HOST_ID)?.remove(); // left behind by an older copy of the extension
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all: initial !important;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>${WIDGET_CSS}</style>
    <div class="wrap">
      <section class="panel" id="panel" role="dialog" aria-label="Reading assistant" hidden>
        <div class="head">Ask about this page<button class="icon" id="close-btn" aria-label="Close">${ICONS.close}</button></div>
        <div class="log" id="log" aria-live="polite">
          <div id="intro"><p class="intro">The page text and your question go to an AI service to get an answer.</p>
            <div class="asks">
              <button data-ask="Summarise this page in a few short sentences.">Summarise the page</button>
              <button data-ask="Explain the hard words and ideas on this page simply.">Explain the hard words</button>
              <button data-ask="What are the key points or actions on this page?">List the key points</button>
            </div></div>
        </div>
        <div class="foot">
          <p class="quote" id="quote" hidden>About <mark></mark></p>
          <div class="row">
            <textarea id="adaptai-assistant-input" rows="1" aria-label="Your question" placeholder="Your question"></textarea>
            <button class="icon go" id="adaptai-assistant-send" aria-label="Send">${ICONS.send}</button>
          </div>
        </div>
      </section>
      <section class="tip" id="tip" aria-label="How to use AdaptAI" hidden><p id="tip-text"></p><button id="tip-close">Got it</button></section>
      <section class="card consent" id="consent" role="alertdialog" aria-labelledby="consent-title" tabindex="-1" hidden>
        <b id="consent-title">Send text from pages to an AI service?</b>
        <p>To rewrite, explain or answer, the text you ask about goes to the AdaptAI server, then to Google Gemini or Groq. They may process it in other countries.</p>
        <p>It happens only when you press Plain language, Explain or Ask, or Adapt with plain language on. Do not use it on private pages. You can turn it off in settings.</p>
        <a href="https://arrinpaul.github.io/AdaptAI/privacy.html" target="_blank" rel="noopener">Privacy policy</a>
        <div><button class="yes" id="consent-yes">Agree</button><button class="no" id="consent-no">Not now</button></div>
      </section>
      <div class="status" id="status" role="status" hidden></div>
      <div class="themes" id="themes" role="group" aria-label="Colours for this page" hidden>${THEMES.map((name) => `<button data-theme="${name}"><span class="swatch" aria-hidden="true">Aa</span>${THEME_NAMES[name]}</button>`).join('')}</div>
      <div class="bar" role="toolbar" aria-label="AdaptAI">
        <button class="main" id="adapt-btn" aria-pressed="false">Adapt</button>
        <button id="plain-btn" hidden>Plain language</button>
        <button id="listen-btn" aria-label="Listen">${ICONS.listen}<span class="label">Listen</span></button>
        <button class="icon" id="stop-btn" aria-label="Stop" hidden>${ICONS.stop}</button>
        <button id="focus-btn" aria-label="Focus" aria-pressed="false">${ICONS.focus}<span class="label">Focus</span></button>
        <button id="theme-btn" aria-label="Colours" aria-expanded="false">${ICONS.contrast}<span class="label">Colours</span></button>
        <button id="assistant-btn" aria-label="Ask" aria-expanded="false">${ICONS.ask}<span class="label">Ask</span></button>
        <button class="icon" id="size-btn" aria-label="Make the toolbar smaller">${ICONS.shrink}</button>
      </div>
    </div>
    <button class="pop" id="explain-btn" hidden>Explain</button>
    <section class="pop card" id="explain-card" aria-label="Meaning" hidden><div><b id="explain-word"></b><button class="icon" id="explain-close" aria-label="Close">${ICONS.close}</button></div><p id="explain-text" aria-live="polite" dir="auto"></p></section>`;
  const SWATCHES = { page: 'transparent;color:inherit', dark: '#09090b;color:#f4f4f5', light: '#fff;color:#09090b', cream: '#fbf3e0;color:#2b2620', blue: '#e3eefb;color:#16243a', green: '#e2f1e4;color:#17291b', yellow: '#000;color:#ffe600' };
  shadow.querySelectorAll('[data-theme]').forEach((b) => { b.firstElementChild.style.cssText = `background:${SWATCHES[b.dataset.theme]}`; });
  document.body.append(host);
  const $ = (id) => shadow.getElementById(id);
  ui = {
    host, panel: $('panel'), log: $('log'), intro: $('intro'), quote: $('quote'), status: $('status'),
    adapt: $('adapt-btn'), plain: $('plain-btn'), tip: $('tip'), tipText: $('tip-text'),
    consent: $('consent'), consentYes: $('consent-yes'), bar: shadow.querySelector('.bar'), size: $('size-btn'),
    stop: $('stop-btn'), focus: $('focus-btn'), theme: $('theme-btn'), themes: $('themes'), shadow,
    explain: $('explain-btn'), explainCard: $('explain-card'), explainWord: $('explain-word'), explainText: $('explain-text'), explainClose: $('explain-close'), listen: $('listen-btn'), assistant: $('assistant-btn'),
    input: $('adaptai-assistant-input'), send: $('adaptai-assistant-send'),
  };
  ui.adapt.addEventListener('click', toggleAdapt);
  ui.plain.addEventListener('click', rewritePage);
  $('tip-close').addEventListener('click', () => { chrome.storage.local.remove('showTip'); ui.tip.hidden = true; ui.adapt.focus(); });
  ui.listen.addEventListener('click', toggleSpeech);
  showTip();
  ui.consentYes.addEventListener('click', () => ui.answerConsent?.(true));
  $('consent-no').addEventListener('click', () => ui.answerConsent?.(false));
  const showSize = (small) => {
    ui.bar.classList.toggle('small', small);
    ui.size.setAttribute('aria-label', small ? t('Show all tools') : t('Make the toolbar smaller'));
    ui.size.firstElementChild.style.transform = small ? 'rotate(180deg)' : '';
  };
  ui.size.addEventListener('click', () => {
    const small = !ui.bar.classList.contains('small');
    showSize(small);
    chrome.storage.local.set({ toolbarSmall: small });
  });
  chrome.storage.local.get('toolbarSmall').then(({ toolbarSmall }) => { if (toolbarSmall && ui) showSize(true); });
  ui.stop.addEventListener('click', () => { stopSpeech(); ui.listen.focus(); });
  ui.focus.addEventListener('click', () => {
    setFocus(!focusOn);
    setStatus(focusOn ? t('Scroll, or point at a paragraph, to move the focus') : '', 5000);
  });
  const toggleThemes = () => {
    ui.themes.hidden = !ui.themes.hidden;
    ui.theme.setAttribute('aria-expanded', String(!ui.themes.hidden));
  };
  ui.theme.addEventListener('click', toggleThemes);
  ui.themes.addEventListener('click', (e) => { const b = e.target.closest('[data-theme]'); if (b) setTheme(b.dataset.theme); });
  ui.explain.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the word selected
  ui.explain.addEventListener('click', explainWord);
  ui.explainClose.addEventListener('click', () => { ui.explainCard.hidden = true; });
  ui.assistant.addEventListener('click', toggleAssistant);
  $('close-btn').addEventListener('click', toggleAssistant);
  ui.send.addEventListener('click', () => ask(ui.input.value));
  ui.intro.addEventListener('click', (e) => { const b = e.target.closest('[data-ask]'); if (b) ask(t(b.dataset.ask)); });
  // Keep typing here from triggering the page's own keyboard shortcuts.
  for (const type of ['keydown', 'keypress', 'keyup']) shadow.addEventListener(type, (e) => e.stopPropagation());
  shadow.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!ui.consent.hidden) ui.answerConsent?.(false);
      else if (!ui.explainCard.hidden) ui.explainCard.hidden = true;
      else if (!ui.themes.hidden) { toggleThemes(); ui.theme.focus(); }
      else if (!ui.panel.hidden) toggleAssistant();
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === ui.input) { e.preventDefault(); ask(ui.input.value); }
  });
  self.AdaptStrings.translateTree(shadow, t);
  updateToolbar();
}

async function showTip() {
  const { showTip: show } = await chrome.storage.local.get('showTip');
  if (!show || !ui) return;
  ui.tipText.textContent = adapted
    ? t('This page now uses your settings. Restore shows the original, and Ask answers questions about the page.')
    : t('Press Adapt to use your settings on this page. Press it again to go back.');
  ui.tip.hidden = false;
}

function unmountToolbar() {
  restorePage();
  watcher.disconnect();
  ui?.host.remove();
  ui = null;
}

function updateToolbar() {
  if (!ui) return;
  ui.host.style.setProperty('--size', Math.min(profile.visual.fontScale, 1.4)); // the toolbar must be readable too
  ui.adapt.textContent = adapted ? t('Restore') : t('Adapt');
  ui.adapt.setAttribute('aria-pressed', String(adapted));
  ui.plain.hidden = !(adapted && profile.cognitive.simplifyText && !originals.length);
  ui.stop.hidden = speech === 'idle';
  ui.focus.setAttribute('aria-pressed', String(focusOn));
  const theme = currentTheme();
  ui.themes.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === theme)));
  const label = t({ idle: 'Listen', playing: 'Pause', paused: 'Resume' }[speech]);
  ui.listen.querySelector('.label').textContent = label;
  ui.listen.setAttribute('aria-label', label);
}

function setStatus(text, hideAfter) {
  if (!ui) return;
  clearTimeout(statusTimer);
  ui.status.textContent = text;
  ui.status.hidden = !text;
  if (hideAfter) statusTimer = setTimeout(() => setStatus(''), hideAfter);
}

function toggleAssistant() {
  if (!ui) return;
  // Read the selection first: focusing the input clears it.
  const selection = window.getSelection().toString().trim();
  const opening = ui.panel.hidden;
  ui.panel.hidden = !opening;
  ui.assistant.setAttribute('aria-expanded', String(opening));
  if (!opening) { ui.assistant.focus(); return; }
  selectedText = selection;
  ui.quote.hidden = !selection;
  ui.quote.querySelector('mark').textContent = selection.length > 60 ? `${selection.slice(0, 60)}…` : selection;
  ui.input.focus();
}

async function ask(question) {
  if (!question.trim() || asking) return;
  asking = true;
  const add = (cls, text) => {
    const el = document.createElement('p');
    el.className = cls;
    el.dir = 'auto';
    el.textContent = text;
    ui.log.append(el);
    ui.log.scrollTop = ui.log.scrollHeight;
    return el;
  };
  ui.intro.hidden = true;
  ui.input.value = '';
  ui.input.focus(); // the button that was pressed may be gone now
  add('q', question);
  const answer = add('a wait', t('Reading the page'));
  const reply = await sendToAi({ action: 'ask', question, selectedText, language: profile.cognitive.language, pageText: getReadable().map(textOf).join('\n').slice(0, 9000) });
  answer.className = reply.ok ? 'a' : 'a err';
  answer.textContent = reply.ok ? reply.text : t(reply.error);
  asking = false;
  if (ui) ui.log.scrollTop = ui.log.scrollHeight;
}

// ---------------------------------------------------------------
// Start, and messages from the popup and shortcuts
// ---------------------------------------------------------------
const isPdf = document.contentType === 'application/pdf';
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (isPdf && request.action !== 'get_state') { send({ action: 'open_pdf', url: location.href }); sendResponse({ ok: true }); return; }
  if (request.action === 'toggle_adapt') { mountToolbar(); toggleAdapt(); sendResponse({ ok: true }); }
  if (request.action === 'toggle_assistant') { mountToolbar(); toggleAssistant(); sendResponse({ ok: true }); }
  if (request.action === 'get_state') sendResponse({ adapted, pdf: isPdf });
});

// Settings changed in the popup or the settings page: show them here at once.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.showTip && !changes.showTip.newValue && ui) ui.tip.hidden = true; // closed in another tab
  if (area !== 'local' || !SETTINGS.some((k) => changes[k])) return;
  if (changes.extensionEnabled && !isPdf) { if (changes.extensionEnabled.newValue === false) unmountToolbar(); else start(); return; }
  if (changes.autoAdapt || changes.skipSites) dismissed = false;
  if (changes.language && ui) { await loadSettings(); ui.host.remove(); ui = null; mountToolbar(); }
  const { enabled, auto } = await loadSettings();
  if (!enabled) return;
  if (automatic && !auto) restorePage();
  else if (adapted) {
    if (!profile.cognitive.simplifyText) restoreText(); // turning it on does not send text: the reader presses the button
    applySettings();
  } else if (auto && !dismissed) adaptAutomatically();
});

// Runs before the page is drawn, so settings show from the start instead of after a flash.
async function start() {
  const { enabled, auto } = await loadSettings();
  if (!enabled) return;
  dismissed = false;
  watcher.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-adaptai', 'class'] });
  if (auto) adaptAutomatically();
  else showFlags(); // clears anything an older copy of the extension left behind
  const ready = () => { mountToolbar(); showFlags(); };
  if (isLoading()) document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
  if (document.readyState !== 'complete') window.addEventListener('load', showFlags, { once: true }); // late stylesheets
}
if (document.documentElement?.localName === 'html' && !isPdf) start();
}
