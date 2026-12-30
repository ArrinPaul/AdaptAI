// Awkward pages: each test here is a bug that a reader could have met.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const EXT = path.join(__dirname, '..', 'extension');
const WORDS = 'Enough words here to be read as a real paragraph by a person.';
const doc = (body, css = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><style>${css}</style><body>${body}</body></html>`;
const LIGHT_PICTURE = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='80'%3E%3Crect width='300' height='80' fill='%23f5f5f5'/%3E%3C/svg%3E")`;
const PAGES = {
  '/rem': doc(`<main><h1>T</h1><p id="p">${WORDS}</p><div id="d">${WORDS}</div><button id="b">Go</button></main>`, 'html{font-size:62.5%}body{font-size:1.8rem}h1{font-size:4.8rem}'),
  '/flex': doc('<header>H</header><main>M</main><footer id="f">F</footer>', 'body{margin:0;display:flex;flex-direction:column;justify-content:space-between;min-height:100vh}'),
  '/long': doc(Array.from({ length: 300 }, (_, i) => `<p id="p${i}">Paragraph ${i}. ${WORDS} ${WORDS}</p>`).join('')),
  '/links': doc(`<nav><ul>${Array.from({ length: 8 }, (_, i) => `<li><a href="#l${i}">Link number ${i}</a></li>`).join('')}</ul></nav>`, 'li{line-height:1.25;font-size:16px}'),
  '/frame': doc('<main><h1>Outer</h1><iframe src="/long" width="600" height="300"></iframe></main>'),
  '/colours': doc(`<main><p id="late">${WORDS}</p><p id="picture">${WORDS}</p><p id="before">${WORDS}</p><p id="mask">${WORDS}</p><p id="hover">${WORDS}</p>
    <div style="position:relative;width:200px;height:80px"><canvas width="200" height="80"></canvas><div id="veil" style="position:absolute;inset:0;background:rgba(0,0,0,.2)"></div></div>
    <x-card></x-card><svg width="20" height="20"><rect id="black" width="20" height="20" fill="#000"/></svg><div id="bar" style="width:80px;height:12px;background:#0a7"></div></main>
    <script>customElements.define('x-card',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<div style="background:#fff"><p>${WORDS}</p></div>'}})</script>`,
  `#picture{background-image:${LIGHT_PICTURE}}#before{position:relative;z-index:0}#before::before{content:'';position:absolute;inset:0;background:#fff;z-index:-1}#mask{background:#fff;mask-image:linear-gradient(#000 60%,transparent)}#hover:hover{background:#fff}`),
  '/blocks': doc(`<div class="menu"><a href="/a">Home</a> <a href="/b">About</a></div><div>Plain box text.<br>Second line.</div>
    <article><p>First post. ${WORDS.repeat(8)}</p></article><article><p>Second post. ${WORDS.repeat(8)}</p>
    <ul><li>Outer item<ul><li>Inner item</li></ul></li></ul><table><tr><td>Price</td><td>40 euros</td></tr></table><p style="display:none">Secret text</p></article>`),
  '/focus': doc(`<main hidden>${`<p>${WORDS}</p>`.repeat(20)}</main><div id="box" style="height:400px;overflow:auto"><main>${Array.from({ length: 12 }, (_, i) => `<p id="p${i}" style="min-height:60px">Paragraph ${i}. ${WORDS} <a href="#x">link</a></p>`).join('')}</main></div><div id="dialog" role="dialog" style="display:none">Cookies?</div>`),
  '/ask': doc(`<main><p id="one">The committee met. It chose a new treasurer on Tuesday. <a href="/minutes">Read the minutes</a> for the rest of it.</p><table><tr><td>Price</td><td>40 euros</td></tr></table><input id="field" value="passport"></main>`),
  '/first': doc(`<div class="t"><a href="/x">A headline that is long enough to be one</a></div><div id="post">Bring papers. <ul><li>Take out part A</li></ul>Then close the box.</div><p id="clock">0</p>${`<p>${WORDS}</p>`.repeat(9)}`),
  '/paybox': doc(`<main id="pay" style="height:300px;overflow:auto"><input autocomplete="cc-number">${`<p>${WORDS} ${WORDS}</p>`.repeat(40)}</main>`),
  '/feed': doc(`<header>Top</header><main id="a"><article>${`<p>${WORDS}</p>`.repeat(9)}</article></main><div id="b"></div>`),
  '/cards': doc(`<div class="menu"><div><a href="/1">Home</a></div><div><a href="/2">Sport</a></div></div><div class="card"><div><a href="/3">Fire in town hall</a></div><div>3 hours ago</div></div>`),
  '/stuck': doc(`<main><p>${WORDS} ${WORDS}</p></main><iframe src="/never" width="300" height="100"></iframe>`),
  '/signin': doc('<input type="password">'),
  '/private': doc(`<main><p>${WORDS} ${WORDS}</p><iframe src="/signin" width="300" height="100"></iframe></main>`),
};
let ctx, sw, site, base;
const setup = (visual = {}, more = {}) => sw.evaluate(async (v) => { await chrome.storage.local.clear(); await chrome.storage.local.set(v); }, { autoAdapt: false, userProfile: { visual: { theme: 'page', fontScale: 1, ...visual }, cognitive: {}, motor: {}, ...more } });
const open = async (url) => { const p = await ctx.newPage(); await p.goto(base + url, { waitUntil: 'commit' }); await p.locator('#adapt-btn').waitFor(); return p; };
const adapted = (p, on = true) => p.waitForFunction((v) => document.documentElement.hasAttribute('data-adaptai') === v, on);
const css = (p, sel, name, pseudo) => p.evaluate(([s, n, ps]) => getComputedStyle(document.querySelector(s), ps)[n], [sel, name, pseudo]);

test.before(async () => {
  site = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html; charset=utf-8'); if (q.url !== '/never') r.end(PAGES[q.url] || ''); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${site.address().port}`;
  ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'adaptai-')), { channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 }, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  ctx.setDefaultTimeout(10000);
  sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
});
test.after(async () => { await ctx?.close(); site?.close(); site?.closeAllConnections(); });

