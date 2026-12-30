// The website in a real browser, served the way GitHub Pages does: /privacy gives privacy.html.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
// Only the project's own files, by the address each one gets on GitHub Pages.
const files = new Map([['/AdaptAI/', path.join(ROOT, 'index.html')]]);
for (const name of execFileSync('git', ['ls-files'], { cwd: ROOT }).toString().split('\n').filter(Boolean)) {
  files.set(`/AdaptAI/${name}`, path.join(ROOT, name));
  if (/^[a-z]+\.html$/.test(name)) files.set(`/AdaptAI/${name.slice(0, -5)}`, path.join(ROOT, name));
}
let server, browser, base;

test.before(async () => {
  server = http.createServer((q, r) => {
    const file = files.get(q.url.split('?')[0]);
    if (!file) { r.statusCode = 404; r.end(); return; }
    r.setHeader('Content-Type', TYPES[path.extname(file)] || 'text/plain');
    r.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/AdaptAI/`;
  browser = await chromium.launch({ channel: 'chromium' });
});
test.after(async () => { await browser?.close(); server?.close(); server?.closeAllConnections(); });

test('policies open as pop-ups with their own address, and close in every usual way', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  const dialog = page.locator('#policy');
  const link = (name) => page.locator('footer').getByRole('link', { name });
  const closed = async () => { await dialog.waitFor({ state: 'hidden' }); await page.waitForURL(base); };
  for (const [name, slug, title] of [['Privacy', 'privacy', 'Privacy policy'], ['Terms', 'terms', 'Terms of use'], ['Cookies', 'cookies', 'No cookies']]) {
    await link(name).click();
    await dialog.getByRole('heading', { level: 1, name: title }).waitFor();
    await page.waitForURL(base + slug);
    if (slug === 'privacy' && process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'policy.png') });
    if (slug === 'privacy') await page.getByRole('button', { name: 'Close' }).click();
    if (slug === 'terms') await page.keyboard.press('Escape');
    if (slug === 'cookies') await page.goBack();
    await closed();
  }
  // From one policy to another, then the dimmed area.
  await link('Cookies').click();
  await dialog.getByRole('link', { name: 'privacy policy' }).click();
  await dialog.getByRole('heading', { level: 1, name: 'Privacy policy' }).waitFor();
  await page.mouse.click(10, 10);
  await closed();
  // A shared or reloaded address is a full page.
  await link('Terms').click(); await page.waitForURL(`${base}terms`);
  await page.reload();
  assert.equal(await page.locator('#policy').count(), 0);
  await page.getByRole('heading', { level: 1, name: 'Terms of use' }).waitFor();
  assert.deepEqual(errors, []);
  await page.close();
});

test('the pop-up fits a phone', async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  await page.goto(base);
  await page.locator('footer').getByRole('link', { name: 'Privacy' }).click();
  await page.locator('#policy h1').waitFor();
  const box = await page.locator('#policy').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 375 && box.y >= 0 && box.y + box.height <= 667, JSON.stringify(box));
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'policy-phone.png') });
  await page.close();
});

test('coloured bands reach both edges of a wide screen, and Listen marks its sentence in every colour choice', async () => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1000 } });
  await page.goto(base);
  const short = await page.evaluate(() => [...document.querySelectorAll('.in')]
    .filter((el) => el.getBoundingClientRect().left !== 0 || el.getBoundingClientRect().right !== document.documentElement.clientWidth)
    .map((el) => el.className));
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'wide.png'), fullPage: true });
  const same = await page.evaluate(() => ['page', 'cream', 'dark'].filter((theme) => {
    document.documentElement.dataset.theme = theme;
    const [all, on] = ['.speech', '.speech .on'].map((s) => getComputedStyle(document.querySelector(s)));
    return all.color === on.color && all.textDecorationLine === on.textDecorationLine;
  }));
  if (process.env.SHOTS) for (const theme of ['cream', 'dark']) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.locator('.aloud').screenshot({ path: path.join(process.env.SHOTS, `listen-${theme}.png`) });
  }
  assert.deepEqual({ short, same }, { short: [], same: [] });
  await page.close();
});
