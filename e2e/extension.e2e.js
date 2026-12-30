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
const google = require('../test/fixtures/google.js');

const EXT = path.join(__dirname, '..', 'extension');
const SHOTS = process.env.SHOTS; // optional folder for screenshots
const FIRST = 'The committee, which met on Tuesday, approved the budget; the vote was unanimous.';
const PAGE = `<!doctype html><title>Article</title><body style="background:#fff;color:#222"><main><h1>Council news</h1>
<i id="icon" style="display:block;width:16px;height:16px;background:#222;mask-image:linear-gradient(#000,#000)"></i>
<p id="plain" style="line-height:18px">${FIRST}</p>
<p id="linked">The <a id="link" href="/report">annual report</a> was published in the spring by the finance office.</p>
<div style="background:#fff"><table style="background:linear-gradient(#fff,#eee);color:#333"><tr><td>Opening hours</td></tr></table><span style="color:#444">Closed on Sunday</span></div>
<button id="b" style="padding:0">Go</button></main></body>`;

const para = (n) => `Paragraph ${n} talks about the library budget and the plans for spring, with enough words to be a real one.`;
const LONG_PAGE = `<!doctype html><html lang="en"><title>Long</title><body><nav id="menu"><a href="/">Home</a></nav><div id="wrap"><main><h1>The plan</h1>${Array.from({ length: 12 }, (_, i) => `<p id="p${i}">${para(i)}</p>`).join('')}</main><aside id="side">Related stories and adverts</aside></div></body></html>`;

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

const prompts = [];
let pdf = null;
let ctx, sw, id, site, api, base, aiCalls = 0;

const setStore = (v) => sw.evaluate((x) => chrome.storage.local.set(x), v);
const getStore = (k) => sw.evaluate((x) => chrome.storage.local.get(x), k);
const profile = (p = {}) => ({ personaName: 'T', visual: {}, cognitive: {}, motor: {}, ...p });
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const adapted = (page, on = true) => page.waitForFunction(
  (v) => document.documentElement.hasAttribute('data-adaptai') === v, on, { timeout: 5000 });

