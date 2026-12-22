const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { UI_LANGUAGES, ROWS, translator } = require('../extension/lib/strings.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const known = new Set(ROWS.map((r) => r[0]));

test('every row has every language, no duplicates, and keeps its {0} places', () => {
  assert.equal(known.size, ROWS.length, 'duplicate rows');
  for (const row of ROWS) {
    assert.equal(row.length, Object.keys(UI_LANGUAGES).length, row[0]);
    const places = (s) => (s.match(/\{\d\}/g) || []).sort().join();
    for (const text of row) { assert.ok(text.trim(), row[0]); assert.equal(places(text), places(row[0]), row[0]); }
  }
});

// Finds English text in the pages and scripts that nobody translated.
test('all visible text has a translation', () => {
  const missing = new Set();
  const check = (text) => {
    const s = text.replace(/\s+/g, ' ').trim();
    if (/\p{L}{2}/u.test(s) && !known.has(s) && !['Aa', 'English', 'https://'].includes(s)) missing.add(s);
  };
  const checkHtml = (html) => {
    const { document: d, NodeFilter } = new JSDOM(html).window;
    d.querySelectorAll('script, style, .wordmark').forEach((el) => el.remove());
    const walk = d.createTreeWalker(d, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) check(walk.currentNode.data);
    d.querySelectorAll('[aria-label]').forEach((el) => check(el.getAttribute('aria-label')));
  };
  for (const page of ['popup/popup', 'onboarding/onboarding', 'profile/profile', 'pdf/reader']) checkHtml(read(`extension/${page}.html`));
  for (const file of ['content.js', 'ui/shared.js', 'popup/popup.js', 'onboarding/onboarding.js', 'profile/profile.js', 'pdf/reader.js']) {
    const code = read(`extension/${file}`);
    for (const [, text] of code.matchAll(/\b(?:t|say)\('((?:[^'\\]|\\.)*)'/g)) check(text);
    for (const [, html] of code.matchAll(/innerHTML = `([\s\S]*?)`;/g)) checkHtml(html.replace(/\$\{THEMES[\s\S]*?join\(''\)\}/, '').replace(/\$\{[^}]*\}/g, ''));
  }
  for (const [, text] of read('server/index.js').matchAll(/fail\((?:401|403|409|429|502|503), '([^']+)'/g)) check(text);
  assert.deepEqual([...missing], ['AdaptAI'].filter((x) => missing.has(x)));
});

test('translator falls back to English and fills in values', () => {
  const t = translator('hi');
  assert.equal(t('Next'), 'आगे');
  assert.equal(t('not a known text'), 'not a known text');
  assert.equal(translator('en')('Reading page {0} of {1}', 2, 9), 'Reading page 2 of 9');
});
