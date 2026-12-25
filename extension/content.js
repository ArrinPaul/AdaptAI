// Runs in every page: applies the reader's settings, and shows the toolbar and the assistant.
// Wrapped in a block, and skipped if a working copy is here, because it can be added to a page twice.
if (!self.adaptaiIsRunning?.()) {
self.adaptaiIsRunning = () => Boolean(chrome.runtime?.id);

const { normalizeProfile, profileFor, shouldAutoAdapt, fitParagraphs, MAX_ASK, MAX_PAGE_TEXT, THEMES, THEME_NAMES, AI_CONSENT_VERSION } = self.AdaptCore;
let t = self.AdaptStrings.translator();
const HOST_ID = 'adaptai-widget-host';
const marks = self.AdaptMarks;
const isTop = window === window.top; // frames follow the page around them, and have no toolbar
let active = false; // AdaptAI is on in this page

// ---------------------------------------------------------------
// Adapting the page
// ---------------------------------------------------------------
let originals = [];      // [{ el, nodes }] so links and their event listeners come back exactly
let adapted = false;
let automatic = false;   // adapted by itself, not by the reader pressing Adapt
let dismissed = false;   // the reader pressed Restore, so leave this page alone
let profile = normalizeProfile();
let run = 0;             // goes up on every adapt/restore, so a late AI reply is ignored
let starting = null;     // set while Adapt waits for the settings, so a second press can undo it
let rewriting = null;
let pageTheme = null;    // colours chosen in the toolbar, for this page only
const rewrites = new Map(); // what the AI wrote before, so adapting again does not call it again

const isVisible = (el) => (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : true);

// Many sites put their text in plain boxes. So are menus, rows of a mailbox and lines of code, so a box counts only when
// it reads like prose: sentences written straight into it, not split over columns, and nothing to click.
const NOT_PROSE = 'header, aside, a, button, label, [onclick], [tabindex]:not([tabindex="-1"]), dialog, ' + ['dialog', 'alertdialog', 'button', 'link', 'row', 'gridcell', 'grid', 'option', 'listbox', 'menu', 'menubar', 'menuitem', 'tab', 'tablist', 'toolbar', 'textbox', 'treeitem'].map((r) => `[role="${r}"]`).join(', ');
function isProseBox(el) {
  const text = el.textContent.trim();
  if (text.length < 80 || !/[.!?।؟]["'”’)]*(\s|$)/.test(text) || el.closest(NOT_PROSE)) return false;
  const own = [...el.childNodes].reduce((n, node) => n + (node.nodeType === 3 ? node.data.trim().length : 0), 0);
  const { display, whiteSpace, cursor } = getComputedStyle(el);
  return own >= text.length * 0.6 && display === 'block' && !/^(pre|break-spaces)/.test(whiteSpace) && cursor !== 'pointer';
}
// Paragraphs and prose list items worth rewriting, and not rewritten yet. Media, code and controls are never touched.
function getTargets() {
  const found = [];
  for (const el of document.querySelectorAll('p, main li, article li, div')) {
    if (el.closest('nav, footer, pre') || el.isContentEditable || originals.some((o) => o.el === el)) continue;
    if (el.querySelector('p, ul, ol, div, table, img, svg, video, iframe, input, button, select, textarea, code, math')) continue;
    if (el.textContent.trim().length > 40 && isVisible(el) && (el.localName !== 'div' || isProseBox(el))) found.push(el);
  }
  return found;
}
// One paragraph can be longer than a whole request. It goes in pieces that end where a sentence ends.
const isTooLong = (el) => !fitParagraphs([textOf(el)]).length;
function splitText(text, most = 2500) {
  const pieces = [''];
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)) {
    for (const part of segment.match(new RegExp(`[^]{1,${most}}`, 'g'))) {
      if (pieces.at(-1).length + part.length > most) pieces.push('');
      pieces[pieces.length - 1] += part;
    }
  }
  return pieces.map((piece) => piece.trim()).filter(Boolean);
}
const textOf = (el) => el.textContent.trim().replace(/\s+/g, ' ');

// Where `label` stands in `text` as whole words, not as part of a longer one.
function findWords(text, label) {
  const [where, what] = [text.toLowerCase(), label.toLowerCase()];
  const letter = /[\p{L}\p{M}\p{N}]/u;
  for (let at = where.indexOf(what); at !== -1; at = where.indexOf(what, at + 1)) {
    if (!letter.test(where[at - 1] || '') && !letter.test(where[at + what.length] || '')) return at;
  }
  return -1;
}
// Puts new text in a paragraph and re-links any original link whose words are still there. The other links,
// all of them when the text is now in another language, follow after the text, so none is lost.
function replaceText(el, text) {
  const before = { el, nodes: [...el.childNodes], dir: el.getAttribute('dir'), lang: el.getAttribute('lang') };
  el.dir = 'auto'; // the new text may be in another language
  if (profile.cognitive.language !== 'same') el.lang = profile.cognitive.language;
  const parts = [], others = [];
  let rest = text;
  for (const link of el.querySelectorAll('a[href]')) {
    const label = textOf(link);
    const at = label.length > 1 ? findWords(rest, label) : -1;
    const copy = link.cloneNode(false);
    if (at === -1) { if (label) { copy.textContent = label; others.push(others.length ? ' · ' : ' (', copy); } continue; }
    copy.textContent = rest.slice(at, at + label.length);
    parts.push(rest.slice(0, at), copy);
    rest = rest.slice(at + label.length);
  }
  el.replaceChildren(...parts, rest, ...others, others.length ? ')' : '');
  originals.push({ ...before, placed: el.textContent, language: profile.cognitive.language });
}

let flags = [];      // what is on now, e.g. ['on', 'dark', 'scale']
let sizes = {};      // CSS variables that go with the flags
let repairs = [];    // when the page last removed something of ours
let measured = false; // the page carries our marks
let focusRefresh = null;
let changed = new Set(); // elements that changed, waiting to be checked
const themed = () => flags.includes('themed');
const resized = () => flags.some((f) => ['scale', 'lines', 'font'].includes(f));

const isLoading = () => document.readyState === 'loading';
// While the page loads its colours are not known yet, so a theme covers everything instead of flashing.
const wanted = () => [...flags, ...(themed() && isLoading() ? ['loading'] : [])].join(' ');
const WATCH = { childList: true, subtree: true, attributes: true, attributeFilter: ['data-adaptai', 'class', 'style', 'hidden', 'open', 'aria-expanded', 'aria-selected', 'aria-checked', 'aria-pressed', 'data-state', 'data-theme'] };

// Our own changes to the page must not look like the page's.
function quietly(change) {
  const theirs = watcher.takeRecords();
  change();
  watcher.takeRecords();
  if (theirs.length) onChanges(theirs);
}
const pageColour = () => ({ dark: 'rgb(9, 9, 11)', yellow: 'rgb(0, 0, 0)', light: 'rgb(255, 255, 255)', cream: 'rgb(251, 243, 224)', blue: 'rgb(227, 238, 251)', green: 'rgb(226, 241, 228)' }[currentTheme()]);

function setVariables(root) {
  for (const name of ['--adaptai-scale', '--adaptai-lines']) {
    if (sizes[name]) root.style.setProperty(name, sizes[name]); else root.style.removeProperty(name);
  }
  if (!root.getAttribute('style')) root.removeAttribute('style');
}
// Puts the settings on the page. Sizes and colours are measured with our own styles off for a moment.
function showFlags() {
  const root = document.documentElement; // looked up each time: some sites replace it
  if (!root) return;
  quietly(() => {
    if (document.body && !isLoading() && (flags.length || measured)) {
      measured = flags.length > 0;
      root.dataset.adaptaiMeasure = '';
      delete root.dataset.adaptai;
      marks.clear(document.body);
      const text = resized() && marks.markText(document.body);
      const paint = themed() && marks.markBackgrounds(document.body, pageColour());
      if (text) text.write();
      if (paint) paint();
      setVariables(root);
      if (flags.length) root.dataset.adaptai = wanted();
      if (flags.includes('targets')) marks.markTightRows(document.body);
      if (text) text.fit();
      getComputedStyle(root).color; // lets the new look take effect before fading is allowed again
      delete root.dataset.adaptaiMeasure;
    } else {
      setVariables(root);
      if (flags.length) root.dataset.adaptai = wanted(); else delete root.dataset.adaptai;
    }
  });
}
// The paragraph at the top of the window stays there, although everything above it changes size.
function keepPlace(change) {
  const seen = scrollY > 0 && [...document.querySelectorAll('h1, h2, h3, p, li, img, pre')].find((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.height; });
  const top = seen && seen.getBoundingClientRect().top;
  change();
  if (seen?.isConnected) scrollBy({ top: seen.getBoundingClientRect().top - top, behavior: 'instant' });
}

// Pages keep adding content and opening menus, and some rebuild themselves, which wipes out what we added.
const watcher = new MutationObserver((changes) => {
  if (!chrome.runtime?.id) { watcher.disconnect(); return; } // the extension was updated: the new copy takes over
  onChanges(changes);
});
function onChanges(changes) {
  const root = document.documentElement;
  if (!root || !active) return;
  if (ui && (!ui.host.isConnected || changes.some((c) => c.attributeName === 'open')) && mayRepair()) placeToolbar();
  const lost = (root.dataset.adaptai || '') !== wanted() || Object.entries(sizes).some(([k, v]) => root.style.getPropertyValue(k) !== String(v));
  if (lost && mayRepair()) { showFlags(); return; }
  if (focusOn) { // longer text outside the article, or another article shown
    const outside = (el) => !focusArticle?.contains(el);
    focusMoved ||= changes.some((c) => (c.type === 'attributes' ? c.target !== root && outside(c.target) && (c.target.matches(ARTICLES) || c.target.querySelector(ARTICLES))
      : [...c.addedNodes].some((n) => n.id !== HOST_ID && outside(n) && n.textContent.trim().length > 40)));
  }
  // Something new, or another article shown in place of the first
  if (focusOn && !focusRefresh && changes.some((c) => (c.addedNodes.length && !focusBlocks.includes(c.target)) || (c.type === 'attributes' && c.target !== root && (c.target.matches(ARTICLES) || c.target.querySelector(ARTICLES))))) {
    focusRefresh = setTimeout(() => { focusRefresh = null; if (focusOn) markFocus(); }, 500);
  }
  if (adapted && profile.cognitive.simplifyText && !plainTimer && changes.some((c) => c.addedNodes.length)) { // there may be new text to rewrite
    plainTimer = setTimeout(() => { plainTimer = null; originals = originals.filter(({ el }) => el.isConnected); updateToolbar(); }, 500);
  }
  if (!themed() && !resized()) return;
  const added = [];
  for (const { type, target, addedNodes } of changes) {
    if (type === 'attributes') { if (target !== root) later(target); continue; }
    for (const n of addedNodes) {
      if (n.nodeType === 3) { if (/\S/.test(n.data)) later(target); } // text put in a box that was empty
      if (n.nodeType !== 1 || !n.isConnected || n.id === HOST_ID) continue;
      if (n.matches('style, link[rel~="stylesheet"]')) { restyleSoon(); n.addEventListener('load', restyleSoon, { once: true }); } else added.push(n);
    }
  }
  if (added.length) quietly(() => added.filter((n) => n.isConnected).forEach(measure));
}
// At most 20 repairs in 5 seconds: enough for any site, and it stops an endless fight with a page that keeps removing us.
function mayRepair() {
  const now = Date.now();
  repairs = repairs.filter((time) => now - time < 5000);
  return repairs.length < 20 && Boolean(repairs.push(now));
}
function later(el) {
  if (!changed.size) setTimeout(checkChanged, 150);
  changed.add(el);
}
function measure(top) {
  const text = resized() && marks.markText(top);
  const paint = themed() && !isLoading() && marks.markBackgrounds(top, pageColour());
  if (text) { text.write(); text.fit(); }
  if (paint) paint();
}
function checkChanged() {
  const list = [...changed].filter((el) => el.isConnected);
  changed = new Set();
  if (!active || (!themed() && !resized())) return;
  if (list.length > 30 || list.some((el) => el.contains(document.body))) { restyleSoon(); return; }
  // Only colours are measured again: a size read now would include our own.
  quietly(() => list.filter((el) => !list.some((other) => other !== el && other.contains(el))).forEach((el) => { if (themed()) marks.clear(el, ['data-adaptai-bg']); measure(el); }));
}
let plainTimer = null;
let restyleTimer = null;
function restyleSoon() { // for changes that can touch the whole page. A page that never stops changing is measured once a second at most
  if (restyleTimer || isLoading()) return;
  restyleTimer = setTimeout(() => { restyleTimer = null; if (active && flags.length) showFlags(); }, 1000);
}
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (active && resized()) showFlags(); makeRoom(); }, 300); });
marks.whenComponent((root) => watcher.observe(root, WATCH));

