// Loads the real extension in Chromium, with the real backend and a fake AI provider.
// Run: npm run test:e2e   (needs: npx playwright-core install chromium)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { createApp } = require('../server/index.js');

const EXT = path.join(__dirname, '..', 'extension');
const SHOTS = process.env.SHOTS; // optional folder for screenshots
const FIRST = 'The committee, which met on Tuesday, approved the budget; the vote was unanimous.';
const PAGE = `<!doctype html><title>Article</title><body style="background:#fff;color:#222"><main><h1>Council news</h1>
<i id="icon" style="display:block;width:16px;height:16px;background:#222;mask-image:linear-gradient(#000,#000)"></i>
<p id="plain" style="line-height:18px">${FIRST}</p>
<p id="linked">The <a id="link" href="/report">annual report</a> was published in the spring by the finance office.</p>
<div style="background:#fff"><table style="background:linear-gradient(#fff,#eee);color:#333"><tr><td>Opening hours</td></tr></table><span style="color:#444">Closed on Sunday</span></div>
<button id="b" style="padding:0">Go</button></main></body>`;

// Lowest text contrast ratio on the page, measured against the background really painted behind the text.
const worstContrast = (page) => page.evaluate(() => {
  const rgba = (s) => (s.match(/[\d.]+/g) || []).map(Number);
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  let worst = { ratio: 99 };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    if (!walk.currentNode.textContent.trim() || el.closest('script, style, noscript, svg') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    let b = el;
    while (b && (rgba(getComputedStyle(b).backgroundColor)[3] ?? 1) === 0 && !getComputedStyle(b).backgroundImage.includes('gradient')) b = b.parentElement;
    const bg = b && getComputedStyle(b).backgroundImage.includes('gradient') ? [255, 255, 255] : rgba(b ? getComputedStyle(b).backgroundColor : '255 255 255').slice(0, 3);
    const [x, y] = [lum(rgba(getComputedStyle(el).color).slice(0, 3)), lum(bg)].sort((p, q) => q - p);
    const ratio = (x + 0.05) / (y + 0.05);
    if (ratio < worst.ratio) worst = { ratio, text: walk.currentNode.textContent.trim().slice(0, 40), tag: el.tagName };
  }
  return worst;
});

let ctx, sw, id, site, api, base, aiCalls = 0;

const setStore = (v) => sw.evaluate((x) => chrome.storage.local.set(x), v);
const getStore = (k) => sw.evaluate((x) => chrome.storage.local.get(x), k);
const profile = (p = {}) => ({ personaName: 'T', visual: {}, cognitive: {}, motor: {}, ...p });
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const adapted = (page, on = true) => page.waitForFunction(
  (v) => document.documentElement.hasAttribute('data-adaptai') === v, on, { timeout: 5000 });

// Same message the keyboard shortcut sends.
const adapt = (page) => page.bringToFront().then(() => sw.evaluate(async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await chrome.tabs.sendMessage(tab.id, { action: 'toggle_adapt' }).catch(() => {});
}));
async function open(url = base) {
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(url);
  return page;
}

test.before(async () => {
  site = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(PAGE); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${site.address().port}/`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptai-'));
  const fetchImpl = async (_u, opt) => {
    aiCalls++;
    const sent = opt.body;
    const text = sent.includes('Question:') ? 'It is about the budget.'
      : JSON.stringify({ paragraphs: ['The committee approved the budget.', 'The finance office published the annual report in spring.'] });
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) };
  };
  api = createApp({ env: { TOKEN_SECRET: 'e2e-secret-1234567890', GEMINI_API_KEY: 'x' }, usersFile: path.join(dir, 'users.db'), fetchImpl });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));

  ctx = await chromium.launchPersistentContext(path.join(dir, 'profile'), {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  ctx.setDefaultTimeout(5000);
  sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  id = new URL(sw.url()).host;
  await setStore({ backendUrl: `http://127.0.0.1:${api.address().port}` });
});
test.after(async () => { await ctx?.close(); site?.close(); api?.close(); api?.closeAllConnections?.(); });

