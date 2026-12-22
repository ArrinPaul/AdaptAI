// The website in a real browser, served the way GitHub Pages does: /privacy gives privacy.html.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
let server, browser, base;

test.before(async () => {
  server = http.createServer((q, r) => {
    let file = path.join(ROOT, q.url.replace('/AdaptAI/', '/').split('?')[0]);
    if (q.url === '/AdaptAI/') file = path.join(ROOT, 'index.html');
    else if (!path.extname(file)) file += '.html';
    if (!fs.existsSync(file)) { r.statusCode = 404; r.end(); return; }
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
  for (const [name, slug, title] of [['Privacy', 'privacy', 'Privacy policy'], ['Terms', 'terms', 'Terms of use'], ['Cookies', 'cookies', 'Cookies']]) {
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