function applySettings() {
  const p = profile;
  flags = ['on'];
  sizes = {};
  if (focusOn) flags.push('focus');
  const theme = pageTheme ?? p.visual.theme;
  if (theme !== 'page') flags.push('themed', `theme-${theme}`);
  if (p.visual.fontScale > 1) { flags.push('scale'); sizes['--adaptai-scale'] = p.visual.fontScale; }
  if (p.visual.lineHeight) { flags.push('lines'); sizes['--adaptai-lines'] = p.visual.lineHeight; }
  if (p.cognitive.dyslexicFont) flags.push('font');
  if (p.motor.targetExpansion) flags.push('targets');
  if (automatic && flags.filter((x) => x !== 'focus').length === 1) { flags = focusOn ? ['focus'] : []; adapted = false; automatic = false; } // nothing to change
  keepPlace(showFlags);
  updateToolbar();
  tellFrames();
}

function restoreText() {
  run++; // a rewrite still on its way is no longer wanted
  for (const { el, nodes, dir, lang, placed } of originals) {
    if (el.textContent === placed) el.replaceChildren(...nodes); // otherwise the page has newer text, which stays
    for (const [name, value] of [['dir', dir], ['lang', lang]]) if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
  }
  originals = [];
}

function restorePage() {
  starting = null;
  rewriting = null;
  pageTheme = null;
  adapted = false;
  automatic = false;
  flags = [];
  sizes = {};
  ui?.answerConsent?.(false); // nothing may be sent after Restore
  keepPlace(() => { restoreText(); showFlags(); });
  stopSpeech();
  if (focusOn) setFocus(false);
  setStatus('');
  updateToolbar();
  tellFrames();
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
  if (adapted || starting) {
    const wasAutomatic = automatic;
    dismissed = true;
    restorePage();
    if (wasAutomatic) setStatus(t('To always leave this site as it is, open the AdaptAI menu'), 6000);
    return;
  }
  const mine = starting = {};
  const { enabled } = await loadSettings();
  if (starting !== mine) return; // pressed again while waiting
  starting = null;
  if (!enabled) return;
  dismissed = false;
  adapted = true;
  applySettings();
  if (profile.cognitive.simplifyText) await rewritePage();
  else if (flags.length === 1) { adapted = false; flags = []; showFlags(); updateToolbar(); setStatus(t('Nothing turned on yet'), 5000); }
}

