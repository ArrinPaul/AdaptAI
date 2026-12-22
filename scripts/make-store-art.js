// Draws the extension icons and the Chrome Web Store pictures. Run: node scripts/make-store-art.js
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.join(__dirname, '..');
const font = (w) => `data:font/woff2;base64,${fs.readFileSync(path.join(root, `extension/fonts/atkinson-${w}.woff2`)).toString('base64')}`;
const css = `@font-face{font-family:A;font-weight:700;src:url(${font(700)})}@font-face{font-family:A;font-weight:400;src:url(${font(400)})}*{margin:0;box-sizing:border-box}body{font-family:A;color:#172033}`;

// A dark A on highlighter yellow. Heavy and plain, so it still reads at 16 pixels.
const icon = (px) => `<style>${css}body{background:transparent}</style><svg width="${px}" height="${px}" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#ffe16b"/><path d="M52 20h24l36 88H88l-7-19H47l-7 19H16zM64 42 53 72h22z" fill="#172033" fill-rule="evenodd"/></svg>`;

(async () => {
  const browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage();
  for (const px of [16, 32, 48, 128]) {
    await page.setViewportSize({ width: px, height: px });
    await page.setContent(icon(px));
    await page.screenshot({ path: path.join(root, `extension/icons/${px}.png`), omitBackground: true });
  }
  await page.setViewportSize({ width: 660, height: 160 });
  await page.setContent(`<style>${css}div{display:flex;gap:24px;align-items:center;padding:16px;background:#fff}</style><div>${[128, 48, 32, 16].map((p) => icon(p).replace(/<style>.*<\/style>/, '')).join('')}</div>`);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await page.setViewportSize({ width: 440, height: 280 });
  await page.setContent(`<style>${css}body{width:440px;height:280px;background:#172033;color:#fff;display:grid;align-content:center;gap:20px;padding:36px}h1{font-size:34px;line-height:1.15}</style><div>${icon(56).replace(/<style>.*<\/style>/, '')}</div><h1>Make any web page easier to read</h1>`);
  await page.screenshot({ path: path.join(root, 'store/promo-440x280.png') });
  await browser.close();

  // Real screenshots of the real extension, on an article of our own. The AI text is an example.
  const ext = path.join(root, 'extension');
  const plain = ['More and more public libraries now lend other things as well as books. You can borrow power tools, kitchen equipment and garden tools.', 'Supporters say this saves people money on things they rarely use. It is also better for the environment, because fewer items are made and thrown away.', 'You usually sign a form before your first loan. You must bring items back in good condition within seven days.', 'Librarians say spring is the busiest time, when many people work on their homes and gardens.', 'Several councils plan to lend musical instruments next year, if they have the space and money.'];
  const api = require('node:http').createServer((q, r) => {
    r.setHeader('Access-Control-Allow-Origin', q.headers.origin || '*'); r.setHeader('Access-Control-Allow-Headers', '*');
    r.end(JSON.stringify(q.url === '/ai/rewrite' ? { paragraphs: plain } : { text: 'A form you sign to say you will not blame the library if you get hurt.\nExample: We signed a waiver before the climbing class.' }));
  });
  const site = require('node:http').createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(fs.readFileSync(path.join(root, 'store/article.html'))); });
  await Promise.all([api, site].map((s) => new Promise((done) => s.listen(0, '127.0.0.1', done))));
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'adaptai-')), {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 }, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const set = (v) => sw.evaluate((x) => chrome.storage.local.set(x), v);
  const profile = (visual, rest = {}) => ({ visual, cognitive: {}, motor: {}, ...rest });
  await set({ authToken: 'x', authEmail: 'you@example.com', authVerified: true, backendUrl: `http://127.0.0.1:${api.address().port}`, language: 'en' });
  const shoot = async (name, userProfile, act, url = `http://127.0.0.1:${site.address().port}/`) => {
    await set({ userProfile, autoAdapt: true });
    const p = await ctx.newPage();
    await p.goto(url);
    if (act) await act(p);
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(root, `store/${name}.png`) });
    await p.close();
  };
  const big = { theme: 'cream', fontScale: 1.4, lineHeight: 1.8 };
  await shoot('1-comfortable-text', profile(big, { cognitive: { dyslexicFont: true } }));
  await shoot('2-plain-language', profile({ theme: 'blue', fontScale: 1.3 }, { cognitive: { simplifyText: true } }), async (p) => { await p.locator('#plain-btn').click(); await p.getByText('Rewritten by AI').waitFor(); });
  await shoot('3-explain-a-word', profile({ theme: 'page', fontScale: 1.3 }), async (p) => {
    await p.evaluate(() => { const n = document.querySelectorAll('main p')[2].firstChild, i = n.data.indexOf('liability waiver'); getSelection().setBaseAndExtent(n, i, n, i + 16); });
    await p.locator('#explain-btn').click(); await p.getByText('A form you sign').waitFor();
  });
  await shoot('4-focus', profile({ theme: 'dark', fontScale: 1.4 }), async (p) => { await p.locator('#focus-btn').click(); await p.locator('main p').nth(1).hover(); await p.waitForTimeout(5200); });
  await shoot('5-settings', profile({ theme: 'green', fontScale: 1.1 }), null, `chrome-extension://${new URL(sw.url()).host}/profile/profile.html`);
  await ctx.close();
  for (const s of [api, site]) { s.close(); s.closeAllConnections(); }
})();
