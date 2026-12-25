// Edge cases that are easier to set up in jsdom than in the real browser (see e2e/ for the main flows).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'extension', f), 'utf8');
const LONG = 'This paragraph is long enough for AdaptAI to want to rewrite it.';
const tick = () => new Promise((r) => setTimeout(r, 5));

function load(html, { reply, profile = { cognitive: { simplifyText: true } }, webdriver = true } = {}) {
  const w = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only', url: 'https://example.com/' }).window;
  w.navigator.webdriver = webdriver;
  const sent = [];
  const listeners = [];
  w.chrome = {
    runtime: { id: 'x', sendMessage: async (m) => { sent.push(m); return reply(m); }, onMessage: { addListener: (f) => listeners.push(f) } },
    storage: { local: { get: async () => ({ userProfile: profile }) }, onChanged: { addListener() {} } },
  };
  w.eval(read('lib/core.js'));
  w.eval(read('lib/strings.js'));
  w.eval(read('lib/marks.js'));
  w.eval(read('content.js'));
  return { w, d: w.document, sent, toggle: () => listeners[0]({ action: 'toggle_adapt' }, null, () => {}) };
}

test('page text is not sent anywhere unless plain language is on', async () => {
  const { sent, d, toggle } = load(`<p>${LONG}</p>`, { profile: { visual: { highContrast: true } }, reply: () => ({ ok: true }) });
  toggle(); await tick();
  assert.equal(d.documentElement.dataset.adaptai, 'on themed theme-dark');
  assert.deepEqual(sent, []);
});

test('a rewrite that arrives after Restore is ignored', async () => {
  let answer;
  const { d, toggle } = load(`<p id=a>${LONG}</p>`, { reply: () => new Promise((r) => { answer = r; }) });
  toggle(); await tick(); toggle();
  answer({ ok: true, paragraphs: ['Too late.'] }); await tick();
  assert.equal(d.getElementById('a').textContent, LONG);
  assert.equal(d.documentElement.hasAttribute('data-adaptai'), false);
});

test('AI text is inserted as text, and images, code and form controls are left alone', async () => {
  const { d, sent, toggle } = load(
    `<p id=a>${LONG}</p><p id=img>${LONG}<img></p><p><code>${LONG}</code></p><footer><p>${LONG}</p></footer><div><span>Asha</span> <span>${LONG}</span> <span>10:42</span></div>`,
    { reply: () => ({ ok: true, paragraphs: ['<img src=x onerror=alert(1)>'] }) });
  toggle(); await tick();
  assert.equal(sent[0].paragraphs.length, 1);
  assert.equal(d.querySelector('#a img'), null);
  assert.equal(d.getElementById('a').textContent, '<img src=x onerror=alert(1)>');
  assert.ok(d.querySelector('#img img'));
});

test('text in plain boxes is rewritten, but not mail rows, menus, code or things to press', async () => {
  const prose = `${LONG} ${LONG}`;
  const others = [`<div><span>Asha</span> <span>${prose}</span> <span>10:42</span></div>`, `<div role="option">${prose}</div>`, `<div onclick="x()">${prose}</div>`, `<div style="white-space:pre">${prose}</div>`, `<div style="display:flex">${prose}</div>`, `<div>${'word '.repeat(30)}</div>`, `<div>${'<a href="#">Menu link.</a> '.repeat(9)}</div>`];
  const { d, sent, toggle } = load(`<div id=a>${prose}</div>${others.join('')}`, { reply: () => ({ ok: true, paragraphs: ['Easy.'] }) });
  const before = d.body.innerHTML;
  toggle(); await tick();
  assert.equal(JSON.stringify(sent.filter((m) => m.action === 'rewrite').map((m) => m.paragraphs)), JSON.stringify([[prose]]));
  assert.equal(d.getElementById('a').textContent, 'Easy.');
  toggle(); await tick();
  assert.equal(d.body.innerHTML, before);
});

test('a paragraph that is too long for one request is rewritten in pieces, whole', async () => {
  const text = Array.from({ length: 300 }, (_, i) => `Sentence number ${i} is about the library.`).join(' ');
  const { d, sent, toggle } = load(`<p id=a>${text}</p>`, { reply: (m) => ({ ok: true, paragraphs: m.paragraphs }) });
  toggle(); await new Promise((r) => setTimeout(r, 300));
  assert.ok(sent.filter((m) => m.action === 'rewrite').length > 1);
  assert.equal(d.getElementById('a').textContent, text);
});

test('a failed rewrite leaves the text alone and tells the reader', async () => {
  const { d, toggle } = load(`<p id=a>${LONG}</p>`, { reply: () => ({ ok: false, error: 'Sign in' }) });
  toggle(); await tick();
  assert.equal(d.getElementById('a').textContent, LONG);
  assert.match(d.getElementById('adaptai-widget-host').shadowRoot.getElementById('status').textContent, /not rewritten. Sign in/);
});

test('text from a page with a password form is never sent', async () => {
  const { d, sent, toggle } = load(`<p id=a>${LONG}</p><input type=password>`, { reply: () => ({ ok: true, paragraphs: ['x'] }) });
  toggle(); await tick();
  assert.deepEqual(sent, []);
  assert.equal(d.getElementById('a').textContent, LONG);
});

test('a website cannot reach into the toolbar', async () => {
  const { d, toggle } = load('<p>x</p>', { webdriver: false, reply: () => ({ ok: true }) });
  toggle(); await tick();
  assert.equal(d.getElementById('adaptai-widget-host').shadowRoot, null);
});

test('a password shown as text, a card field, and a sign-in frame also keep the text here', async () => {
  for (const field of ['<input autocomplete="new-password">', '<input autocomplete="section-a cc-number">', '<iframe></iframe>']) {
    const { sent, toggle } = load(`<p>${LONG}</p>${field}`, { reply: (m) => ({ ok: true, private: m.action === 'check_frames', paragraphs: ['x'] }) });
    toggle(); await tick();
    assert.ok(!sent.some((m) => m.action === 'rewrite'), field);
  }
});