// Sends page text to the AI, so it runs only when the reader presses Adapt or Plain language.
async function rewritePage() {
  if (rewriting) return;
  const mine = rewriting = {};
  try { await rewriteOnce(); } finally { if (rewriting === mine) rewriting = null; }
}
async function rewriteOnce() {
  const { language } = profile.cognitive;
  if (originals.some((o) => o.language !== language)) restoreText(); // never rewrite a rewrite
  // One part at a time, starting with what is on the screen
  const all = getTargets();
  const first = Math.max(all.findIndex((el) => el.getBoundingClientRect().bottom > 0), 0);
  const inOrder = [...all.slice(first), ...all.slice(0, first)];
  const short = inOrder.filter((el) => !isTooLong(el));
  const thisRun = ++run;
  let targets, sent, texts;
  if (short.length) {
    sent = fitParagraphs(short.map(textOf));
    targets = short.slice(0, sent.length);
    texts = await askRewrite(sent, language, thisRun);
  } else if (inOrder.length) { // only paragraphs that are too long for one request are left: one of them at a time
    targets = [inOrder[0]];
    sent = [textOf(inOrder[0])];
    const done = [];
    for (let left = splitText(sent[0]); left.length;) {
      const part = fitParagraphs(left);
      const reply = part.length && await askRewrite(part, language, thisRun);
      if (!reply) return;
      done.push(...reply);
      left = left.slice(part.length);
    }
    texts = [done.join(' ')];
  } else { setStatus(t('No long paragraphs found to rewrite'), 4000); updateToolbar(); return; }
  if (!texts) return;
  // Only where the page still shows the text that was sent
  const same = sent.map((text, i) => targets[i].isConnected && textOf(targets[i]) === text);
  if (!same.includes(true)) { setStatus(t('The page changed. Press Plain language again'), 6000); updateToolbar(); return; }
  texts.forEach((text, i) => { if (text && same[i]) replaceText(targets[i], text); });
  if (speech === 'playing' && targets.includes(reading)) readAgain();
  setStatus(getTargets().length ? t('This part is rewritten by AI. Press Plain language for the next part') : t('Rewritten by AI. Restore shows the original'), 8000);
  updateToolbar();
}
// The rewritten paragraphs, or null when it did not work or is no longer wanted.
async function askRewrite(paragraphs, language, thisRun) {
  const key = JSON.stringify([language, paragraphs]);
  if (rewrites.size > 20) rewrites.clear();
  if (!rewrites.has(key)) rewrites.set(key, sendToAi({ action: 'rewrite', paragraphs, language })); // the request itself, so it is never sent twice
  setStatus(t('Rewriting in plain language'));
  const reply = await rewrites.get(key);
  if (!reply.ok) rewrites.delete(key);
  if (thisRun !== run) return null;
  if (!reply.ok) setStatus(`${t('Text not rewritten.')} ${t(reply.error)}`, 8000);
  return reply.ok ? reply.paragraphs : null;
}

// A quick change for this page only. The settings page changes it for good.
function setTheme(theme) {
  pageTheme = theme;
  flags = flags.filter((f) => !f.startsWith('theme'));
  if (theme !== 'page') flags.push('themed', `theme-${theme}`);
  showFlags();
  updateToolbar();
  tellFrames();
}
const currentTheme = () => flags.find((f) => f.startsWith('theme-'))?.slice(6) || 'page';

// Frames show the same look as the page around them.
const look = () => ({ flags: flags.filter((f) => f !== 'focus'), sizes });
function tellFrames() { if (isTop && window.length) send({ action: 'look', look: look() }); }
function follow(given) {
  if (!given || innerWidth < 200 || innerHeight < 80) return; // adverts and trackers
  ({ flags, sizes } = given);
  showFlags();
}

// Never rejects: { ok: true, ... } or { ok: false, error }.
async function send(message) {
  try { return await chrome.runtime.sendMessage(message) || { ok: false, error: 'No reply' }; }
  catch { return { ok: false, error: 'AdaptAI was updated. Reload this page to use it' }; }
}

// Text from a page with a password or card form is never sent, whatever the reader pressed. That includes a password
// shown as plain text, and fields inside web components.
const PRIVATE = 'input[type="password"], input[autocomplete*="cc-" i], input[autocomplete*="password" i], input[autocomplete~="one-time-code" i]' + ['passw', 'cardnumber', 'card-number', 'card_number', 'cvv', 'cvc'].map((w) => `, input[name*="${w}" i], input[id*="${w}" i]`).join('');
function hasPrivateField(root = document) {
  // A sign-in box that is parked far outside the page is not in use. One that is only scrolled away still counts.
  const onPage = (el) => {
    let { right, bottom } = el.getBoundingClientRect();
    for (let box = el; box; box = box.parentElement || box.getRootNode().host) { right += box.scrollLeft; bottom += box.scrollTop; }
    return right > -3000 && bottom > -3000;
  };
  if ([...root.querySelectorAll(PRIVATE)].some((el) => isVisible(el) && onPage(el))) return true;
  return [...root.querySelectorAll('*')].some((el) => {
    const inside = el.localName.includes('-') ? chrome.dom?.openOrClosedShadowRoot(el) : el.shadowRoot;
    return Boolean(inside) && el.id !== HOST_ID && hasPrivateField(inside);
  });
}
self.adaptaiIsPrivate = () => innerWidth > 9 && innerHeight > 9 && hasPrivateField(); // the background asks this in every frame

async function sendToAi(message) {
  if (hasPrivateField() || (window.length && (await send({ action: 'check_frames' })).private !== false)) return { ok: false, error: 'This page has a sign-in or payment form, so its text was not sent' };
  let reply = await send(message);
  if (reply.error === 'AI_CONSENT') {
    if (!await askConsent()) return { ok: false, error: 'Nothing was sent' };
    reply = await send(message);
  }
  return reply;
}
// Focus goes back to where it was. When that is gone, to the button that is always there.
function moveTo(el) {
  el?.focus();
  if (ui && (!el || ui.shadow.activeElement !== el)) ui.adapt.focus();
}
// Shown once, before anything is sent. Closing it or doing nothing means no.
let consentAsked = null; // two presses share one question
function askConsent() {
  consentAsked ??= showConsent().finally(() => { consentAsked = null; });
  return consentAsked;
}
function showConsent() {
  const before = ui.shadow.activeElement;
  ui.consent.hidden = false;
  setStatus('');
  ui.consent.focus(); // not a button, so a stray Enter cannot agree
  ui.consent.scrollTop = 0;
  return new Promise((resolve) => {
    const answer = async (yes) => {
      if (yes) await chrome.storage.local.set({ aiConsent: { version: AI_CONSENT_VERSION, date: new Date().toISOString() } });
      if (ui) { ui.consent.hidden = true; moveTo(before); }
      resolve(yes);
    };
    ui.answerConsent = (yes) => { ui.answerConsent = null; answer(yes); };
  });
}