test('shortcuts: the browser accepted both, and pages that cannot change say so', async () => {
  const keys = Object.fromEntries((await sw.evaluate(() => chrome.commands.getAll())).map((c) => [c.name, c.shortcut]));
  assert.equal(keys.trigger_adaptation, 'Alt+A');
  assert.equal(keys.activate_ai_assistant, 'Ctrl+Shift+U');

  await setStore({ userProfile: profile({ visual: { highContrast: true } }), autoAdapt: false });
  const page = await open();
  const press = (command) => sw.evaluate(async (c) => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); await runCommand(c, t); return chrome.action.getBadgeText({ tabId: t.id }); }, command);
  await page.bringToFront();
  await press('trigger_adaptation'); await adapted(page);
  await press('trigger_adaptation'); await adapted(page, false);
  await setStore({ extensionEnabled: false });
  assert.equal(await press('trigger_adaptation'), 'Off', 'the icon must say why nothing happened');
  await setStore({ extensionEnabled: true });
  await page.goto('chrome://version');
  assert.equal(await press('trigger_adaptation'), '!');
  await page.close();
});

test('setup: answers survive a reload, are saved, and running it again keeps them', async () => {
  await sw.evaluate(() => chrome.storage.local.remove(['userProfile', 'autoAdapt']));
  const page = await open(`chrome-extension://${id}/onboarding/onboarding.html`);
  const next = () => page.locator('.step:not([hidden]) .btn-main').click();
  await shot(page, 'setup-1');
  await page.locator('label', { has: page.locator('[value="1.6"]') }).click();
  assert.equal(await page.evaluate(() => document.querySelector('.s1').getBoundingClientRect().height > 0 && getComputedStyle(document.body).zoom), '1.6', 'setup itself grows');
  await page.locator('label', { has: page.locator('[name=contrast][value=high]') }).click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(9, 9, 11)', 'setup itself changes colour');
  await shot(page, 'setup-1-chosen');
  await page.locator('label', { has: page.locator('[name=contrast][value=page]') }).click();
  await next();
  await page.locator('label', { has: page.locator('[value=simplified]') }).click();
  await page.reload();
  assert.equal(await page.locator('#step-2 [value=simplified]').isChecked(), true);
  await shot(page, 'setup-2');
  await next();
  for (let i = 0; i < 3; i++) { await page.waitForTimeout(1250); await page.click('#motor-target-btn', { force: true }); }
  await next();
  await shot(page, 'setup-4');
  assert.equal(await page.locator('[name=targets]').isChecked(), true, 'slow clicks suggest larger buttons');
  await page.goBack(); assert.equal(await page.locator('#step-3').isVisible(), true, 'the browser Back button works');
  await page.goForward();
  await next();
  await page.locator('#step-5').waitFor();
  await page.locator('#account #auth-signup').waitFor(); // offered because plain language was chosen
  await page.getByText('Alt+A').waitFor();
  await shot(page, 'setup-5');
  const s = await getStore(['userProfile', 'autoAdapt']);
  assert.deepEqual([s.userProfile.visual.fontScale, s.userProfile.cognitive.simplifyText, s.userProfile.motor.targetExpansion, s.autoAdapt], [1.6, true, true, true]);

  const first = await open();
  await first.locator('#tip').waitFor();
  await shot(first, 'first-page');
  assert.ok((await first.locator('#adapt-btn').boundingBox()).height > 50, 'the toolbar grows with the text');
  await first.locator('#tip-close').click();
  await first.reload(); await first.locator('#adapt-btn').waitFor();
  assert.equal(await first.locator('#tip').isVisible(), false, 'the tip shows once');
  await first.close();

  await page.goto(`chrome-extension://${id}/profile/profile.html`);
  await page.locator('#font-scale').fill('2');
  await page.getByText('Saved', { exact: true }).waitFor();
  await shot(page, 'settings');
  await page.goto(`chrome-extension://${id}/onboarding/onboarding.html`);
  assert.equal(await page.locator('[value="1.6"]').isChecked(), true);
  await page.goto(`chrome-extension://${id}/onboarding/onboarding.html#4`); await page.reload();
  await next(); await page.locator('#step-5').waitFor();
  assert.equal((await getStore('userProfile')).userProfile.visual.fontScale, 2, 'fine-tuned size is kept');
  await page.close();
});

