const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ext = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));

test('manifest is MV3', () => assert.equal(manifest.manifest_version, 3));

test('every file the manifest references exists', () => {
  const files = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    ...manifest.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])]),
    ...(manifest.web_accessible_resources || []).flatMap((r) => r.resources),
  ].filter(Boolean);
  for (const f of files) assert.ok(fs.existsSync(path.join(ext, f)), `missing ${f}`);
});

test('no real-looking API keys are tracked', () => {
  const { execFileSync } = require('node:child_process');
  const tracked = execFileSync('git', ['ls-files'], { cwd: path.join(ext, '..') }).toString().split('\n').filter(Boolean);
  const re = /(gsk_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|AQ\.[A-Za-z0-9_-]{30,})/;
  for (const f of tracked) {
    if (!/\.(js|json|html|md|yml|example)$/.test(f) && !f.startsWith('.env')) continue;
    assert.ok(!re.test(fs.readFileSync(path.join(ext, '..', f), 'utf8')), `key-like string in ${f}`);
  }
});

test('extension pages have no inline scripts (blocked by the default MV3 CSP)', () => {
  const pages = ['popup/popup.html', 'profile/profile.html', 'onboarding/onboarding.html'];
  for (const f of pages) {
    const html = fs.readFileSync(path.join(ext, f), 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), `inline <script> in ${f}`);
    assert.ok(!/\son(click|load|change|submit)=/i.test(html), `inline event handler in ${f}`);
  }
});