// ---------------------------------------------------------------
// Finding the article, and focus mode
// ---------------------------------------------------------------
const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, dt, dd, figcaption, td, th';
const ARTICLES = 'article, main, [role="main"]';
const NOT_TEXT = 'script, style, noscript, template';
const NOT_READ = `${NOT_TEXT}, svg, nav, footer, aside, button, select, textarea, [role="navigation"], .mw-editsection, [aria-hidden="true"], [contenteditable]:not([contenteditable="false"]), [data-adaptai-hide]`;

// The block a piece of text belongs to: a paragraph, a list item, a table cell, or a plain box with text in it.
function blockOf(el) {
  while (el.parentElement && /^(inline|contents|ruby)/.test(getComputedStyle(el).display)) el = el.parentElement;
  return el;
}
function isReadable(el, chosen) { // text the reader selected is read wherever it is
  if (!isVisible(el) || el.closest(NOT_TEXT)) return false;
  const skip = !chosen && el.closest(NOT_READ);
  return !skip || (skip.localName === 'button' && Boolean(skip.closest('h1, h2, h3, h4, h5, h6'))); // headings that open and close
}
// The text of the page in reading order: { el, nodes, length }. `el` is the block the text belongs to. It comes back
// a second time when its text goes on after a block inside it. A null node is a line break.
function textBlocks(root, range) {
  const found = [], known = new Map(), totals = new Map();
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let last = null;
  while (walk.nextNode()) {
    const node = walk.currentNode, parent = node.parentElement;
    if (node.nodeType === 1) { if (node.localName === 'br') last?.nodes.push(null); continue; }
    if (range && !range.intersectsNode(node)) continue;
    if (!known.has(parent)) known.set(parent, isReadable(parent, range) ? blockOf(parent) : null);
    const el = known.get(parent), length = node.data.trim().length;
    if (!el || (!length && last?.el !== el)) continue;
    if (last?.el !== el) found.push(last = { el, nodes: [], length: 0 });
    last.nodes.push(node);
    last.length += length;
    totals.set(el, (totals.get(el) || 0) + length);
  }
  if (range) return found;
  const isMenu = new Map();
  for (const [el, length] of totals) isMenu.set(el, length < 2 || (length < 25 && !el.matches(BLOCKS) && isMenuItem(el)));
  return found.filter(({ el }) => !isMenu.get(el));
}
// A short box that holds only links, among other links. Beside other text it is more likely a headline.
function isMenuItem(el) {
  const size = (text) => text.replace(/[^\p{L}\p{N}]/gu, '').length;
  const onlyLinks = (box) => [...box.querySelectorAll('a')].reduce((n, link) => n + size(link.textContent), 0) >= size(box.textContent);
  const link = el.closest('a');
  if (!link && !onlyLinks(el)) return false;
  if (!link && el.querySelectorAll('a').length > 1) return true;
  let box = link || el;
  while (box.parentElement && size(box.textContent) === size(el.textContent)) box = box.parentElement;
  return box !== link && onlyLinks(box);
}

// The element that holds the article, or all the articles of a page with several. Null when there is none.
function findArticle(blocks = textBlocks(document.body)) {
  const sizes = new Map();
  let total = 0;
  const count = (el, length) => { for (let box = el.closest(ARTICLES); box; box = box.parentElement?.closest(ARTICLES)) sizes.set(box, (sizes.get(box) || 0) + length); };
  for (const { el, length } of blocks) count(el, length);
  const most = Math.max(0, ...sizes.values());
  if (most < 400) return null;
  // Stories listed outside the main part of the page are links to other pages, not part of this one.
  const main = [...sizes].filter(([el, n]) => n >= 400 && el.matches('main, [role="main"]')).sort((a, b) => b[1] - a[1])[0]?.[0];
  const big = [...sizes].filter(([el, n]) => n >= most * 0.2 && (!main || main.contains(el))).map(([el]) => el);
  let found = big[0] || main;
  while (!big.every((el) => found.contains(el))) found = found.parentElement;
  for (const { el, length } of blocks) if (found.contains(el)) total += length;
  // Prefer the smallest one that still holds nearly all of the text.
  return big.filter((el) => sizes.get(el) >= total * 0.9).at(-1) || found;
}
function getReadable() {
  const blocks = textBlocks(document.body);
  const article = findArticle(blocks);
  return blocks.filter(({ el }) => !article || article.contains(el));
}

let focusOn = false;
let focusBlocks = [];
let focused = null;  // the paragraph in focus
let focusArticle = null;
let focusMoved = false; // the page may have another article now
let focusTimer;
let focusHeld = 0;   // until then the paragraph chosen with a key stays, whatever scrolls or passes under the pointer
const CLUTTER = 'aside, nav, [role="complementary"], [role="navigation"], [role="banner"], ins.adsbygoogle, iframe[id*="google_ads"], [id^="div-gpt-ad"], [class~="ad"], [class~="ads"], [class~="advert"]';
const DIALOGS = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

// A cookie question made of plain boxes: it floats over the page, says so, and has something to press.
const BANNERS = ['cookie', 'consent'].flatMap((w) => [`[id*="${w}" i]`, `[class*="${w}" i]`]).join(', ');
const isBanner = (el) => /^(fixed|sticky)$/.test(getComputedStyle(el).position) && isVisible(el)
  && (el.matches(BANNERS) || /cookie/i.test(el.textContent)) && Boolean(el.querySelector('button, [role="button"], input, a'));
