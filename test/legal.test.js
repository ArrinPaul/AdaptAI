const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../scripts/make-legal-pages.js');
const { TERMS_VERSION } = require('../extension/lib/core.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r/g, '');

test('the web pages match the policy documents (run scripts/make-legal-pages.js)', () => {
  for (const [file, html] of build()) assert.equal(read(file), html.replace(/\r/g, ''), file);
});

test('people accept the terms that are really published', () => {
  const written = new Date(`${TERMS_VERSION}T00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  assert.match(read('TERMS.md'), new RegExp(`Last updated ${written}`));
  assert.match(read('server/index.js'), new RegExp(`TERMS_VERSION = '${TERMS_VERSION}'`));
});

// The cookies page says so. If this fails, that page and the consent rules need another look.
test('the website sets no cookies, stores nothing and loads nothing from elsewhere', () => {
  for (const file of ['index.html', 'privacy.html', 'terms.html', 'cookies.html']) {
    const html = read(file);
    assert.doesNotMatch(html, /document\.cookie|localStorage|sessionStorage|indexedDB/, file);
    assert.doesNotMatch(html.replace(/<link rel="canonical"[^>]*>/, ''), /<(script|link|img|iframe)[^>]+(src|href)="https?:/, file);
    assert.doesNotMatch(html, /href="[^"]*\.html"/, `${file}: link to the short address, like /privacy`);
  }
});