test('automatic: styles every site at once, never sends text, respects Restore and per-site off', async () => {
  await setStore({ userProfile: profile({ visual: { highContrast: true, fontScale: 1.5 }, cognitive: { simplifyText: true } }), autoAdapt: true, skipSites: [] });
  const before = aiCalls;
  const page = await open(); await adapted(page);
  await page.locator('#adapt-btn', { hasText: 'Restore' }).waitFor();
  assert.ok((await worstContrast(page)).ratio >= 7);
  await page.waitForTimeout(200);
  assert.equal(aiCalls, before, 'automatic adapting must not call the AI');
  assert.equal(await page.locator('#plain-btn').isVisible(), true);
  await shot(page, 'auto');

  // A menu that turns white when its class changes must not become unreadable.
  await page.evaluate(() => { document.head.insertAdjacentHTML('beforeend', '<style>.open{background:#fff}</style>'); document.getElementById('plain').className = 'open'; });
  await page.waitForTimeout(350);
  assert.ok((await worstContrast(page)).ratio >= 7);

  await page.locator('#adapt-btn').click(); await adapted(page, false);
  await setStore({ userProfile: profile({ visual: { fontScale: 1.2 } }) });
  await page.waitForTimeout(150); await adapted(page, false); // Restore holds while settings change elsewhere

  await setStore({ skipSites: ['127.0.0.1'] });
  await page.reload(); await page.locator('#adapt-btn', { hasText: 'Adapt' }).waitFor(); await adapted(page, false);
  await setStore({ skipSites: [] }); await adapted(page); // turned back on: no reload needed
  await setStore({ autoAdapt: false }); await adapted(page, false);
  await page.close();
});

test('popup: create an account through the real backend, sign out, sign in', async () => {
  const page = await open(`chrome-extension://${id}/popup/popup.html`);
  await page.setViewportSize({ width: 360, height: 600 });
  await shot(page, 'popup-out');
  await page.fill('#auth-email', 'reader@example.com');
  await page.fill('#auth-password', 'password1');
  await page.click('#auth-signup');
  await page.waitForSelector('#auth-signed-in:not([hidden])');
  await shot(page, 'popup-in');
  assert.ok((await getStore('authToken')).authToken);
  await page.click('#auth-logout');
  await page.waitForSelector('#auth-signed-out:not([hidden])');
  await page.fill('#auth-email', 'reader@example.com');
  await page.fill('#auth-password', 'wrong-password');
  await page.click('#auth-login');
  await page.waitForFunction(() => /invalid|incorrect/i.test(document.getElementById('auth-msg').textContent));
  await page.fill('#auth-password', 'password1');
  await page.click('#auth-login');
  await page.waitForSelector('#auth-signed-in:not([hidden])');
  await page.close();
});

test('adapt rewrites text, keeps links, then restores at once without another AI call', async () => {
  await setStore({ extensionEnabled: true, userProfile: profile({ visual: { fontScale: 1.5 }, cognitive: { simplifyText: true } }) });
  const page = await open();
  await adapt(page); await adapted(page);
  await page.waitForFunction((t) => document.getElementById('plain').textContent !== t, FIRST);
  assert.equal(await page.textContent('#plain'), 'The committee approved the budget.');
  assert.equal(await page.textContent('#linked'), 'The finance office published the annual report in spring.');
  assert.equal(await page.getAttribute('#linked a', 'href'), '/report', 'the link must survive the rewrite');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('plain')).fontSize), '24px');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('plain')).lineHeight), '36px', 'enlarged lines must not overlap');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(255, 255, 255)', 'larger text must not force dark mode');
  await shot(page, 'adapted');
  const before = aiCalls;
  await adapt(page); await adapted(page, false);
  assert.equal(await page.textContent('#plain'), FIRST);
  assert.equal(await page.evaluate(() => document.getElementById('linked').firstElementChild.id), 'link');
  assert.equal(aiCalls, before);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('high contrast, dyslexia font and larger targets all take effect', async () => {
  await setStore({ userProfile: profile({ visual: { highContrast: true }, cognitive: { dyslexicFont: true }, motor: { targetExpansion: true } }) });
  const page = await open();
  await adapt(page); await adapted(page);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(9, 9, 11)');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('icon')).backgroundColor), 'rgb(244, 244, 245)', 'mask icons must stay visible');
  assert.ok(await page.evaluate(async () => (await document.fonts.load('16px OpenDyslexic')).length > 0), 'font must really load');
  assert.ok((await page.locator('#b').boundingBox()).height >= 44);
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend', '<div style="background:#fff;color:#555">Added later</div>'));
  await page.waitForTimeout(50);
  const worst = await worstContrast(page);
  assert.ok(worst.ratio >= 7, `unreadable text: ${JSON.stringify(worst)}`);
  await shot(page, 'high-contrast');
  await adapt(page); await adapted(page, false);
  assert.equal(await page.locator('[data-adaptai-bg]').count(), 0, 'restore leaves nothing behind');
  await page.close();
});