function clearFocus(names = ['hide', 'dim']) {
  for (const name of names) document.querySelectorAll(`[data-adaptai-${name}]`).forEach((el) => el.removeAttribute(`data-adaptai-${name}`));
}
function setFocus(on) {
  focusOn = on;
  clearFocus();
  focusBlocks = [];
  focused = focusArticle = null;
  flags = flags.filter((f) => f !== 'focus');
  if (on) {
    markFocus();
    flags.push('focus');
  }
  const root = document.documentElement;
  quietly(() => { if (flags.length) root.dataset.adaptai = wanted(); else delete root.dataset.adaptai; });
  updateToolbar();
}
function markFocus() {
  // The page changed, but the article is still there: only look at what is new, which is much quicker.
  const same = !focusMoved && focusArticle?.isConnected && isVisible(focusArticle) && focusArticle.textContent.trim().length >= 400;
  focusMoved = false;
  if (!same) clearFocus(['hide']);
  else document.querySelectorAll('[data-adaptai-hide]').forEach((el) => { if (el.querySelector(DIALOGS) || el.matches(BANNERS) || el.querySelector(BANNERS)) el.removeAttribute('data-adaptai-hide'); }); // one may have opened inside
  const article = same ? focusArticle : findArticle();
  focusArticle = article;
  const hide = (el) => {
    // A dialog the site opens must stay usable, and so must anything around the article.
    if (el.id === HOST_ID || el.hasAttribute('data-adaptai-hide') || el.contains(article) || el.matches(`script, style, link, ${DIALOGS}`) || el.closest(DIALOGS) || [...el.querySelectorAll(DIALOGS)].some(isVisible) || [el, ...el.querySelectorAll(BANNERS)].some(isBanner)) return;
    el.setAttribute('data-adaptai-hide', '');
  };
  if (article) {
    // Everything beside the article, at each level up to the page itself.
    for (let el = article; el && el !== document.body; el = el.parentElement) {
      for (const other of el.parentElement?.children || []) if (other !== el) hide(other);
    }
    article.querySelectorAll(CLUTTER).forEach(hide);
  }
  const blocks = new Set(textBlocks(article || document.body).map(({ el }) => el));
  for (const el of focusBlocks) if (!blocks.has(el)) el.removeAttribute('data-adaptai-dim');
  focusBlocks = [...blocks];
  if (speech === 'playing' && focusBlocks.includes(reading)) focusBlock(reading);
  else if (focusBlocks.includes(focused)) focusBlock(focused);
  else focusOnMiddle();
}
function focusBlock(current) {
  focused = current;
  // Only what is on or near the screen: thousands of see-through blocks make a browser stand still.
  const near = focusBlocks.map((el) => { const { top, bottom } = el.getBoundingClientRect(); return bottom > -2 * innerHeight && top < 3 * innerHeight; });
  focusBlocks.forEach((el, i) => el.toggleAttribute('data-adaptai-dim', near[i] && el !== current && !el.contains(current)));
}
// The paragraph nearest the middle of the window. Works with a mouse wheel, a keyboard or touch.
function focusOnMiddle() {
  const middle = window.innerHeight * 0.4;
  let best = null, distance = Infinity;
  for (const el of focusBlocks) {
    const { top, bottom } = el.getBoundingClientRect();
    const d = top > middle ? top - middle : bottom < middle ? middle - bottom : 0;
    if (d < distance || (d === distance && best.contains(el))) { best = el; distance = d; } // the inner one, of two inside each other
  }
  focusBlock(best);
}
const showBlock = (el) => el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
const mayMoveFocus = () => focusOn && speech !== 'playing' && Date.now() > focusHeld;
// Capture: many sites scroll a box inside the page, not the page itself.
document.addEventListener('scroll', () => {
  if (!focusOn || focusTimer) return;
  focusTimer = setTimeout(() => { focusTimer = null; if (mayMoveFocus()) focusOnMiddle(); else if (focusOn) focusBlock(focused); }, 80);
}, { passive: true, capture: true });
for (const type of ['pointerover', 'focusin']) {
  document.addEventListener(type, (e) => {
    if (!mayMoveFocus()) return;
    const el = focusBlocks.findLast((b) => b.contains(e.target));
    if (!el) return;
    if (type === 'focusin') focusHeld = Date.now() + 600; // moving to a link often scrolls the page as well
    focusBlock(el);
  }, { passive: true });
}
// Scrolling cannot reach every paragraph of a short page, so the keyboard can also step through them.
document.addEventListener('keydown', (e) => {
  if (!focusOn || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  if (e.target.closest?.('input, select, textarea') || e.target.isContentEditable || ui?.shadow.activeElement === ui?.input) return;
  const next = focusBlocks.filter((el) => el.isConnected)[focusBlocks.indexOf(focused) + (e.key === 'ArrowDown' ? 1 : -1)];
  e.preventDefault();
  if (!next) return;
  focusHeld = Date.now() + 1000;
  focusBlock(next);
  showBlock(next);
}, { capture: true }); // the toolbar keeps its own keys from the page, and the reader may still be on its Focus button

// ---------------------------------------------------------------
// Reading aloud, with the current word highlighted
// ---------------------------------------------------------------
let speech = 'idle'; // idle | playing | paused
let reading = null;  // the block being read
let readAgain = null;
let speechRun = 0;   // goes up when reading stops, so late events from the old run are ignored
function setSpeech(state) { speech = state; updateToolbar(); }

// The text of one block (or the selected part of it), and a way back from a position in it to the page.
function mapText({ nodes }, selection) {
  const parts = [];
  let text = '';
  for (const node of nodes) {
    if (!node) { if (text) text += ' '; continue; }
    const from = selection && node === selection.startContainer ? selection.startOffset : 0;
    const to = selection && node === selection.endContainer ? selection.endOffset : node.length;
    if (to <= from) continue;
    parts.push({ node, from, start: text.length, end: text.length + to - from });
    text += node.data.slice(from, to);
  }
  const place = (i, isEnd) => {
    const p = parts.find((x) => (isEnd ? i <= x.end : i < x.end)) || parts.at(-1);
    return [p.node, Math.min(p.from + Math.max(i - p.start, 0), p.node.length)];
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

// Every tab shares one voice, so this page may silence it only while it is the one reading.
function stopSpeech(ours = speech !== 'idle') {
  speechRun++;
  if (ours) window.speechSynthesis?.cancel();
  reading = null;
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
  const range = selection.rangeCount && selection.toString().trim() ? selection.getRangeAt(0).cloneRange() : null;
  const around = range && (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement);
  // Start from the paragraph on screen, not from the top of a page that is already half read.
  let blocks = range ? textBlocks(blockOf(around), range) : getReadable();
  if (!range) {
    // A box around other blocks is always partly on screen, so there its own text counts.
    const first = blocks.findIndex((block, i) => {
      const around = [blocks[i - 1], blocks[i + 1]].some((other) => other && block.el.contains(other.el));
      const map = around && mapText(block);
      return (map ? map.range(0, map.text.length) : block.el).getBoundingClientRect().bottom > 0;
    });
    blocks = blocks.slice(Math.max(first, 0));
  }
  if (!blocks.length) { setStatus(t('No text found to read'), 4000); return; }

  await loadSettings();
  synth.cancel();
  setSpeech('playing');
  const speakNext = (i, thisRun) => {
    if (thisRun !== speechRun) return;
    // Read from the page as it is now: it may have changed since Listen was pressed.
    let el, map;
    for (; i < blocks.length; i++) {
      let block = blocks[i];
      el = block.el;
      if (!el.isConnected || !isVisible(el)) continue;
      if (block.nodes.some((n) => n && !n.isConnected)) block = textBlocks(el).find((other) => other.el === el); // new text in the same place
      map = block && mapText(block, range);
      if (map && map.text.trim()) break;
    }
    if (i === blocks.length) { stopSpeech(); return; }
    reading = el;
    readAgain = () => { const next = ++speechRun; synth.cancel(); speakNext(i, next); }; // its text was replaced
    const u = new SpeechSynthesisUtterance(map.text);
    u.rate = profile.audio.speechRate;
    u.lang = el.closest('[lang]')?.lang || navigator.language;
    u.voice = pickVoice(u.lang);
    u.onstart = () => {
      if (thisRun !== speechRun) return;
      highlight('adaptai-line', map.range(0, map.text.length));
      if (focusOn) focusBlock(el);
      const { top, bottom } = el.getBoundingClientRect();
      if (top < 0 || bottom > window.innerHeight - 100) {
        showBlock(el);
      }
    };
    u.onboundary = (e) => {
      if (thisRun !== speechRun || e.name !== 'word') return;
      const length = e.charLength || map.text.slice(e.charIndex).match(/^\S*/)[0].length;
      if (length) highlight('adaptai-word', map.range(e.charIndex, e.charIndex + length));
    };
    u.onend = () => { highlight('adaptai-word'); speakNext(i + 1, thisRun); };
    u.onerror = (e) => {
      if (thisRun !== speechRun) return;
      const taken = ['interrupted', 'canceled'].includes(e.error); // another tab started reading
      stopSpeech(!taken);
      if (!taken) setStatus(t('This browser has no voice for this language'), 5000);
    };
    synth.speak(u);
  };
  speakNext(0, ++speechRun);
}
window.addEventListener('pagehide', () => { if (speech !== 'idle') stopSpeech(); });

// ---------------------------------------------------------------
// Explaining a selected word
// ---------------------------------------------------------------
let explainTimer;
// Text in a field, or in AdaptAI's own box, is something being typed, not something selected to read.
const isTyping = () => { const el = document.activeElement; return Boolean(el) && (el.matches('input, textarea') || el.isContentEditable || el === ui?.host); };
const pageSelection = () => (isTyping() ? '' : window.getSelection().toString().trim());
function selectedWord() {
  if (!profile.tools.explain || !ui) return null;
  const selection = window.getSelection();
  const word = selection.toString().trim();
  // Words the reader is typing are never offered. Fields hide their selection, so ask which one is in use.
  if (document.activeElement?.matches('input, textarea') || selection.anchorNode?.parentElement?.isContentEditable) return null;
  if (!word || word.length > 40 || word.split(/\s+/).length > 3 || !/\p{L}/u.test(word)) return null;
  const at = selection.anchorNode?.nodeType === 1 ? selection.anchorNode : selection.anchorNode?.parentElement;
  if (!at || at.isContentEditable || at.closest(`#${HOST_ID}`)) return null;
  return { word, sentence: sentenceAround(blockOf(at), selection.getRangeAt(0)), rect: selection.getRangeAt(0).getBoundingClientRect() };
}
// Only the sentence with the word in it is sent, not the whole paragraph.
function sentenceAround(block, range) {
  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const at = before.toString().length;
  const found = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(block.textContent)].findLast((s) => s.index <= at);
  return (found?.segment || range.toString()).trim().replace(/\s+/g, ' ').slice(0, 600);
}
document.addEventListener('selectionchange', () => {
  offerExplain();
  if (ui && !ui.panel.hidden && pageSelection()) quote(pageSelection());
});
document.addEventListener('scroll', () => { if (ui && !ui.explain.hidden) { ui.explain.hidden = true; offerExplain(); } }, { passive: true, capture: true });
function offerExplain() {
  clearTimeout(explainTimer);
  explainTimer = setTimeout(() => {
    if (!ui) return;
    let found = selectedWord();
    if (found && (found.rect.bottom < 0 || found.rect.top > innerHeight)) found = null; // scrolled out of view
    ui.explain.hidden = !found || (!ui.explainCard.hidden && ui.explainWord.textContent === found.word);
    if (!ui.explain.hidden) placeNear(ui.explain, found.rect);
  }, 300);
}
// Below the word, or above it where there is more room. Never taller than that room: it scrolls inside.
function placeNear(el, rect) {
  const size = toolbarSize();
  const below = innerHeight - rect.bottom - 16, above = rect.top - 16;
  const up = below < 220 && above > below;
  el.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - 340 * size)) / size}px`;
  el.style.top = up ? 'auto' : `${Math.max(rect.bottom + 8, 8) / size}px`;
  el.style.bottom = up ? `${(innerHeight - rect.top + 8) / size}px` : 'auto';
  el.style.maxHeight = `${Math.max(up ? above : below, 44) / size}px`;
}
const toolbarSize = () => Math.min(profile.visual.fontScale, 1.4); // the toolbar must be readable too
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
  if (ui && ui.explainWord.textContent === found.word) ui.explainText.textContent = reply.ok ? reply.text : t(reply.error); // not a later word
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
@media print { .wrap, .pop { display: none !important; } }
.wrap, .pop { direction: ltr; }
.wrap { zoom: var(--size, 1); position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; max-width: calc(100vw / var(--size, 1) - 32px); font: 400 15px/1.5 'AdaptAI Atkinson', system-ui, sans-serif; color: var(--ink); text-align: left; }
.bar, .panel, .status, .card, .themes { background: var(--surface); border: 1px solid var(--line); box-shadow: 0 4px 16px rgba(10,14,24,.16); }
.bar { flex-wrap: wrap; justify-content: flex-end; display: flex; gap: 4px; padding: 4px; border-radius: 12px; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); cursor: pointer; transition: background-color .12s ease-out; }
button:hover { background: var(--raised); }
button:focus-visible, textarea:focus-visible { outline: 3px solid var(--accent); outline-offset: 1px; }
button[aria-pressed="true"], .main.on { background: var(--mark); color: #172033; }
button:disabled { opacity: .5; cursor: default; }
svg { width: 18px; height: 18px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.main { font-weight: 700; }
.status { padding: 8px 12px; border-radius: 8px; font-size: 14px; max-width: 320px; }
.tip { max-height: calc(100vh / var(--size, 1) - 96px); overflow-y: auto; display: grid; gap: 12px; justify-items: start; padding: 16px; border-radius: 12px; width: 320px; max-width: 100%; background: var(--mark); color: #172033; box-shadow: 0 4px 16px rgba(10,14,24,.24); }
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
.quote { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; font-size: 14px; line-height: 1.6; color: var(--ink-2); }
.quote mark { background: var(--mark); color: #172033; padding: 0 2px; }
.row { display: flex; gap: 8px; align-items: flex-end; }
textarea { flex: 1; min-height: 40px; max-height: 120px; padding: 8px 12px; resize: none; border: 1px solid var(--edge); border-radius: 8px; background: transparent; color: var(--ink); field-sizing: content; }
textarea::placeholder { color: var(--ink-2); opacity: 1; }
.go { background: var(--accent); color: var(--on-accent); }
.go:hover { background: var(--accent); opacity: .9; }
.bar { position: relative; }
.themes { position: absolute; right: 0; bottom: calc(100% + 8px); max-height: calc(100vh / var(--size, 1) - 96px); overflow-y: auto; display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 8px; border-radius: 12px; }
.themes button { justify-content: flex-start; }
.swatch { display: grid; place-items: center; width: 28px; height: 28px; border: 1px solid var(--edge); border-radius: 6px; font-weight: 700; font-size: 14px; }
.pop { zoom: var(--size, 1); position: fixed; z-index: 2147483647; font: 400 15px/1.5 'AdaptAI Atkinson', system-ui, sans-serif; color: var(--ink); }
#explain-btn { background: var(--accent); color: var(--on-accent); font-weight: 700; box-shadow: 0 2px 8px rgba(10,14,24,.3); }
.pop.card { overflow-y: auto; }
.card { width: 320px; max-width: calc(100vw / var(--size, 1) - 16px); padding: 8px 8px 16px 16px; border-radius: 12px; text-align: left; }
.consent { max-height: calc(100vh / var(--size, 1) - 140px); overflow-y: auto; display: grid; gap: 8px; width: 360px; padding: 16px; }
.consent:focus { outline: none; }
.consent a { color: var(--accent); }
.consent div { justify-content: flex-start; margin-top: 4px; }
.consent .yes { background: var(--accent); color: var(--on-accent); font-weight: 700; }
.consent .no { border: 1px solid var(--edge); }
.bar.small > :not(#adapt-btn, #size-btn, .reading) { display: none; }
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
  if (ui || !document.body || !isTop) return;
  document.getElementById(HOST_ID)?.remove(); // left behind by an older copy of the extension
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all: initial !important; position: fixed !important; width: 0 !important; height: 0 !important;';
  // Closed, so a website cannot press Agree or Ask, or read the answers. Automated tests need it open.
  const shadow = host.attachShadow({ mode: navigator.webdriver ? 'open' : 'closed' });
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
          <p class="quote" id="quote" hidden><span>About <mark></mark></span><button class="icon" id="quote-x" aria-label="Forget the selected text">${ICONS.close}</button></p>
          <div class="row">
            <textarea id="adaptai-assistant-input" rows="1" maxlength="${MAX_ASK}" aria-label="Your question" placeholder="Your question"></textarea>
            <button class="icon go" id="adaptai-assistant-send" aria-label="Send">${ICONS.send}</button>
          </div>
        </div>
      </section>
      <section class="tip" id="tip" aria-label="How to use AdaptAI" hidden><p id="tip-text"></p><button id="tip-close">Got it</button></section>
      <section class="card consent" id="consent" role="alertdialog" aria-labelledby="consent-title" aria-describedby="consent-1 consent-2" tabindex="-1" hidden>
        <b id="consent-title">Send text from pages to an AI service?</b>
        <p id="consent-1">To rewrite, explain or answer, the text you ask about goes to the AdaptAI server, then to Google Gemini or Groq. They may process it in other countries.</p>
        <p id="consent-2">It happens only when you press Plain language, Explain or Ask, or Adapt with plain language on. Do not use it on private pages. You can turn it off in settings.</p>
        <a href="https://arrinpaul.github.io/AdaptAI/privacy" target="_blank" rel="noopener">Privacy policy</a>
        <div><button class="yes" id="consent-yes">Agree</button><button class="no" id="consent-no">Not now</button></div>
      </section>
      <div class="status" id="status" role="status" hidden></div>
      <div class="bar" role="toolbar" aria-label="AdaptAI">
        <button class="main" id="adapt-btn">Adapt</button>
        <button id="plain-btn" hidden>Plain language</button>
        <button id="listen-btn" aria-label="Listen">${ICONS.listen}<span class="label">Listen</span></button>
        <button class="icon" id="stop-btn" aria-label="Stop" hidden>${ICONS.stop}</button>
        <button id="focus-btn" aria-label="Focus" aria-pressed="false">${ICONS.focus}<span class="label">Focus</span></button>
        <button id="theme-btn" aria-label="Colours" aria-expanded="false">${ICONS.contrast}<span class="label">Colours</span></button>
        <div class="themes" id="themes" role="group" aria-label="Colours for this page" hidden>${THEMES.map((name) => `<button data-theme="${name}"><span class="swatch" aria-hidden="true">Aa</span>${THEME_NAMES[name]}</button>`).join('')}</div>
        <button id="assistant-btn" aria-label="Ask" aria-expanded="false">${ICONS.ask}<span class="label">Ask</span></button>
        <button class="icon" id="size-btn" aria-label="Make the toolbar smaller">${ICONS.shrink}</button>
      </div>
    </div>
    <button class="pop" id="explain-btn" hidden>Explain</button>
    <section class="pop card" id="explain-card" aria-label="Meaning" hidden><div><b id="explain-word"></b><button class="icon" id="explain-close" aria-label="Close">${ICONS.close}</button></div><p id="explain-text" aria-live="polite" dir="auto"></p></section>`;
  const SWATCHES = { page: 'transparent;color:inherit', dark: '#09090b;color:#f4f4f5', light: '#fff;color:#09090b', cream: '#fbf3e0;color:#2b2620', blue: '#e3eefb;color:#16243a', green: '#e2f1e4;color:#17291b', yellow: '#000;color:#ffe600' };
  shadow.querySelectorAll('[data-theme]').forEach((b) => { b.firstElementChild.style.cssText = `background:${SWATCHES[b.dataset.theme]}`; });
  const $ = (id) => shadow.getElementById(id);
  ui = {
    host, panel: $('panel'), log: $('log'), intro: $('intro'), quote: $('quote'), status: $('status'),
    adapt: $('adapt-btn'), plain: $('plain-btn'), tip: $('tip'), tipText: $('tip-text'),
    consent: $('consent'), consentYes: $('consent-yes'), bar: shadow.querySelector('.bar'), size: $('size-btn'),
    stop: $('stop-btn'), focus: $('focus-btn'), theme: $('theme-btn'), themes: $('themes'), shadow,
    explain: $('explain-btn'), explainCard: $('explain-card'), explainWord: $('explain-word'), explainText: $('explain-text'), explainClose: $('explain-close'), listen: $('listen-btn'), assistant: $('assistant-btn'),
    input: $('adaptai-assistant-input'), send: $('adaptai-assistant-send'),
  };
  placeToolbar();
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
  chrome.storage.local.get('toolbarSmall').then(({ toolbarSmall }) => { if ((toolbarSmall ?? innerHeight < 400) && ui) showSize(true); makeRoom(); });
  ui.stop.addEventListener('click', () => { stopSpeech(); ui.listen.focus(); });
  ui.focus.addEventListener('click', () => {
    setFocus(!focusOn);
    setStatus(focusOn ? t('Scroll, point at a paragraph, or press Alt and an up or down arrow, to move the focus') : '', 5000);
  });
  const toggleThemes = () => {
    ui.themes.hidden = !ui.themes.hidden;
    ui.theme.setAttribute('aria-expanded', String(!ui.themes.hidden));
  };
  ui.theme.addEventListener('click', toggleThemes);
  ui.toggleThemes = toggleThemes;
  ui.themes.addEventListener('click', (e) => { const b = e.target.closest('[data-theme]'); if (b) setTheme(b.dataset.theme); });
  ui.explain.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the word selected
  ui.explain.addEventListener('click', explainWord);
  const closeCard = () => { ui.explainCard.hidden = true; moveTo(ui.assistant); };
  ui.explainClose.addEventListener('click', closeCard);
  ui.assistant.addEventListener('click', toggleAssistant);
  $('quote-x').addEventListener('click', () => { quote(''); ui.input.focus(); });
  $('close-btn').addEventListener('click', toggleAssistant);
  ui.send.addEventListener('click', () => ask(ui.input.value));
  ui.intro.addEventListener('click', (e) => { const b = e.target.closest('[data-ask]'); if (b) ask(t(b.dataset.ask)); });
  // Keep typing here from triggering the page's own keyboard shortcuts.
  for (const type of ['keydown', 'keypress', 'keyup']) shadow.addEventListener(type, (e) => e.stopPropagation());
  shadow.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!ui.consent.hidden) ui.answerConsent?.(false);
      else if (!ui.explainCard.hidden) closeCard();
      else if (!ui.themes.hidden) { toggleThemes(); ui.theme.focus(); }
      else if (!ui.panel.hidden) toggleAssistant();
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === ui.input) { e.preventDefault(); ask(ui.input.value); }
  });
  self.AdaptStrings.translateTree(shadow, t);
  for (const el of shadow.children) el.lang = t.language; // not the page's language
  updateToolbar();
}

