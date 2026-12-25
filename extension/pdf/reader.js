// Shows the text of a PDF as a normal page, so every AdaptAI tool works on it.
import * as pdfjs from '../vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdf.worker.min.mjs');

const say = (text) => { $('pdf-msg').textContent = t(text); };

let newest = 0; // a file chosen later wins, however long the first one takes
async function read(data, name, mine) {
  $('start').hidden = false;
  $('text').hidden = true;
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  } catch (e) {
    if (mine !== newest) return;
    say(e.name === 'PasswordException' ? 'This PDF has a password, so it cannot be opened here.' : 'This file could not be read as a PDF.');
    return;
  }
  const pages = [], broken = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    $('pdf-msg').textContent = t('Reading page {0} of {1}', n, pdf.numPages);
    let page, items;
    try { page = await pdf.getPage(n); ({ items } = await page.getTextContent()); }
    catch { items = []; broken.push(n); } // one damaged page must not hide the others
    if (mine !== newest) return;
    pages.push(items.filter((i) => i.str !== undefined).map((i) => ({
      str: i.str, x: i.transform[4], y: i.transform[5], width: i.width, size: i.height || Math.hypot(i.transform[2], i.transform[3]), eol: i.hasEOL, rtl: i.dir === 'rtl',
    })));
    page?.cleanup();
  }
  const { info } = await pdf.getMetadata().catch(() => ({ info: {} }));
  if (mine !== newest) return;
  const blocks = self.AdaptPdf.toBlocks(pages);
  if (!blocks.length && broken.length) { say('This file could not be read as a PDF.'); return; }
  if (!blocks.length) { say('This PDF is made of pictures, with no text to read. It may be a scan.'); return; }
  document.title = info.Title || name;
  // Without a language of its own the text would be read with the voice of the menus.
  const some = blocks.slice(0, 40).map((b) => b.text).join(' ').slice(0, 5000);
  const guess = info.Language ? null : await chrome.i18n.detectLanguage(some).catch(() => null);
  // A guess from a few words is often wrong, but these letters say enough when most of the text is in them.
  const script = [[/\p{Script=Tamil}/gu, 'ta'], [/\p{Script=Devanagari}/gu, 'hi'], [/\p{Script=Arabic}/gu, 'ar']]
    .find(([letters]) => (some.match(letters) || []).length > some.replace(/\s/g, '').length / 2)?.[1];
  if (mine !== newest) return;
  $('text').lang = info.Language || (guess?.isReliable && guess.languages[0]?.language.replace('iw', 'he')) || script || '';
  const title = Object.assign(document.createElement('h1'), { textContent: document.title, dir: 'auto', tabIndex: -1 });
  if (blocks[0].heading && blocks[0].text.toLowerCase() === document.title.trim().toLowerCase()) blocks.shift();
  const notes = broken.map((n) => t('Page {0} could not be read, so its text is missing.', n));
  if (blocks.some((b) => b.text.includes('\0'))) notes.push(t('This PDF does not say what some of its letters are, so a few words are incomplete.'));
  const missing = notes.map((textContent) => Object.assign(document.createElement('p'), { textContent, lang: t.language }));
  $('text').replaceChildren(title, ...missing, ...blocks.map(({ heading, text, table }) => {
    if (table) return showTable(table);
    const el = document.createElement(heading ? 'h2' : 'p');
    el.textContent = text.replaceAll('\0', '');
    el.dir = 'auto';
    return el;
  }));
  $('start').hidden = true;
  $('text').hidden = false;
  $('another').hidden = false;
  scrollTo(0, 0);
  title.focus({ preventScroll: true }); // screen readers say which PDF has opened
  addTools();
}

function showTable(rows) {
  const table = document.createElement('table');
  for (const cells of rows) {
    const row = table.insertRow();
    for (const text of cells) Object.assign(row.insertCell(), { textContent: text.replaceAll('\0', ''), dir: 'auto' });
  }
  return table;
}

// The same script that runs on websites. Added after the text, so it finds it. Until then this page shows the reader's settings itself.
let added = false;
function addTools() {
  if (added) return;
  added = true;
  applyToPage({});
  const script = document.createElement('script');
  script.src = '../content.js';
  document.body.append(script);
}

const fileName = (url) => {
  const name = new URL(url).pathname.split('/').at(-1);
  try { return decodeURIComponent(name); } catch { return name; } // a % that stands for itself
};
async function open(url) {
  const mine = ++newest;
  $('original').href = url;
  $('original').hidden = false;
  say('Opening the PDF');
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(res.status);
    await read(await res.arrayBuffer(), fileName(url), mine);
  } catch {
    if (mine === newest) say('This PDF could not be opened from its address. Download it, then choose the file here.');
  }
}

async function openFile(file) {
  if (!file) return;
  const mine = ++newest;
  $('original').hidden = true;
  try { await read(await file.arrayBuffer(), file.name, mine); }
  catch { if (mine === newest) say('This file could not be read as a PDF.'); }
}
$('file').addEventListener('change', async (e) => { const [file] = e.target.files; await openFile(file); $('file').value = ''; }); // the same file can be chosen again
$('another').addEventListener('click', () => $('file').click());
document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('over'); });
document.addEventListener('dragleave', () => document.body.classList.remove('over'));
document.addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('over'); openFile(e.dataTransfer.files[0]); });

await loadLanguage();
applyToPage((await chrome.storage.local.get('userProfile')).userProfile);
const src = new URLSearchParams(location.search).get('src');
if (/^(https?|file):/i.test(src || '')) await open(src);
