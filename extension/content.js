// Runs in every page: applies the reader's settings, and shows the toolbar and the assistant.
// Wrapped in a block, and skipped if a working copy is here, because it can be added to a page twice.
if (!self.adaptaiIsRunning?.()) {
self.adaptaiIsRunning = () => Boolean(chrome.runtime?.id);

const { normalizeProfile, shouldAutoAdapt, fitParagraphs, MAX_PARAGRAPHS } = self.AdaptCore;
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
  originals.push({ el, nodes: [...el.childNodes] });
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
let changed = new Set(); // elements whose class changed, waiting to be checked
const themed = () => flags.includes('dark') || flags.includes('light');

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
  if (p.visual.highContrast) flags.push('dark');
  if (p.visual.fontScale > 1) { flags.push('scale'); sizes['--adaptai-scale'] = p.visual.fontScale; }
  if (p.visual.lineHeight) { flags.push('lines'); sizes['--adaptai-lines'] = p.visual.lineHeight; }
  if (p.cognitive.dyslexicFont) flags.push('font');
  if (p.motor.targetExpansion) flags.push('targets');
  if (automatic && flags.length === 1) { flags = []; adapted = false; automatic = false; } // nothing to change
  showFlags();
  updateToolbar();
}

function restoreText() {
  run++; // a rewrite still on its way is no longer wanted
  for (const { el, nodes } of originals) el.replaceChildren(...nodes);
  originals = [];
}

function restorePage() {
  restoreText();
  adapted = false;
  automatic = false;
  flags = [];
  sizes = {};
  showFlags();
  window.speechSynthesis?.cancel();
  setStatus('');
  updateToolbar();
}

const SETTINGS = ['extensionEnabled', 'autoAdapt', 'skipSites', 'userProfile'];
async function loadSettings() {
  if (!chrome.runtime?.id) { setStatus('AdaptAI was updated. Reload this page to use it'); return { enabled: false, auto: false }; }
  const stored = await chrome.storage.local.get(SETTINGS);
  profile = normalizeProfile(stored.userProfile);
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
    if (wasAutomatic) setStatus('To always leave this site as it is, open the AdaptAI menu', 6000);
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
  if (!paragraphs.length) { setStatus('No long paragraphs found to rewrite', 4000); return; }
  const thisRun = ++run;
  const key = JSON.stringify(paragraphs);
  if (lastRewrite?.key !== key) {
    setStatus('Rewriting in plain language');
    const reply = await send({ action: 'rewrite', paragraphs });
    if (thisRun !== run) return;
    if (!reply.ok) { setStatus(`Text not rewritten. ${reply.error}`, 8000); return; }
    lastRewrite = { key, paragraphs: reply.paragraphs };
  }
  lastRewrite.paragraphs.forEach((text, i) => { if (text) replaceText(targets[i], text); });
  setStatus('Rewritten by AI. Restore shows the original', 6000);
  updateToolbar();
}

// Page colours, dark colours, light colours, and back.
function cycleTheme() {
  const now = flags.find((f) => f === 'dark' || f === 'light');
  const next = { undefined: 'dark', dark: 'light', light: null }[now];
  flags = flags.filter((f) => f !== now);
  if (next) flags.push(next);
  showFlags();
  setStatus({ dark: 'Dark colours', light: 'Light colours' }[next] || 'Page colours', 2000);
}

// Never rejects: { ok: true, ... } or { ok: false, error }.
async function send(message) {
  try { return await chrome.runtime.sendMessage(message) || { ok: false, error: 'No reply' }; }
  catch { return { ok: false, error: 'AdaptAI was updated. Reload this page' }; }
}

// ---------------------------------------------------------------
// Reading aloud: the selection, or the text on the page as it is now
// ---------------------------------------------------------------
let speech = 'idle'; // idle | playing | paused
function setSpeech(state) { speech = state; updateToolbar(); }

async function toggleSpeech() {
  const synth = window.speechSynthesis;
  if (!synth) { setStatus('This browser cannot read aloud', 4000); return; }
  if (speech === 'playing') { synth.pause(); setSpeech('paused'); return; }
  if (speech === 'paused') { synth.resume(); setSpeech('playing'); return; }

  const selected = window.getSelection().toString().trim();
  const parts = selected ? [selected] : getTargets().map(textOf);
  if (!parts.length) { setStatus('No text found to read', 4000); return; }
  await loadSettings();
  const rate = profile.audio.speechRate;
  synth.cancel();
  setSpeech('playing');
  // One utterance per paragraph: Chrome cuts off a single long one.
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part);
    u.rate = rate;
    if (i === parts.length - 1) u.onend = () => setSpeech('idle');
    u.onerror = () => setSpeech('idle');
    synth.speak(u);
  });
}

