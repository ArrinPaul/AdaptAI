// Turns the policy documents into web pages and into the pop-ups in setup, so they can never disagree. Run: node scripts/make-legal-pages.js
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const PAGES = { 'PRIVACY.md': 'privacy.html', 'TERMS.md': 'terms.html', 'COOKIES.md': 'cookies.html' };

const inline = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, '’')
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => `<a href="${PAGES[url]?.replace('.html', '') || url}">${text}</a>`);

const idOf = (heading) => heading.toLowerCase().replace(/[^a-z]+/g, '-');
function toBlocks(markdown) {
  return markdown.replace(/\r/g, '').trim().split(/\n\n+/).map((block) => {
    if (block.startsWith('# ')) return `<h1>${inline(block.slice(2))}</h1>`;
    if (block.startsWith('## ')) return `<h2 id="${idOf(block.slice(3))}">${inline(block.slice(3))}</h2>`;
    if (block.startsWith('### ')) return `<h3>${inline(block.slice(4))}</h3>`;
    if (block.startsWith('- ')) return `<ul>${block.split('\n').map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
    if (block.startsWith('|')) {
      const [head, , ...rows] = block.split('\n').map((l) => l.split('|').slice(1, -1).map((c) => inline(c.trim())));
      return `<div class="table"><table><tr>${head.map((c) => `<th scope="col">${c}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c, i) => `<td data-label="${head[i]}">${c}</td>`).join('')}</tr>`).join('')}</table></div>`;
    }
    return `<p${/^\*\*(Do not|You must)/.test(block) ? ' class="key"' : ''}>${inline(block)}</p>`; // the highlighter is only for rules
  });
}

// GitHub Pages serves privacy.html at /privacy, so links use the short address.
const SITE = 'https://arrinpaul.github.io/AdaptAI';
const LINKS = [['privacy', 'Privacy'], ['terms', 'Terms'], ['cookies', 'Cookies']];
function page(markdown, file) {
  const slug = file.replace('.html', '');
  const blocks = toBlocks(markdown);
  const headings = [...markdown.matchAll(/^## (.*?)\r?$/gm)].map((m) => m[1]);
  // A summary gets its own band, because it is all that most people read.
  const summary = headings[0] === 'The short version' ? blocks.splice(3, 2) : [];
  if (summary.length) headings.shift();
  const contents = headings.length > 4 ? `    <nav class="toc" aria-labelledby="toc-title"><b id="toc-title">On this page</b><div>${headings.map((h) => `<a href="#${idOf(h)}">${h}</a>`).join('')}</div></nav>\n` : '';
  // Each heading sits beside its text. A table gets the full width.
  const sections = blocks.slice(3).join('\n      ').split(/(?=<h2)/).map((s) => {
    const end = s.indexOf('</h2>') + 5;
    return `    <section${s.includes('<table') ? ' class="wide"' : ''}>\n      ${s.slice(0, end)}\n      <div>${s.slice(end).trim()}</div>\n    </section>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${markdown.match(/^# (.*)/)[1].trim()} | AdaptAI</title>
  <link rel="canonical" href="${SITE}/${slug}">
  <link rel="icon" href="extension/icons/32.png">
  <link rel="stylesheet" href="extension/ui/ui.css">
  <style>
    :root { --pad: clamp(20px, 3.4vw, 56px); --cols: minmax(0, 4fr) minmax(0, 8fr); }
    body { font-size: 21px; line-height: 1.6; }
    .top, .title { background: var(--mark); color: var(--on-mark); padding-inline: var(--pad); }
    .top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 28px; padding-block: 24px; font-size: 18px; line-height: 1.5; }
    .top a, .title a { color: inherit; }
    .top a { text-decoration: none; }
    .top a:hover, .top [aria-current] { text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 6px; }
    .top .wordmark { margin-right: auto; font-size: 20px; text-decoration: none; }
    .top .wordmark span { background: var(--on-mark); color: var(--mark); }
    .top :focus-visible, .title :focus-visible { outline-color: var(--on-mark); }
    /* The same eye chart as the home page: small line, large words, then what they mean */
    .title { display: grid; padding-block: 56px 64px; }
    .title h1 { order: 1; font-size: clamp(52px, 10.4vw, 156px); line-height: .96; letter-spacing: -.01em; margin: 12px 0 32px -.03em; }
    .title p:last-child { order: 2; font-size: clamp(20px, 1.8vw, 26px); line-height: 1.5; max-width: 38em; }
    .title p:not(:last-child) { font-size: 20px; }
    .toc { display: grid; grid-template-columns: var(--cols); gap: 16px 72px; padding: 40px var(--pad); }
    .toc div { columns: 2; column-gap: 40px; }
    .toc a { display: block; padding: 10px 0; line-height: 1.4; color: var(--ink); text-underline-offset: 4px; break-inside: avoid; }
    .toc b { padding-top: 10px; line-height: 1.4; }
    .toc a:hover { background: var(--mark); color: var(--on-mark); }
    .body { padding: 8px var(--pad) 72px; }
    .toc + .body { padding-top: 0; }
    .title + .body section:first-child { border-top: 0; }
    section { display: grid; grid-template-columns: var(--cols); gap: 0 72px; padding: 40px 0 48px; border-top: 2px solid var(--ink); }
    section h2 { font-size: 34px; letter-spacing: -.01em; scroll-margin-top: 32px; }
    section :is(p, ul, .table) { max-width: 42em; margin-bottom: 20px; }
    section div > :last-child { margin-bottom: 0; }
    section ul { padding-left: 24px; }
    section li { margin-bottom: 8px; }
    section h3 { margin: 32px 0 8px; font-size: 24px; }
    section h3:first-child { margin-top: 0; }
    /* The first table column is as wide as the heading column, so everything after it lines up with the text */
    .wide { display: block; }
    .wide table { table-layout: fixed; }
    .wide th:first-child { width: calc(100% / 3); }
    @media (min-width: 861px) { .wide :is(th, td):nth-child(2) { padding-left: 48px; } }
    .wide .table { max-width: none; margin: 24px 0 36px; }
    .wide :is(p, ul) { margin-left: calc(100% / 3 + 48px); }
    .key strong:first-child { padding: .1em 0; background: var(--mark); color: var(--on-mark); }
    .short { display: grid; grid-template-columns: var(--cols); gap: 24px 72px; padding: 64px var(--pad); background: var(--surface); border-bottom: 1px solid var(--line); }
    .short h2 { font-size: clamp(32px, 3.3vw, 48px); line-height: 1.08; letter-spacing: -.02em; }
    .short ul { display: grid; gap: 16px; margin: 0; padding: 0; list-style: none; max-width: 34em; font-size: clamp(21px, 1.8vw, 26px); line-height: 1.45; }
    .short li + li { padding-top: 16px; border-top: 1px solid var(--line); }
    .table { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 21px; line-height: 1.45; }
    th, td { padding: 14px 32px 14px 0; border-top: 1px solid var(--line); text-align: left; vertical-align: top; }
    footer { display: flex; flex-wrap: wrap; gap: 12px 28px; padding: 36px var(--pad); border-top: 1px solid var(--line); font-size: 18px; }
    footer span { margin-right: auto; }
    footer a { color: inherit; }
    @media (max-width: 860px) {
      .title { padding-block: 32px 40px; }
      section, .short, .toc { grid-template-columns: minmax(0, 1fr); gap: 16px; padding-block: 32px; }
      .toc div { columns: 1; }
      .toc a { padding: 10px 0; }
      section h2 { font-size: 28px; }
      .wide :is(p, ul) { margin-left: 0; }
    }
  </style>
</head>
<body>
  <header class="top"><a class="wordmark" href="./">Adapt<span>AI</span></a>${LINKS.map(([s, name]) => `<a href="${s}"${s === slug ? ' aria-current="page"' : ''}>${name}</a>`).join('')}</header>
  <main>
    <div class="title">
      ${blocks.slice(0, 3).join('\n      ')}
    </div>
${summary.length ? `    <div class="short">\n      ${summary.join('\n      ')}\n    </div>\n` : ''}${contents}    <div class="body">
${sections}
    </div>
  </main>
  <footer><span>AdaptAI, under the MIT licence</span><a href="./">Home</a><a href="https://github.com/ArrinPaul/AdaptAI">GitHub</a></footer>
</body>
</html>
`;
}
const build = () => {
  const docs = Object.entries(PAGES).map(([from, to]) => [to, fs.readFileSync(path.join(root, from), 'utf8')]);
  // Setup shows the policies without a connection, so the extension carries a copy.
  const copy = Object.fromEntries(docs.map(([to, markdown]) => [to.replace('.html', ''), toBlocks(markdown).join('\n')]));
  return [...docs.map(([to, markdown]) => [to, page(markdown, to)]),
    ['extension/onboarding/policies.js', `// Made by scripts/make-legal-pages.js. Do not edit.\nself.AdaptPolicies = ${JSON.stringify(copy, null, 2)};\n`]];
};
module.exports = { build };
if (require.main === module) for (const [to, html] of build()) fs.writeFileSync(path.join(root, to), html);