// Google's window, played by our test site. `closed` is a reader who closes it.
const playGoogle = (closed = false) => sw.evaluate(({ site, closed }) => {
  chrome.identity.launchWebAuthFlow = async ({ url }) => {
    if (closed) throw new Error('The user did not approve access.');
    const asked = new URL(url).searchParams;
    self.askedGoogle = Object.fromEntries(asked);
    return `${asked.get('redirect_uri')}#id_token=${await (await fetch(`${site}google?nonce=${asked.get('nonce')}`)).text()}`;
  };
}, { site: base, closed });
const signIn = async () => { await playGoogle(); await sw.evaluate(() => account({ step: 'google', adult: true, terms: self.AdaptCore.TERMS_VERSION })); };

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
  site = http.createServer((q, r) => {
    if (q.url === '/doc.pdf') { r.setHeader('Content-Type', 'application/pdf'); r.end(pdf); return; }
    if (q.url.startsWith('/google?')) { r.end(google.signIn('reader', { nonce: new URL(q.url, base).searchParams.get('nonce') })); return; }
    r.setHeader('Content-Type', 'text/html; charset=utf-8'); r.end(q.url === '/long' ? LONG_PAGE : PAGE);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${site.address().port}/`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptai-'));
  const fetchImpl = async (_u, opt) => {
    aiCalls++;
    const sent = opt.body;
    prompts.push(sent);
    const text = sent.includes('Word or phrase:') ? 'A plan for spending money.' : sent.includes('Question:') ? 'It is about the budget.'
      : JSON.stringify({ paragraphs: ['The committee approved the budget.', 'The finance office published the annual report in spring.'] });
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) };
  };
  api = createApp({ env: { TOKEN_SECRET: 'e2e-secret-1234567890', GEMINI_API_KEY: 'x', GOOGLE_CLIENT_ID: google.CLIENT_ID }, dataFile: path.join(dir, 'a.db'), fetchImpl: google.withGoogle(fetchImpl) });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));

  ctx = await chromium.launchPersistentContext(path.join(dir, 'profile'), {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  ctx.setDefaultTimeout(15000);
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
  await sw.evaluate(() => chrome.storage.local.remove(['userProfile', 'autoAdapt', 'termsAccepted']));
  const page = await open(`chrome-extension://${id}/onboarding/onboarding.html`);
  const next = () => page.locator('.step:not([hidden]) .btn-main').click();
  // The terms pop up first. Nothing is ticked for the reader, and setup waits until they accept.
  const welcome = page.locator('#welcome'), policy = page.locator('#policy');
  await welcome.waitFor();
  await shot(page, 'setup-welcome');
  assert.equal(await page.locator('#accept').isChecked(), false);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
  assert.equal(await welcome.isVisible(), true, 'Escape does not skip the terms');
  await welcome.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Tick the box to accept the terms and policies, then continue').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'accept');
  assert.equal((await getStore('termsAccepted')).termsAccepted, undefined);
  const inView = async (el, name) => {
    const box = await el.boundingBox(), view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, `${name} fits: ${JSON.stringify(box)}`);
  };
  await inView(welcome, 'the terms pop-up');
  for (const [name, title] of [['Terms', 'Terms of use'], ['Privacy policy', 'Privacy policy'], ['Cookies', 'No cookies']]) {
    await welcome.getByRole('button', { name }).click();
    await policy.getByRole('heading', { level: 1, name: title }).waitFor();
    await inView(policy, name);
    if (name === 'Terms') await shot(page, 'setup-policy');
    if (name === 'Cookies') { await policy.getByRole('link', { name: 'privacy policy' }).click(); await policy.getByRole('heading', { level: 1, name: 'Privacy policy' }).waitFor(); }
    if (name === 'Terms') await page.keyboard.press('Escape'); else await policy.getByRole('button', { name: 'Close' }).click();
    await policy.waitFor({ state: 'hidden' });
    assert.equal(await welcome.isVisible(), true, 'closing a policy goes back to the terms');
  }
  assert.equal(await page.locator('#accept').isChecked(), false, 'reading is not accepting');
  await page.locator('#accept').check();
  await welcome.getByRole('button', { name: 'Continue' }).click();
  await welcome.waitFor({ state: 'hidden' });
  await shot(page, 'setup-1');
  await page.locator('label', { has: page.locator('[value="1.6"]') }).click();
  assert.equal(await page.evaluate(() => document.querySelector('.s1').getBoundingClientRect().height > 0 && getComputedStyle(document.body).zoom), '1.6', 'setup itself grows');
  await page.locator('label', { has: page.locator('[name=theme][value=dark]') }).click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(9, 9, 11)', 'setup itself changes colour');
  await shot(page, 'setup-1-chosen');
  await page.locator('label', { has: page.locator('[name=theme][value=page]') }).click();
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
  await page.getByText('Create your account').click();
  await page.locator('#account #auth-google').waitFor(); // offered because plain language was chosen
  await page.getByText('Alt+A').waitFor();
  await shot(page, 'setup-5');
  const s = await getStore(['userProfile', 'autoAdapt', 'termsAccepted']);
  assert.match(s.termsAccepted.version, /^\d{4}-\d\d-\d\d$/);
  assert.ok(Date.now() - new Date(s.termsAccepted.date) < 60000);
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
  const size = page.locator('.set', { has: page.locator('#font-scale') });
  await size.getByRole('button', { name: 'Less' }).click();
  await page.locator('#font-scale-out', { hasText: '1.9×' }).waitFor();
  await size.getByRole('button', { name: 'More' }).click();
  await size.getByRole('button', { name: 'More' }).click(); // already the largest: stays at 2
  await page.locator('#font-scale-out', { hasText: '2×' }).waitFor();
  assert.equal((await getStore('userProfile')).userProfile.visual.fontScale, 2);
  await page.locator('#simplify').locator('xpath=ancestor::label').getByRole('link').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'ai-consent', 'the note leads to the switch it is about');
  await page.getByRole('button', { name: 'Privacy policy' }).click();
  await policy.getByRole('heading', { level: 1, name: 'Privacy policy' }).waitFor();
  await inView(policy, 'the policy in settings');
  await policy.getByRole('button', { name: 'Close' }).click();
  await page.goto(`chrome-extension://${id}/onboarding/onboarding.html`);
  assert.equal(await page.locator('[value="1.6"]').isChecked(), true);
  await page.goto(`chrome-extension://${id}/onboarding/onboarding.html#4`); await page.reload();
  await page.locator('#step-4').waitFor();
  assert.equal(await welcome.isVisible(), false, 'the same terms are accepted once');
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

