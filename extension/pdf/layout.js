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
        const sameLine = line && Math.abs(line.y - p.y) < Math.max(line.size, p.size) * 0.5 && p.x >= line.right - p.size * 2;
        if (!sameLine) { line = { text: '', x: p.x, y: p.y, right: p.x, size: 0 }; lines.push(line); }
        const gap = line.text && p.x - line.right > p.size * 0.2 && !/\s$/.test(line.text) && !/^\s/.test(p.str);
        line.text += (gap ? ' ' : '') + p.str;
        line.right = Math.max(line.right, p.x + p.width);
        if (p.str.trim()) line.size = Math.max(line.size, p.size);
      }
      if (p.eol) line = null;
    }
    return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
  }

  // Page numbers, and headers or footers that repeat at the same height on several pages.
  function dropRepeats(pages) {
    const key = (l) => `${Math.round(l.y / 4)}|${l.text.replace(/\d+/g, '#')}`;
    const seen = new Map();
    for (const lines of pages) for (const k of new Set(lines.map(key))) seen.set(k, (seen.get(k) || 0) + 1);
    return pages.map((lines) => lines.filter((l) => seen.get(key(l)) < 3 && !/^(page )?\d{1,4}$/i.test(l.text)));
  }

  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] || 0;
  }

  function toBlocks(pagesOfPieces) {
    const pages = dropRepeats(pagesOfPieces.map(toLines));
    const all = pages.flat();
    const body = median(all.flatMap((l) => Array(Math.ceil(l.text.length / 20)).fill(l.size)));
    const width = median(all.filter((l) => l.size <= body * 1.1).map((l) => l.right - l.x));
    const blocks = [];
    let last = null; // the previous line
    for (const lines of pages) {
      let newPage = true;
      for (const l of lines) {
        const heading = l.size > body * 1.2 && l.text.length < 200;
        const block = blocks.at(-1);
        const bullet = /^([•▪◦‣–]|\d{1,2}[.)])\s/.test(l.text);
        const ended = last && /[.!?:।]["'”’)]*$/.test(last.text);
        const short = last && last.right - last.x < width * 0.75;
        const gap = last && !newPage && last.y - l.y > Math.max(l.size, last.size) * 1.9;
        const joins = block && !bullet && heading === block.heading && Math.abs(l.size - last.size) < body * 0.15
          && !gap && !(ended && (short || newPage)) && (heading || !short || !ended);
        if (joins) {
          const hyphen = /\p{Ll}-$/u.test(block.text) && /^\p{Ll}/u.test(l.text);
          block.text = hyphen ? block.text.slice(0, -1) + l.text : `${block.text} ${l.text}`;
        } else blocks.push({ heading, text: l.text });
        last = l;
        newPage = false;
      }
    }
    return blocks;
  }

  return { toBlocks };
});