test('larger text is the size of the site times the choice of the reader, everywhere', async () => {
  await setup({ fontScale: 1.5 });
  const p = await open('/rem');
  const sizes = () => p.evaluate(() => ['#p', 'h1', '#d'].map((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize)));
  const html = await p.evaluate(() => document.documentElement.cloneNode(false).outerHTML + document.body.innerHTML);
  assert.deepEqual(await sizes(), [18, 48, 18]);
  await p.click('#adapt-btn'); await adapted(p);
  assert.deepEqual(await sizes(), [27, 72, 27]);
  await p.evaluate(() => document.documentElement.setAttribute('style', 'overflow:auto'));
  await p.waitForTimeout(500);
  assert.deepEqual(await sizes(), [27, 72, 27], 'a site that rewrites the style of its page does not undo it');
  await p.evaluate(() => document.documentElement.style.removeProperty('overflow'));
  await p.click('#adapt-btn'); await adapted(p, false);
  assert.equal(await p.evaluate(() => document.documentElement.cloneNode(false).outerHTML + document.body.innerHTML), html, 'Restore leaves nothing behind');
  await p.close();
});

test('a double press on Adapt ends restored, and Adapt keeps the place on the page', async () => {
  await setup({ fontScale: 1.5 });
  const p = await open('/long');
  await p.dblclick('#adapt-btn');
  await p.waitForTimeout(600);
  await adapted(p, false);
  await p.evaluate(() => scrollTo(0, 3000));
  const top = () => p.evaluate(() => [...document.querySelectorAll('p')].findIndex((e) => e.getBoundingClientRect().bottom > 0));
  const before = await top();
  await p.click('#adapt-btn'); await adapted(p);
  assert.ok(Math.abs(await top() - before) <= 1, 'the same paragraph is at the top');
  await p.close();
});

test('the toolbar does not move the page, and survives pages that replace their body', async () => {
  await setup();
  const p = await open('/flex');
  assert.ok(await p.evaluate(() => document.getElementById('f').getBoundingClientRect().bottom) >= 795, 'the footer is still at the bottom');
  for (let i = 0; i < 25; i++) await p.evaluate(() => { const b = document.createElement('body'); b.innerHTML = '<p>View</p>'; document.body.replaceWith(b); });
  await p.locator('#adapt-btn').waitFor();
  await p.evaluate(() => { const d = document.createElement('dialog'); d.textContent = 'Hello'; document.body.append(d); d.showModal(); });
  await p.click('#adapt-btn', { timeout: 5000 }); // over a modal dialog too
  await p.close();
});

test('larger buttons: a click on a link opens that link', async () => {
  await setup({}, { motor: { targetExpansion: true } });
  const p = await open('/links');
  await p.click('#adapt-btn'); await adapted(p);
  for (const i of [1, 4]) {
    const [x, y] = await p.evaluate((n) => { const r = document.createRange(); r.selectNodeContents(document.querySelectorAll('li a')[n]); const b = r.getBoundingClientRect(); return [b.x + 20, b.y + b.height * 0.75]; }, i);
    await p.mouse.click(x, y);
    await p.waitForFunction((h) => location.hash === h, `#l${i}`);
  }
  await p.close();
});