test('popup: sign in with Google through the real backend, and sign out', async () => {
  const page = await open(`chrome-extension://${id}/popup/popup.html`);
  await page.setViewportSize({ width: 360, height: 600 });
  await page.evaluate(() => { document.getElementById('account-box').open = true; });
  await shot(page, 'popup-out');
  await page.click('#auth-google');
  await page.getByText('Confirm that you are 18 or older and accept the terms').waitFor();
  await page.check('#auth-agree');
  await playGoogle(true);
  await page.click('#auth-google');
  await page.getByText('Google sign-in did not finish. Try again').waitFor();
  await playGoogle();
  await page.click('#auth-google');
  await page.waitForSelector('#auth-signed-in:not([hidden])');
  await shot(page, 'popup-in');
  assert.ok((await getStore('authToken')).authToken);
  const asked = await sw.evaluate(() => self.askedGoogle);
  assert.equal(asked.scope, 'openid', 'no name, no email');
  assert.equal(asked.redirect_uri, `https://${id}.chromiumapp.org/`);
  await page.click('#auth-logout');
  await page.waitForSelector('#auth-form:not([hidden])');
  assert.equal((await getStore('authToken')).authToken, undefined);
  await page.close();
  await signIn();
});

test('a sign-in that failed while the menu was closed is explained when it opens, once', async () => {
  const before = await getStore('authToken');
  await sw.evaluate(() => chrome.storage.local.remove('authToken'));
  await playGoogle(true);
  await sw.evaluate(() => account({ step: 'google' }).catch(() => {}));
  const page = await open(`chrome-extension://${id}/popup/popup.html`);
  await page.getByText('Google sign-in did not finish. Try again').waitFor();
  await page.reload();
  await page.locator('#auth-msg').waitFor({ state: 'attached' });
  await page.waitForTimeout(300);
  assert.equal(await page.textContent('#auth-msg'), '');
  await page.close();
  await setStore(before);
});