// A press or Escape anywhere else on the page closes the Colours menu.
document.addEventListener('pointerdown', (e) => { if (ui && !ui.themes.hidden && e.target !== ui.host) ui.toggleThemes(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui && !ui.themes.hidden) ui.toggleThemes(); });

// Beside the body, where the site's layout and effects do not reach it. A modal dialog makes everything outside it
// unusable, so while one is open the toolbar sits inside it.
function placeToolbar() {
  const dialog = [...document.querySelectorAll('dialog[open]')].filter((d) => d.matches(':modal')).at(-1);
  quietly(() => (dialog || document.documentElement).append(ui.host));
}
function makeRoom() {
  const root = document.documentElement;
  if (!ui) { quietly(() => { delete root.dataset.adaptaiRoom; root.style.removeProperty('--adaptai-room'); if (!root.getAttribute('style')) root.removeAttribute('style'); }); return; }
  const had = 'adaptaiRoom' in root.dataset, long = root.scrollHeight - (had ? ui.room || 0 : 0) > innerHeight + 4;
  if (long === had) return;
  ui.room = Math.round(ui.bar.getBoundingClientRect().height + 24);
  quietly(() => { if (long) { root.dataset.adaptaiRoom = ''; root.style.setProperty('--adaptai-room', `${ui.room}px`); } else { delete root.dataset.adaptaiRoom; root.style.removeProperty('--adaptai-room'); if (!root.getAttribute('style')) root.removeAttribute('style'); } });
}