test('dark theme: text stays readable on pictures, late backgrounds, components and frames', async () => {
  await setup({ theme: 'dark' });
  const p = await open('/colours');
  await p.click('#adapt-btn'); await adapted(p);
  await p.evaluate(() => { document.getElementById('late').style.background = '#fff'; });
  await p.waitForTimeout(600);
  const PAGE = 'rgb(9, 9, 11)', INK = 'rgb(244, 244, 245)';
  assert.equal(await css(p, '#late', 'backgroundColor'), PAGE);
  assert.equal(await css(p, '#picture', 'backgroundImage'), 'none');
  assert.equal(await css(p, '#before', 'backgroundColor', '::before'), PAGE);
  assert.notEqual(await css(p, '#mask', 'backgroundColor'), INK);
  await p.hover('#hover');
  assert.notEqual(await css(p, '#hover', 'backgroundColor'), 'rgb(255, 255, 255)');
  assert.equal(await css(p, '#veil', 'backgroundColor'), 'rgba(0, 0, 0, 0.2)', 'a picture under a see-through layer stays visible');
  assert.equal(await css(p, '#black', 'fill'), INK);
  assert.equal(await css(p, '#bar', 'backgroundColor'), 'rgb(0, 170, 119)', 'a bar in a chart keeps its colour');
  assert.deepEqual(await p.evaluate(() => { const d = document.querySelector('x-card').shadowRoot.querySelector('div'); return [getComputedStyle(d).backgroundColor, getComputedStyle(d.firstChild).color]; }), [PAGE, INK]);
  await p.goto(`${base}/frame`); await p.click('#adapt-btn'); await adapted(p);
  await p.frames()[1].waitForFunction(() => document.documentElement.hasAttribute('data-adaptai'));
  await p.click('#adapt-btn'); await adapted(p, false);
  await p.frames()[1].waitForFunction(() => !document.documentElement.hasAttribute('data-adaptai'));
  await p.close();
});

// A voice that says nothing and notes what it was given, in the extension's own copy of the page.
const inPage = (func) => sw.evaluate(async (code) => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const run = {
    mute: () => { self.said = []; self.cancels = 0; Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [], speak: (u) => self.said.push(u), cancel() { self.cancels++; }, pause() {}, resume() {} } }); },
    all: () => { for (let i = 0; i < 50 && self.said.length > i; i++) self.said[i].onend(); return self.said.map((u) => u.text.trim().replace(/\s+/g, ' ').slice(0, 24)); },
    taken: () => { const before = self.cancels; self.said.at(-1).onerror({ error: 'interrupted' }); return self.cancels - before; },
  }[code];
  return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: run }))[0].result;
}, func);
const lit = (p) => p.evaluate(() => document.querySelector('#box p:not([data-adaptai-dim])')?.id);

test('Listen reads boxes, tables, lists inside lists and every article, but no menus or hidden text', async () => {
  await setup();
  const p = await open('/blocks');
  await p.bringToFront(); await inPage('mute');
  await p.click('#listen-btn'); await p.locator('#stop-btn').waitFor();
  const said = await inPage('all');
  for (const text of ['Plain box text. Second', 'First post', 'Second post', 'Outer item', 'Inner item', 'Price', '40 euros']) assert.equal(said.filter((s) => s.startsWith(text)).length, 1, `${text} in ${said}`);
  assert.ok(!said.some((s) => /Home|Secret/.test(s)));
  await p.click('#listen-btn'); await p.locator('#stop-btn').waitFor();
  assert.equal(await inPage('taken'), 0, 'another tab started reading: leave its voice alone');
  assert.equal(await p.locator('#status').isVisible(), false);
  assert.equal(await p.locator('#stop-btn').isVisible(), false);
  await p.close();
});

test('Focus finds the visible article, and works by scrolling a box, by keyboard, and with site dialogs', async () => {
  await setup();
  const p = await open('/focus');
  await p.click('#focus-btn');
  assert.equal(await p.locator('#p0').isVisible(), true);
  const first = await lit(p);
  await p.evaluate(() => { document.getElementById('box').scrollTop = 400; });
  await p.waitForFunction((id) => document.querySelector('#box p:not([data-adaptai-dim])').id !== id, first);
  const before = Number((await lit(p)).slice(1));
  await p.keyboard.press('Alt+ArrowDown');
  assert.equal(await lit(p), `p${before + 1}`);
  await p.waitForTimeout(1100);
  await p.locator('#p2 a').focus();
  assert.equal(await lit(p), 'p2');
  await p.evaluate(() => { document.getElementById('dialog').style.display = ''; document.body.append(document.createElement('hr')); });
  await p.waitForTimeout(700);
  assert.equal(await p.locator('#dialog').isVisible(), true);
  await p.close();
});

