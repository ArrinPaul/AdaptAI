const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const dir = path.join(__dirname, '..', 'extension', 'profile');

test('profile page fills meters and renders recommendations as text, not HTML', () => {
  const html = fs.readFileSync(path.join(dir, 'profile.html'), 'utf8').replace(/<script[^>]*src[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://x.test/' });
  const w = dom.window;
  w.localStorage.setItem('userProfile', JSON.stringify({
    diagnosticScores: { visualScore: '70 / 100', cognitiveScore: '40 / 100', motorScore: '100 / 100' },
    personalizationRecommendations: [{ type: 'visual', instruction: '<img src=x onerror=alert(1)>' }],
  }));
  w.eval(fs.readFileSync(path.join(dir, 'profile-page.js'), 'utf8'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  assert.equal(w.document.getElementById('meter-visual').style.width, '70%');
  assert.equal(w.document.getElementById('meter-cognitive').style.width, '40%');
  assert.equal(w.document.getElementById('meter-motor').style.width, '100%');
  const li = w.document.querySelector('#recommendations-list li');
  assert.equal(li.querySelector('img'), null);
  assert.match(li.textContent, /<img src=x/);
});
