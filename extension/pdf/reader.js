// Shows the text of a PDF as a normal page, so every AdaptAI tool works on it.
import * as pdfjs from '../vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdf.worker.min.mjs');

const say = (text) => { $('pdf-msg').textContent = t(text); };

async function read(data, name) {
  $('start').hidden = false;
  $('text').hidden = true;
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  } catch (e) {
    say(e.name === 'PasswordException' ? 'This PDF has a password, so it cannot be opened here.' : 'This file could not be read as a PDF.');
    return;
  }
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    $('pdf-msg').textContent = t('Reading page {0} of {1}', n, pdf.numPages);
    const page = await pdf.getPage(n);
    const { items } = await page.getTextContent();
    pages.push(items.filter((i) => i.str !== undefined).map((i) => ({
      str: i.str, x: i.transform[4], y: i.transform[5], width: i.width, size: i.height || Math.hypot(i.transform[2], i.transform[3]), eol: i.hasEOL,
    })));
    page.cleanup();
  }
  const { info } = await pdf.getMetadata().catch(() => ({ info: {} }));
  const blocks = self.AdaptPdf.toBlocks(pages);
  if (!blocks.length) { say('This PDF is made of pictures, with no text to read. It may be a scan.'); return; }
  document.title = info.Title || name;
  $('text').lang = info.Language || '';
  if (!info.Language) $('text').removeAttribute('lang');
  $('text').replaceChildren(...blocks.map(({ heading, text }) => {
    const el = document.createElement(heading ? 'h2' : 'p');
    el.textContent = text;
    el.dir = 'auto';
    return el;
  }));
  $('start').hidden = true;
  $('text').hidden = false;
  scrollTo(0, 0);
  addTools();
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

async function open(url) {
  $('original').href = url;
  $('original').hidden = false;
  say('Opening the PDF');
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(res.status);
    await read(await res.arrayBuffer(), decodeURIComponent(new URL(url).pathname.split('/').at(-1)));
  } catch {
    say('This PDF could not be opened from its address. Download it, then choose the file here.');
  }
}

const openFile = async (file) => { if (file) { $('original').hidden = true; await read(await file.arrayBuffer(), file.name); } };
$('file').addEventListener('change', (e) => openFile(e.target.files[0]));
document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('over'); });
document.addEventListener('dragleave', () => document.body.classList.remove('over'));
document.addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('over'); openFile(e.dataTransfer.files[0]); });

await loadLanguage();
applyToPage((await chrome.storage.local.get('userProfile')).userProfile);
const src = new URLSearchParams(location.search).get('src');
if (/^(https?|file):/i.test(src || '')) await open(src);