test('toolbar and settings survive a page that rebuilds itself', async () => {
  const page = await open();
  await adapt(page); await adapted(page);
  await page.evaluate(() => { const copy = document.documentElement.cloneNode(true); copy.removeAttribute('data-adaptai'); copy.removeAttribute('style'); copy.querySelector('#adaptai-widget-host').remove(); document.documentElement.replaceWith(copy); });
  await adapted(page);
  await page.locator('#adapt-btn').click();
  await adapted(page, false);
  await page.close();
});

test('assistant answers from the page and does not restyle it', async () => {
  const page = await open();
  await page.locator('#assistant-btn').click();
  await page.locator('#adaptai-assistant-input').fill('What is this about?');
  await shot(page, 'assistant-open');
  await page.locator('#adaptai-assistant-send').click();
  await page.getByText('It is about the budget.').waitFor({ timeout: 5000 });
  await shot(page, 'assistant');
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-adaptai')), false);
  await page.keyboard.press('Escape');
  await page.locator('#adaptai-assistant-input').waitFor({ state: 'hidden' });
  await page.close();
});

test('popup explains when the browser blocks changes to a page', async () => {
  const popup = await open(`chrome-extension://${id}/popup/popup.html`);
  // the active tab is this extension page, which cannot be changed
  await popup.getByText('does not let extensions change this page').waitFor();
  await popup.close();
});

test('signed out: settings still apply, text is untouched, and the reader is told why', async () => {
  await sw.evaluate(() => chrome.storage.local.remove(['authToken', 'authEmail']));
  await setStore({ userProfile: profile({ cognitive: { simplifyText: true } }) });
  const page = await open();
  await adapt(page); await adapted(page);
  await page.getByText('Text not rewritten. Sign in').waitFor();
  assert.equal(await page.textContent('#plain'), FIRST);
  await page.close();
});

test('switching the extension off removes the toolbar and restores the page', async () => {
  const page = await open();
  await adapt(page); await adapted(page);
  await setStore({ extensionEnabled: false });
  await page.locator('#adaptai-widget-host').waitFor({ state: 'detached', timeout: 5000 });
  await adapted(page, false);
  await setStore({ extensionEnabled: true });
  await page.locator('#adaptai-widget-host').waitFor({ state: 'attached', timeout: 5000 });
  await page.close();
});

test('tabs that were open before AdaptAI was installed or updated get a working copy', async () => {
  const late = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'adaptai-')), {
    channel: 'chromium', headless: true, args: ['--enable-unsafe-extension-debugging'], ignoreDefaultArgs: ['--disable-extensions'],
  });
  try {
    const page = late.pages()[0] || await late.newPage();
    await page.goto(base);
    assert.equal(await page.locator('#adapt-btn').count(), 0);
    const cdp = await late.browser().newBrowserCDPSession();
    for (const step of ['install', 'update']) {
      await page.evaluate(() => document.getElementById('adaptai-widget-host')?.setAttribute('data-old', ''));
      await cdp.send('Extensions.loadUnpacked', { path: EXT });
      await page.locator('#adaptai-widget-host:not([data-old]) #adapt-btn').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#adapt-btn').count(), 1, step);
      await page.locator('#adapt-btn').click(); await adapted(page);
      await page.locator('#adapt-btn').click(); await adapted(page, false);
    }
  } finally { await late.close(); }
});