// ---------------------------------------------------------------
// Toolbar and assistant, in a shadow root so page styles cannot reach them
// ---------------------------------------------------------------
const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  listen: icon('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>'),
  contrast: icon('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>'),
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
.bar, .panel, .status { background: var(--surface); border: 1px solid var(--line); box-shadow: 0 4px 16px rgba(10,14,24,.16); }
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
@media (max-width: 420px) { .bar .label { display: none; } }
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
      <div class="status" id="status" role="status" hidden></div>
      <div class="bar" role="toolbar" aria-label="AdaptAI">
        <button class="main" id="adapt-btn" aria-pressed="false">Adapt</button>
        <button id="plain-btn" hidden>Plain language</button>
        <button id="listen-btn" aria-label="Listen">${ICONS.listen}<span class="label">Listen</span></button>
        <button id="theme-btn" aria-label="Colours">${ICONS.contrast}<span class="label">Colours</span></button>
        <button id="assistant-btn" aria-label="Ask" aria-expanded="false">${ICONS.ask}<span class="label">Ask</span></button>
      </div>
    </div>`;
  document.body.append(host);
  const $ = (id) => shadow.getElementById(id);
  ui = {
    host, panel: $('panel'), log: $('log'), intro: $('intro'), quote: $('quote'), status: $('status'),
    adapt: $('adapt-btn'), plain: $('plain-btn'), tip: $('tip'), tipText: $('tip-text'), listen: $('listen-btn'), assistant: $('assistant-btn'),
    input: $('adaptai-assistant-input'), send: $('adaptai-assistant-send'),
  };
  ui.adapt.addEventListener('click', toggleAdapt);
  ui.plain.addEventListener('click', rewritePage);
  $('tip-close').addEventListener('click', () => { chrome.storage.local.remove('showTip'); ui.tip.hidden = true; ui.adapt.focus(); });
  ui.listen.addEventListener('click', toggleSpeech);
  showTip();
  $('theme-btn').addEventListener('click', cycleTheme);
  ui.assistant.addEventListener('click', toggleAssistant);
  $('close-btn').addEventListener('click', toggleAssistant);
  ui.send.addEventListener('click', () => ask(ui.input.value));
  ui.intro.addEventListener('click', (e) => { const b = e.target.closest('[data-ask]'); if (b) ask(b.dataset.ask); });
  // Keep typing here from triggering the page's own keyboard shortcuts.
  for (const type of ['keydown', 'keypress', 'keyup']) shadow.addEventListener(type, (e) => e.stopPropagation());
  shadow.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ui.panel.hidden) toggleAssistant();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === ui.input) { e.preventDefault(); ask(ui.input.value); }
  });
  updateToolbar();
}

async function showTip() {
  const { showTip: show } = await chrome.storage.local.get('showTip');
  if (!show || !ui) return;
  ui.tipText.textContent = adapted
    ? 'This page now uses your settings. Restore shows the original, and Ask answers questions about the page.'
    : 'Press Adapt to use your settings on this page. Press it again to go back.';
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
  ui.adapt.textContent = adapted ? 'Restore' : 'Adapt';
  ui.adapt.setAttribute('aria-pressed', String(adapted));
  ui.plain.hidden = !(adapted && profile.cognitive.simplifyText && !originals.length);
  const label = { idle: 'Listen', playing: 'Pause', paused: 'Resume' }[speech];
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
    el.textContent = text;
    ui.log.append(el);
    ui.log.scrollTop = ui.log.scrollHeight;
    return el;
  };
  ui.intro.hidden = true;
  ui.input.value = '';
  ui.input.focus(); // the button that was pressed may be gone now
  add('q', question);
  const answer = add('a wait', 'Reading the page');
  const reply = await send({ action: 'ask', question, selectedText, pageText: getTargets().map(textOf).join('\n') });
  answer.className = reply.ok ? 'a' : 'a err';
  answer.textContent = reply.ok ? reply.text : reply.error;
  asking = false;
  if (ui) ui.log.scrollTop = ui.log.scrollHeight;
}

// ---------------------------------------------------------------
// Start, and messages from the popup and shortcuts
// ---------------------------------------------------------------
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.action === 'toggle_adapt') { mountToolbar(); toggleAdapt(); sendResponse({ ok: true }); }
  if (request.action === 'toggle_assistant') { mountToolbar(); toggleAssistant(); sendResponse({ ok: true }); }
  if (request.action === 'get_state') sendResponse({ adapted });
});

// Settings changed in the popup or the settings page: show them here at once.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.showTip && !changes.showTip.newValue && ui) ui.tip.hidden = true; // closed in another tab
  if (area !== 'local' || !SETTINGS.some((k) => changes[k])) return;
  if (changes.extensionEnabled) { if (changes.extensionEnabled.newValue === false) unmountToolbar(); else start(); return; }
  if (changes.autoAdapt || changes.skipSites) dismissed = false;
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
if (document.documentElement?.localName === 'html') start();
}