async function showTip() {
  const { showTip: show } = await chrome.storage.local.get('showTip');
  if (!show || !ui) return;
  setTip();
  ui.tip.hidden = false;
}
function setTip() {
  ui.tipText.textContent = adapted
    ? t('This page now uses your settings. Restore shows the original, and Ask answers questions about the page.')
    : t('Press Adapt to use your settings on this page. Press it again to go back.');
}

function unmountToolbar() {
  restorePage();
  active = false;
  watcher.disconnect();
  ui?.host.remove();
  ui = null;
  makeRoom();
}

function updateToolbar() {
  if (!ui) return;
  ui.host.style.setProperty('--size', toolbarSize());
  if (!ui.tip.hidden) setTip();
  ui.adapt.textContent = adapted ? t('Restore') : t('Adapt');
  ui.adapt.classList.toggle('on', adapted); // no aria-pressed: the name changes, and saying both is confusing
  const hidePlain = !(adapted && profile.cognitive.simplifyText && (!originals.length || getTargets().length));
  if (hidePlain && ui.shadow.activeElement === ui.plain) ui.adapt.focus();
  ui.plain.hidden = hidePlain;
  ui.stop.hidden = speech === 'idle';
  for (const b of [ui.stop, ui.listen]) b.classList.toggle('reading', speech !== 'idle'); // stays in the small toolbar while it reads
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

// The selected text goes with the question until the reader selects something else or presses the cross.
function quote(text) {
  selectedText = text;
  ui.quote.hidden = !text;
  ui.quote.querySelector('mark').textContent = text.length > 60 ? `${text.slice(0, 60)}…` : text;
}
function toggleAssistant() {
  if (!ui) return;
  // Read the selection first: focusing the input clears it.
  const selection = ui.shadow.activeElement ? window.getSelection().toString().trim() : pageSelection(); // pressing the button moves the focus here
  const opening = ui.panel.hidden;
  ui.panel.hidden = !opening;
  ui.assistant.setAttribute('aria-expanded', String(opening));
  if (!opening) { moveTo(ui.assistant); return; }
  quote(selection);
  ui.input.focus();
}

// The page as text: each block on its own line, the cells of a table row next to each other.
function pageAsText() {
  let text = '', row = null;
  for (const block of getReadable()) {
    const { el } = block;
    const line = el.matches('td, th') ? el.parentElement : null;
    if (text) text += line && line === row ? ' | ' : '\n';
    text += mapText(block).text.trim().replace(/\s+/g, ' ');
    row = line;
  }
  return text;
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
  const asked = add('q', question);
  const answer = add('a wait', t('Reading the page'));
  const page = pageAsText();
  const reply = page || selectedText
    ? await sendToAi({ action: 'ask', question, selectedText: selectedText.slice(0, 1000), language: profile.cognitive.language, pageText: page.slice(0, MAX_PAGE_TEXT) })
    : { ok: false, error: 'No text found on this page' };
  asking = false;
  answer.className = reply.ok ? 'a' : 'a err';
  answer.textContent = reply.ok ? reply.text : t(reply.error);
  if (!ui) return;
  if (reply.ok && page.length > MAX_PAGE_TEXT) add('a wait', t('This page is long, so only its first part was used.'));
  if (!reply.ok && !ui.input.value) ui.input.value = question; // ready to try again
  ui.log.scrollTop = asked.offsetTop - ui.log.offsetTop - 16; // a long answer is read from its start
}

// ---------------------------------------------------------------
// Start, and messages from the popup and shortcuts
// ---------------------------------------------------------------
const isPdf = document.contentType === 'application/pdf';
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (sender?.tab) return; // from a page, meant for the background. The PDF reader hears those too
  if (!isTop) { if (request.action === 'look' && active) follow(request.look); return; }
  if (request.action === 'get_look') { sendResponse(look()); return; }
  if (isPdf && request.action !== 'get_state') { send({ action: 'open_pdf', url: location.href }); sendResponse({ ok: true }); return; }
  if (request.action === 'toggle_adapt') { mountToolbar(); toggleAdapt(); sendResponse({ ok: true }); }
  if (request.action === 'toggle_assistant') { mountToolbar(); toggleAssistant(); sendResponse({ ok: true }); }
  if (request.action === 'get_state') sendResponse({ adapted, pdf: isPdf });
});