// The server and the AI, played by the test.
const withAi = async (more = {}) => {
  await setup({}, more);
  await sw.evaluate(() => {
    self.asked = []; self.wait = 0;
    self.fetch = async (url, { body }) => {
      if (url.endsWith('/health')) return Response.json({ ok: true });
      const given = JSON.parse(body); self.asked.push(given);
      const wait = self.wait; self.wait = 0;
      await new Promise((r) => setTimeout(r, wait));
      return Response.json(given.paragraphs ? { paragraphs: given.paragraphs.map((_, i) => `Easy text ${i}.`) } : { text: `About ${given.word || given.question}` });
    };
    return chrome.storage.local.set({ authToken: 'x' });
  });
};
const agree = () => sw.evaluate(() => chrome.storage.local.set({ aiConsent: { version: self.AdaptCore.AI_CONSENT_VERSION } }));
const asked = () => sw.evaluate(() => self.asked);

test('plain language: one question about AI for two presses, long pages in parts, and links are kept', async () => {
  await withAi({ cognitive: { simplifyText: true, language: 'same' } });
  const p = await open('/long');
  await p.click('#adapt-btn'); await p.locator('#consent').waitFor();
  await p.click('#assistant-btn'); await p.fill('#adaptai-assistant-input', 'What is this?'); await p.keyboard.press('Enter');
  assert.equal(await p.locator('#consent').isVisible(), true);
  await p.click('#consent-yes');
  await p.waitForFunction(() => document.getElementById('p14').textContent === 'Easy text 14.');
  await p.getByText('About What is this?').waitFor();
  await p.getByText('only its first part').waitFor();
  await p.click('#close-btn');
  await p.click('#plain-btn');
  await p.waitForFunction(() => document.getElementById('p29').textContent === 'Easy text 14.');
  await p.goto(`${base}/ask`); await p.click('#adapt-btn');
  await p.waitForFunction(() => document.querySelector('#one a')?.textContent === 'Read the minutes' && document.querySelector('#one').textContent.startsWith('Easy'));
  await p.close();
});

test('nothing is sent from a page with a sign-in form in a frame', async () => {
  await withAi({ cognitive: { simplifyText: true } }); await agree();
  const p = await open('/private');
  await p.click('#adapt-btn');
  await p.getByText('sign-in or payment form').waitFor();
  assert.deepEqual(await asked(), []);
  await p.close();
});

test('Explain sends one sentence, never typed text, and shows the answer to the newest word; Ask sends tables', async () => {
  await withAi(); await agree();
  const p = await open('/ask');
  const choose = (word) => p.evaluate((w) => { const n = document.querySelector('#one').firstChild, at = n.data.indexOf(w), r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + w.length); getSelection().removeAllRanges(); getSelection().addRange(r); }, word);
  await sw.evaluate(() => { self.wait = 900; });
  await choose('committee'); await p.click('#explain-btn'); await p.waitForTimeout(200); await p.click('#explain-close');
  await choose('Tuesday'); await p.click('#explain-btn');
  await p.getByText('About Tuesday').waitFor(); await p.waitForTimeout(900);
  assert.equal(await p.locator('#explain-text').textContent(), 'About Tuesday');
  assert.equal((await asked())[0].sentence, 'The committee met.');
  await p.click('#explain-close');
  await p.dblclick('#field'); await p.waitForTimeout(500);
  assert.equal(await p.locator('#explain-btn').isVisible(), false);
  await p.click('#assistant-btn'); await p.fill('#adaptai-assistant-input', 'Price?'); await p.keyboard.press('Enter');
  await p.getByText('About Price?').waitFor();
  assert.match((await asked()).at(-1).pageText, /Price \| 40 euros/);
  await p.close();
});

