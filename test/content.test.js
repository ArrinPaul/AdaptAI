const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ext = path.join(__dirname, '..', 'extension');
const read = (f) => fs.readFileSync(path.join(ext, f), 'utf8');

// Fresh page with the real core.js + content.js loaded and a stub chrome API.
function load(html) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only', url: 'https://example.com/' });
  const w = dom.window;
  // jsdom has no innerText; the extension relies on it.
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent; }, set(v) { this.textContent = v; }, configurable: true,
  });
  const sent = [];
  w.chrome = {
    runtime: { id: 'x', lastError: null, sendMessage: (m, cb) => { sent.push(m); cb && cb(undefined); }, onMessage: { addListener() {} } },
    storage: { local: { get: (_k, cb) => cb({}), set() {} } },
  };
  w.eval(read('lib/core.js'));
  w.eval(read('content.js'));
  return { w, sent };
}

const P1 = 'This is the first paragraph with enough text.';
const P2 = 'Second paragraph, which is also long enough to count.';
const LINKED = 'A paragraph that has <a href="/x">a link</a> inside it for sure.';

test('adapt rewrites plain paragraphs and restore brings the original back', () => {
  const { w } = load(`<p id=a>${P1}</p><p id=b>${P2}</p>`);
  w.runFullTransformation({ cssUpdates: { '--adapt-font-scale': '1.4' }, simplifiedText: ['New one. Fine.', 'New two. Fine.'] });
  assert.equal(w.document.getElementById('a').textContent, 'New one. Fine.');
  assert.equal(w.document.documentElement.getAttribute('data-adaptai-transformed'), 'true');
  w.runFullTransformation({}); // second call toggles back
  assert.equal(w.document.getElementById('a').textContent, P1);
  assert.equal(w.document.getElementById('b').textContent, P2);
  assert.equal(w.document.documentElement.hasAttribute('data-adaptai-transformed'), false);
});

test('paragraphs with links are left alone so links survive', () => {
  const { w } = load(`<p id=a>${LINKED}</p>`);
  w.runFullTransformation({ simplifiedText: ['Replaced text that is long enough.'] });
  assert.ok(w.document.querySelector('#a a'), 'link must still exist');
});

test('restore puts text back in the right paragraph even if rewrites are short', () => {
  const { w } = load(`<p id=a>${P1}</p><p id=b>${P2}</p>`);
  w.runFullTransformation({ simplifiedText: ['Short.', 'Also short.'] });
  w.runFullTransformation({});
  assert.equal(w.document.getElementById('a').textContent, P1);
  assert.equal(w.document.getElementById('b').textContent, P2);
});

test('unsafe CSS from the AI is not applied', () => {
  const { w } = load(`<p>${P1}</p>`);
  w.applyCssTransformations({ '--adapt-bg-color': 'url(http://evil)', '--evil': '1', '--adapt-font-scale': '1.4' });
  const s = w.document.documentElement.style;
  assert.equal(s.getPropertyValue('--adapt-bg-color'), '');
  assert.equal(s.getPropertyValue('--evil'), '');
  assert.equal(s.getPropertyValue('--adapt-font-scale'), '1.4');
});

test('scrape only reads the first 15 paragraphs and ignores extension UI', () => {
  const many = Array.from({ length: 20 }, (_, i) => `<p>Paragraph number ${i} has plenty of text.</p>`).join('');
  const { w } = load(many + `<div id="adaptai-assistant-overlay"><p>Hidden assistant text is long enough.</p></div>`);
  const data = JSON.parse(w.scrapePageDOM());
  assert.equal(data.paragraphs.length, 15);
  assert.ok(!data.paragraphs.some((t) => t.includes('assistant')));
});

test('assistant sends assistant_query, not process_with_ai', () => {
  const { w, sent } = load(`<p>${P1}</p>`);
  w.injectAiAssistantPanel();
  w.submitAssistantQuery('What is this?');
  assert.equal(sent.at(-1).action, 'assistant_query');
  assert.equal(sent.at(-1).question, 'What is this?');
});
