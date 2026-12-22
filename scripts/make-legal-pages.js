// Turns the policy documents into web pages, so the two can never disagree. Run: node scripts/make-legal-pages.js
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const PAGES = { 'PRIVACY.md': 'privacy.html', 'TERMS.md': 'terms.html', 'COOKIES.md': 'cookies.html' };

const inline = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => `<a href="${PAGES[url]?.replace('.html', '') || url}">${text}</a>`);

function toHtml(markdown) {
  return markdown.replace(/\r/g, '').trim().split(/\n\n+/).map((block) => {
    if (block.startsWith('# ')) return `<h1>${inline(block.slice(2))}</h1>`;
    if (block.startsWith('## ')) return `<h2>${inline(block.slice(3))}</h2>`;
    if (block.startsWith('- ')) return `<ul>${block.split('\n').map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
    if (block.startsWith('|')) {
      const [head, , ...rows] = block.split('\n').map((l) => l.split('|').slice(1, -1).map((c) => inline(c.trim())));
      return `<div class="table"><table><tr>${head.map((c) => `<th scope="col">${c}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>`;
    }
    return `<p>${inline(block)}</p>`;
  }).join('\n      ');
}

// GitHub Pages serves privacy.html at /privacy, so links use the short address.
const SITE = 'https://arrinpaul.github.io/AdaptAI';
const page = (markdown, file) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${markdown.match(/^# (.*)/)[1].trim()} | AdaptAI</title>
  <link rel="canonical" href="${SITE}/${file.replace('.html', '')}">
  <link rel="icon" href="extension/icons/32.png">
  <link rel="stylesheet" href="extension/ui/ui.css">
  <style>
    .wrap { max-width: 760px; margin: 0 auto; padding: 0 24px 80px; }
    nav, footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 24px; min-height: 80px; }
    nav .wordmark { margin-right: auto; }
    footer { margin-top: 56px; border-top: 1px solid var(--line); }
    h1 { margin: 40px 0 16px; font-size: 40px; }
    h2 { margin: 48px 0 12px; font-size: 26px; }
    main { font-size: 18px; line-height: 1.6; }
    main p, main ul, .table { margin-bottom: 20px; }
    main ul { padding-left: 24px; }
    main li { margin-bottom: 8px; }
    .table { overflow-x: auto; }
    table { width: 100%; min-width: 520px; border-collapse: collapse; font-size: 17px; }
    th, td { padding: 12px 16px 12px 0; border-top: 1px solid var(--line); text-align: left; vertical-align: top; }
  </style>
</head>
<body>
  <div class="wrap">
    <nav aria-label="Main"><a class="wordmark" href="./">Adapt<span>AI</span></a><a href="https://github.com/ArrinPaul/AdaptAI">GitHub</a></nav>
    <main>
      ${toHtml(markdown)}
    </main>
    <footer><a href="privacy">Privacy</a><a href="terms">Terms</a><a href="cookies">Cookies</a></footer>
  </div>
</body>
</html>
`;
const build = () => Object.entries(PAGES).map(([from, to]) => [to, page(fs.readFileSync(path.join(root, from), 'utf8'), to)]);
module.exports = { build };
if (require.main === module) for (const [to, html] of build()) fs.writeFileSync(path.join(root, to), html);