test('settings: two open tabs do not undo each other, and a new server address signs out', async () => {
  await setup(); await sw.evaluate(() => chrome.storage.local.set({ authToken: 'x', backendUrl: 'https://example.com' }));
  const id = new URL(sw.url()).host;
  const tab = async () => { const p = await ctx.newPage(); await p.goto(`chrome-extension://${id}/profile/profile.html`); await p.locator('#shortcuts button').waitFor(); return p; };
  const [a, b] = [await tab(), await tab()];
  await b.selectOption('#theme', 'dark');
  await a.bringToFront(); await a.check('#targets');
  await a.locator('#save-msg:not(:empty)').waitFor();
  const { userProfile } = await sw.evaluate(() => chrome.storage.local.get('userProfile'));
  assert.deepEqual([userProfile.visual.theme, userProfile.motor.targetExpansion], ['dark', true]);
  assert.equal(await a.locator('#theme').inputValue(), 'dark');
  await a.click('summary:has-text("Server address")');
  await a.fill('#backend-url', ''); await a.click('#server-form button');
  await a.waitForFunction(() => document.getElementById('server-msg').textContent);
  assert.deepEqual(await sw.evaluate(() => chrome.storage.local.get(['authToken', 'backendUrl'])), {});
  await a.close(); await b.close();
});

test('Listen starts with the first post, reads around a list in order, and Focus does not flash when a clock ticks', async () => {
  await setup();
  const p = await open('/first');
  await p.bringToFront(); await inPage('mute');
  await p.click('#listen-btn'); await p.locator('#stop-btn').waitFor();
  assert.deepEqual((await inPage('all')).slice(0, 4), ['A headline that is long ', 'Bring papers.', 'Take out part A', 'Then close the box.']);
  await p.click('#focus-btn');
  await p.waitForFunction(() => document.querySelectorAll('[data-adaptai-dim]').length > 3);
  const flashes = await p.evaluate(() => new Promise((done) => {
    let n = 0; new MutationObserver((c) => { n += c.length; }).observe(document.body, { subtree: true, attributeFilter: ['data-adaptai-dim', 'data-adaptai-hide'] });
    for (let i = 1; i < 4; i++) setTimeout(() => { document.getElementById('clock').textContent = i; document.body.append(document.createElement('hr')); }, i * 300);
    setTimeout(() => done(n), 2000);
  }));
  assert.equal(flashes, 0);
  await p.close();
});

test('AI works while a frame of the page never finishes loading, and typed words are never quoted', async () => {
  await withAi(); await agree();
  const p = await open('/stuck');
  await p.click('#assistant-btn'); await p.fill('#adaptai-assistant-input', 'Hello there'); await p.keyboard.press('Control+A');
  await p.waitForTimeout(400);
  assert.equal(await p.locator('#quote').isVisible(), false);
  await p.keyboard.press('Enter');
  await p.getByText('About Hello there').waitFor();
  await p.close();
});

test('nothing is sent when a card field is only scrolled out of view', async () => {
  await withAi(); await agree();
  const p = await open('/paybox');
  await p.evaluate(() => { document.getElementById('pay').scrollTop = 1500; });
  await p.click('#assistant-btn'); await p.fill('#adaptai-assistant-input', 'Hello'); await p.keyboard.press('Enter');
  await p.getByText('sign-in or payment form').waitFor();
  assert.deepEqual(await asked(), []);
  await p.close();
});

test('Focus follows posts that load later and views that replace the first one; short headlines are read', async () => {
  await setup();
  const p = await open('/feed');
  await p.click('#focus-btn');
  await p.waitForFunction(() => !document.querySelector('header').checkVisibility());
  await p.evaluate((w) => { const a = document.createElement('article'); a.id = 'new'; a.innerHTML = `<p>${w}</p>`.repeat(9); document.querySelector('main').append(a); }, WORDS);
  await p.waitForTimeout(800);
  assert.equal(await p.locator('#new').isVisible(), true);
  await p.evaluate((w) => { document.getElementById('a').textContent = ''; document.getElementById('b').innerHTML = `<article id="next">${`<p>${w}</p>`.repeat(9)}</article>`; }, WORDS);
  await p.waitForTimeout(800);
  assert.equal(await p.locator('#next').isVisible(), true);
  await p.evaluate(() => { const c = document.createElement('div'); c.id = 'cookies'; c.style.cssText = 'position:fixed;bottom:0;left:0'; c.innerHTML = 'We use cookies on this site to remember you. <button>Accept</button>'; document.body.append(c); });
  await p.waitForTimeout(800);
  assert.equal(await p.locator('#cookies button').isVisible(), true, 'a cookie question can be answered in Focus');
  assert.equal(await p.locator('header').isVisible(), false);
  await p.goto(`${base}/cards`);
  await p.bringToFront(); await p.locator('#listen-btn').waitFor(); await inPage('mute');
  await p.click('#listen-btn'); await p.locator('#stop-btn').waitFor();
  assert.deepEqual(await inPage('all'), ['Fire in town hall', '3 hours ago']);
  await p.close();
});
