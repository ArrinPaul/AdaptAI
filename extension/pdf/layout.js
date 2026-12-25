// Turns the loose text pieces of a PDF into headings and paragraphs. No DOM, so Node can test it.
// Each piece: { str, x, y, width, size, eol }, with y growing upwards, as pdf.js reports it.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AdaptPdf = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function toLines(pieces) {
    const lines = [];
    let line = null;
    for (const p of pieces) {
      if (p.str) {
        const sameHeight = line && Math.abs(line.y - p.y) < Math.max(line.size, p.size) * 0.5;
        // Arabic and Hebrew lines grow to the left, also through the numbers in them.
        const sameLine = sameHeight && (line.rtl ? p.x + p.width <= line.x + p.size * 2 : p.x >= line.right - p.size * 2);
        if (!sameLine) { line = { text: '', x: p.x, y: p.y, right: p.x, size: 0, rtl: Boolean(p.rtl) }; if (p.rtl) line.x = line.right = p.x + p.width; lines.push(line); }
        const space = line.rtl ? line.x - (p.x + p.width) : p.x - line.right;
        const gap = line.text && space > p.size * 0.2 && !/\s$/.test(line.text) && !/^\s/.test(p.str);
        line.text += (gap ? ' ' : '') + p.str;
        line.x = Math.min(line.x, p.x);
        line.right = Math.max(line.right, p.x + p.width);
        if (p.str.trim()) line.size = Math.max(line.size, p.size);
      }
      if (p.eol) line = null;
    }
    return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
  }

  // Page numbers, and headers or footers that repeat at the same height on several pages. Only the first and
  // last lines of a page can be those: a year or an amount alone on a line elsewhere is part of the text.
  function dropRepeats(pages, body) {
    const height = (l) => Math.round(l.y / 4);
    const shape = (l) => `${height(l)}|${l.text.replace(/\d+/g, '#')}`;
    const atEdge = (lines, i) => i < 3 || i >= lines.length - 3;
    const same = new Map(), numbered = new Map();
    const add = (map, key, page) => map.set(key, (map.get(key) || new Set()).add(page));
    // A number that goes up with the pages is a page number. "Chapter 1, 2, 3" in large letters is not.
    const counters = (l, page) => (l.size > body * 1.2 ? [] : (l.text.match(/\d{1,4}/g) || []).map((n, i) => `${shape(l)}|${i}|${n - page}`));
    pages.forEach((lines, page) => lines.forEach((l, i) => {
      if (!atEdge(lines, i)) return;
      add(same, `${height(l)}|${l.text}`, page);
      for (const key of counters(l, page)) add(numbered, key, page);
    }));
    return pages.map((lines, page) => lines.filter((l, i) => {
      if (!atEdge(lines, i)) return true;
      const onlyNumber = /^(page )?\d{1,4}$/i.test(l.text);
      return !(same.get(`${height(l)}|${l.text}`).size > 2 || counters(l, page).some((key) => numbered.get(key).size > (onlyNumber ? 1 : 2)));
    }));
  }

  function median(values, part = 0.5) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * part)] || 0;
  }

  function toBlocks(pagesOfPieces) {
    const lined = pagesOfPieces.map(toLines);
    const body = median(lined.flat().flatMap((l) => Array(Math.ceil(l.text.length / 20)).fill(l.size)));
    const pages = dropRepeats(lined, body);
    const all = pages.flat();
    const width = median(all.filter((l) => l.size <= body * 1.1).map((l) => l.right - l.x), 0.75); // a full line, also when many are short
    // How far apart the lines of one paragraph are here: documents are often double-spaced.
    const steps = pages.flatMap((lines) => lines.slice(1).map((l, i) => [lines[i], l]))
      .filter(([a, b]) => a.right - a.x > width * 0.75 && a.y > b.y && a.y - b.y < body * 3.5).map(([a, b]) => a.y - b.y);
    const pitch = steps.length > 1 ? median(steps, 0.25) : 0;
    const words = all.map((l) => l.text).join(' ').toLowerCase();
    const blocks = [];
    let last = null; // the previous line
    for (const lines of pages) {
      let newPage = true;
      for (const l of lines) {
        const heading = l.size > body * 1.2 && l.text.length < 200;
        const block = blocks.at(-1);
        const bullet = /^([•●○■□▪▫◦‣⁃–*-]|\d{1,2}[.)]|\(?[a-z]\))\s/.test(l.text);
        const ended = last && /[.!?:।]["'”’)]*$/.test(last.text);
        const short = last && last.right - last.x < width * 0.75;
        const gap = last && !newPage && last.y - l.y > Math.max(Math.max(l.size, last.size) * 1.9, pitch > body * 1.9 ? pitch * 1.35 : 0);
        // An address or a short list: the next word would have fitted on the line before.
        const broken = short && last.right - last.x < width * 0.6 && !/^\p{Ll}/u.test(l.text) && !/-$/.test(last.text);
        const joins = block && !bullet && heading === block.heading && Math.abs(l.size - last.size) < body * 0.15
          && !gap && !(heading && newPage) && !(broken && !heading && !newPage) && !(ended && (short || newPage)) && (heading || !short || !ended);
        if (joins) {
          const hyphen = /\p{Ll}-$/u.test(block.text) && /^\p{Ll}/u.test(l.text);
          // "well-" + "known" keeps its hyphen when the document writes it that way, or the first part is a word that joins others.
          const parts = hyphen && [block.text.match(/[\p{L}-]+$/u)[0].toLowerCase(), l.text.match(/^\p{L}+/u)[0].toLowerCase()];
          const compound = parts && (/^(well|self|non|ex|half|long|short|high|low)-$/.test(parts[0]) || words.includes(parts[0] + parts[1]));
          block.text = compound ? block.text + l.text : hyphen ? block.text.slice(0, -1) + l.text : `${block.text} ${l.text}`;
        } else blocks.push({ heading, text: l.text });
        last = l;
        newPage = false;
      }
    }
    return blocks;
  }

  return { toBlocks };
});