// Settings changed in the popup or the settings page: show them here at once.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.showTip && !changes.showTip.newValue && ui) ui.tip.hidden = true; // closed in another tab
  if (area !== 'local' || !SETTINGS.some((k) => changes[k])) return;
  if (!isTop) { if (changes.extensionEnabled) { if (changes.extensionEnabled.newValue === false) unmountToolbar(); else start(); } return; }
  if (changes.extensionEnabled && !isPdf) { if (changes.extensionEnabled.newValue === false) unmountToolbar(); else start(); return; }
  const skipped = (value) => (value || []).includes(location.hostname);
  if (changes.autoAdapt || (changes.skipSites && skipped(changes.skipSites.oldValue) !== skipped(changes.skipSites.newValue))) dismissed = false;
  if (changes.userProfile && changes.userProfile.oldValue?.visual?.theme !== changes.userProfile.newValue?.visual?.theme) pageTheme = null;
  if (changes.language && ui) { await loadSettings(); ui.answerConsent?.(false); ui.host.remove(); ui = null; mountToolbar(); }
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
  active = true;
  watcher.observe(document, WATCH);
  if (!isTop) follow((await send({ action: 'get_look' })).look);
  else if (auto) adaptAutomatically();
  else showFlags(); // clears anything an older copy of the extension left behind
  const ready = () => { if (!active) return; mountToolbar(); showFlags(); }; // it may have been switched off meanwhile
  if (isLoading()) document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
  // Late stylesheets and pictures
  if (document.readyState !== 'complete') window.addEventListener('load', () => { if (!active) return; if (flags.length) showFlags(); makeRoom(); }, { once: true });
}
if (document.documentElement?.localName === 'html' && !isPdf) start();
}