test('a free server that is asleep is woken first, and a missing one is reported at once', async () => {
  const seen = [];
  const sleepy = http.createServer((q, r) => { seen.push(q.url); r.statusCode = seen.length === 1 ? 503 : 200; r.end('{"clientId":"c"}'); });
  await new Promise((r) => sleepy.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${sleepy.address().port}`;
  const { backendUrl } = await getStore('backendUrl');
  const ask = () => sw.evaluate(() => { lastAnswer = 0; return callBackend('/auth/client', {}).then((r) => r.clientId, (e) => e.message); });
  await setStore({ backendUrl: url });
  assert.equal(await ask(), 'c');
  assert.deepEqual(seen, ['/health', '/health', '/auth/client']);
  sleepy.closeAllConnections(); await new Promise((r) => sleepy.close(r));
  const start = Date.now();
  assert.equal(await ask(), 'Cannot reach the AdaptAI server');
  assert.ok(Date.now() - start < 8000);
  await setStore({ backendUrl });
});

test('nothing goes to the AI before the reader agrees, and taking it back stops it', async () => {
  await setStore({ extensionEnabled: true, autoAdapt: false, userProfile: profile({ cognitive: { simplifyText: true } }) });
  const page = await open();
  const before = aiCalls;
  await adapt(page);
  await page.locator('#consent').waitFor();
  await shot(page, 'consent');
  await page.keyboard.press('Enter'); // a stray key must not count as agreement
  assert.equal((await getStore('aiConsent')).aiConsent, undefined);
  await page.locator('#consent-no').click();
  await page.getByText('Nothing was sent').waitFor();
  assert.equal(aiCalls, before);
  await page.locator('#plain-btn').click();
  await page.locator('#consent-yes').click();
  await page.waitForFunction((t) => document.getElementById('plain').textContent !== t, FIRST);
  assert.equal(aiCalls, before + 1);
  assert.ok((await getStore('aiConsent')).aiConsent.date);
  const settings = await open(`chrome-extension://${id}/profile/profile.html`);
  await settings.locator('#ai-consent').uncheck();
  await settings.getByText('Saved', { exact: true }).waitFor();
  await page.bringToFront(); await page.locator('#assistant-btn').click();
  await page.locator('#adaptai-assistant-input').fill('Hello?'); await page.locator('#adaptai-assistant-send').click();
  await page.locator('#consent').waitFor();
  assert.equal(aiCalls, before + 1);
  await settings.locator('#ai-consent').check();
  await settings.getByText('Saved', { exact: true }).waitFor();
  await settings.close(); await page.close();
});

test('the toolbar can be made small, and stays small', async () => {
  const page = await open();
  await page.locator('#size-btn').click();
  await page.reload(); await page.locator('#adapt-btn').waitFor();
  await page.locator('#listen-btn').waitFor({ state: 'hidden' });
  await page.locator('#size-btn').click();
  await page.locator('#listen-btn').waitFor();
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
  await sw.evaluate(() => chrome.storage.local.remove('authToken'));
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

test('listening highlights the spoken word, moves on, and stops', async () => {
  await setStore({ userProfile: profile({ visual: { fontScale: 1.1 } }), autoAdapt: false, skipSites: [], siteSettings: {} });
  const page = await open(`${base}long`);
  await page.bringToFront();
  // A stand-in voice, put in the extension's own copy of the page. It speaks when the test says so.
  const inExtension = (func, args = []) => sw.evaluate(async ({ code, args }) => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const run = { stub: () => { self.said = []; Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [], speak: (u) => self.said.push(u), cancel() {}, pause() {}, resume() {} } }); },
      word: (i, n) => { const u = self.said.at(-1); u.onstart?.(); u.onboundary({ name: 'word', charIndex: i, charLength: n }); return [u.text, String([...CSS.highlights.get('adaptai-word')][0]), CSS.highlights.has('adaptai-line')]; },
      end: () => { self.said.at(-1).onend(); return [self.said.length, self.said.at(-1).text]; },
      left: () => [CSS.highlights.has('adaptai-word'), CSS.highlights.has('adaptai-line')] }[code];
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: run, args }))[0].result;
  }, { code: func, args });
  await inExtension('stub');
  await page.locator('#listen-btn').click();
  await page.locator('#stop-btn').waitFor();
  assert.deepEqual(await inExtension('word', [4, 4]), ['The plan', 'plan', true]);
  assert.deepEqual(await inExtension('end'), [2, para(0)]);
  await inExtension('word', [0, 9]);
  await shot(page, 'listening');
  await page.locator('#stop-btn').click();
  assert.deepEqual(await inExtension('left'), [false, false]);
  await page.close();
});

test('focus mode hides clutter, dims all but one paragraph, and puts everything back', async () => {
  const page = await open(`${base}long`);
  await page.locator('#focus-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-adaptai-dim]').length > 5);
  assert.equal(await page.locator('#menu').isVisible(), false);
  assert.equal(await page.locator('#side').isVisible(), false);
  assert.equal(await page.locator('main :is(h1, p):not([data-adaptai-dim])').count(), 1);
  await page.locator('#p3').hover();
  assert.equal(await page.locator('main :is(h1, p):not([data-adaptai-dim])').getAttribute('id'), 'p3');
  await page.waitForTimeout(200); await shot(page, 'focus');
  await page.locator('#focus-btn').click();
  assert.equal(await page.locator('#menu').isVisible(), true);
  assert.equal(await page.locator('[data-adaptai-dim], [data-adaptai-hide]').count(), 0);
  await page.close();
});

test('account: download the data, then delete the account', async () => {
  await signIn();
  const page = await open(`chrome-extension://${id}/popup/popup.html`);
  await page.evaluate(() => { document.getElementById('account-box').open = true; });
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#auth-export')]);
  assert.ok(JSON.parse(fs.readFileSync(await file.path(), 'utf8')).created);
  await page.click('#auth-delete');
  await shot(page, 'delete');
  await page.click('#delete-cancel');
  await page.click('#auth-delete');
  await page.click('#delete-go');
  await page.getByText('Your account is deleted').waitFor();
  assert.equal((await getStore('authToken')).authToken, undefined);
  await page.close();
});

