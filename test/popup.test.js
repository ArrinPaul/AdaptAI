const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ext = path.join(__dirname, '..', 'extension', 'popup');

function load(store = {}) {
  const html = fs.readFileSync(path.join(ext, 'popup.html'), 'utf8').replace(/<script[^>]*src[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://x.test/' });
  const w = dom.window;
  const sent = [];
  w.chrome = {
    runtime: { lastError: null, getURL: (p) => 'chrome-extension://id/' + p, sendMessage: (m, cb) => { sent.push(m); cb && cb({ status: 'error', message: 'Bad creds' }); } },
    storage: { local: { get: (_k, cb) => cb(store), set: (_v, cb) => cb && cb() } },
    tabs: { query: () => {}, create: () => {}, sendMessage: () => {} },
  };
  w.eval(fs.readFileSync(path.join(ext, 'popup.js'), 'utf8'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return { w, sent };
}

test('signed-out popup shows the form; short password is rejected locally', () => {
  const { w, sent } = load();
  assert.equal(w.document.getElementById('auth-signed-out').hidden, false);
  w.document.getElementById('auth-email').value = 'a@b.co';
  w.document.getElementById('auth-password').value = 'short';
  w.document.getElementById('auth-login').click();
  assert.equal(sent.length, 0);
  assert.match(w.document.getElementById('auth-msg').textContent, /8\+/);
});

test('login sends auth_login and shows the server error', () => {
  const { w, sent } = load();
  w.document.getElementById('auth-email').value = 'a@b.co';
  w.document.getElementById('auth-password').value = 'password1';
  w.document.getElementById('auth-login').click();
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), { action: 'auth_login', email: 'a@b.co', password: 'password1' });
  assert.equal(w.document.getElementById('auth-msg').textContent, 'Bad creds');
});

test('signed-in popup hides the form and shows the email', () => {
  const { w } = load({ authToken: 't', authEmail: 'me@x.co' });
  assert.equal(w.document.getElementById('auth-signed-in').hidden, false);
  assert.equal(w.document.getElementById('auth-signed-out').hidden, true);
  assert.match(w.document.getElementById('auth-who').textContent, /me@x\.co/);
});