test('colour menu, and explaining a word in the chosen language', async () => {
  await signIn();
  await sw.evaluate(() => chrome.storage.local.remove('showTip'));
  await setStore({ userProfile: profile({ cognitive: { language: 'hi' } }) });
  const page = await open();
  await page.locator('#theme-btn').click();
  await page.locator('[data-theme=cream]').click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(251, 243, 224)');
  assert.ok((await worstContrast(page)).ratio >= 7);
  await shot(page, 'cream');
  await page.keyboard.press('Escape');
  prompts.length = 0;
  await page.evaluate(() => { const n = document.getElementById('plain').firstChild, i = n.data.indexOf('budget'); getSelection().setBaseAndExtent(n, i, n, i + 6); });
  await page.locator('#explain-btn').waitFor();
  assert.equal(prompts.length, 0, 'selecting alone sends nothing');
  await page.locator('#explain-btn').click();
  await page.getByText('A plan for spending money.').waitFor();
  assert.match(prompts[0], /Write in Hindi/);
  await shot(page, 'explain');
  await page.close();
});

test('one site can have its own settings', async () => {
  await setStore({ userProfile: profile({ visual: { theme: 'dark' } }), siteSettings: { '127.0.0.1': profile({ visual: { fontScale: 2 } }) }, autoAdapt: true });
  const page = await open(); await adapted(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.adaptai), 'on scale');
  const settings = await open(`chrome-extension://${id}/profile/profile.html?site=127.0.0.1`);
  assert.equal(await settings.locator('#font-scale').inputValue(), '2');
  await settings.locator('#theme').selectOption('green');
  await page.waitForFunction(() => document.documentElement.dataset.adaptai.includes('theme-green'));
  assert.equal((await getStore('userProfile')).userProfile.visual.theme, 'dark', 'general settings stay');
  await settings.goto(`chrome-extension://${id}/profile/profile.html`);
  await settings.locator('#own-list button').click();
  await page.waitForFunction(() => document.documentElement.dataset.adaptai.includes('theme-dark'));
  await settings.close(); await page.close();
});

test('PDF reader shows the text as a page that every tool works on', async () => {
  const maker = await ctx.newPage();
  await maker.setContent(`<h1 style="font-size:34px">Library report</h1>${[0, 1, 2].map((n) => `<p style="font-size:14px">${para(n)} ${para(n)} ${para(n)}</p>`).join('')}`);
  pdf = await maker.pdf({ format: 'A4' });
  await maker.close();
  await setStore({ userProfile: profile({ visual: { theme: 'cream', fontScale: 1.5 } }), siteSettings: {}, autoAdapt: true });
  const page = await open(`chrome-extension://${id}/pdf/reader.html?src=${encodeURIComponent(`${base}doc.pdf`)}`);
  await page.locator('#text h2').waitFor();
  assert.equal(await page.textContent('#text h2'), 'Library report');
  assert.deepEqual(await page.locator('#text p').allTextContents(), [0, 1, 2].map((n) => `${para(n)} ${para(n)} ${para(n)}`));
  await page.locator('#adapt-btn', { hasText: 'Restore' }).waitFor();
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#text p')).fontSize), '27px');
  await shot(page, 'pdf');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the app speaks Hindi and Tamil', async () => {
  await setStore({ language: 'hi' });
  const popup = await open(`chrome-extension://${id}/popup/popup.html`);
  await popup.getByRole('heading', { name: 'AdaptAI क्या बदलता है' }).waitFor();
  assert.equal(await popup.textContent('.wordmark'), 'AdaptAI', 'the name is never translated');
  await popup.setViewportSize({ width: 360, height: 700 }); await shot(popup, 'popup-hi');
  await popup.close();
  const page = await open();
  await page.locator('#listen-btn', { hasText: 'सुनें' }).waitFor();
  await setStore({ language: 'ta' }); // changes at once in open pages
  await page.locator('#listen-btn', { hasText: 'கேட்க' }).waitFor();
  const setup = await open(`chrome-extension://${id}/onboarding/onboarding.html`);
  await setup.getByText('எந்த அளவு வசதியாக உள்ளது?').waitFor(); await shot(setup, 'setup-ta');
  await setStore({ language: 'en' });
  await setup.close(); await page.close();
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
