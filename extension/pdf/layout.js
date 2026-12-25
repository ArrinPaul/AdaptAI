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
        // Arabic and Hebrew lines may come from either end.
        const near = line && p.x >= line.right - p.size * 2;
        const beside = line && (line.rtl || p.rtl) && p.x <= line.right + p.size * 2 && p.x + p.width >= line.x - p.size * 2;
        if (!(sameHeight && (near || beside))) { line = { pieces: [], x: p.x, y: p.y, right: p.x + (p.str.trim() ? p.width : 0), size: 0, rtl: false }; lines.push(line); }
        line.pieces.push(p);
        line.rtl ||= Boolean(p.rtl);
        if (p.str.trim()) { // the width given for an empty stretch can reach over the text after it
          line.x = Math.min(line.x, p.x);
          line.right = Math.max(line.right, p.x + p.width);
          line.size = Math.max(line.size, p.size);
        }
      }
      if (p.eol) line = null;
    }
    return lines.map(({ pieces: parts, ...l }) => ({ ...l, text: joinPieces(parts), cells: toCells(parts, l) })).filter((l) => l.text);
  }
  // The parts of a line with wide empty space between them, as in a row of a table: [{ x, right, text }]
  function toCells(parts, { size, rtl }) {
    const cells = [];
    let cell = null;
    for (const p of [...parts].sort((a, b) => a.x - b.x)) {
      if (!p.str.trim()) { if (p.width > size * 2) cell = null; else cell?.parts.push(p); continue; }
      if (!cell || p.x - cell.right > size * 2) cells.push(cell = { parts: [], x: p.x, right: p.x });
      cell.parts.push(p);
      cell.right = Math.max(cell.right, p.x + p.width);
    }
    // A list mark or number with a wide space after it is not a cell.
    if (cells.length < 2 || BULLET.test(`${joinPieces(cells[0].parts)} `)) return [];
    const out = cells.map((c) => ({ x: c.x, right: c.right, text: joinPieces(c.parts) }));
    return rtl ? out.reverse() : out;
  }
  const BULLET = /^([\uE000-\uF8FF•●○■□▪▫◦‣⁃–*-]|\d{1,2}[.)]|\(?[a-z]\))\s/;
  const letters = (parts, rtl) => parts.reduce((n, p) => n + (Boolean(p.rtl) === rtl ? (p.str.match(/\p{L}/gu) || []).length : 0), 0);
  function joinPieces(parts) {
    parts = letters(parts, true) > letters(parts, false) ? rightToLeft(parts) : turnArabicWords(parts);
    let text = '', last = null;
    for (const p of parts) {
      const space = last ? Math.max(p.x - last.x - last.width, last.x - p.x - p.width) : 0;
      text += (space > p.size * 0.2 && !/\s$/.test(text) && !/^\s/.test(p.str) ? ' ' : '') + p.str;
      last = p;
    }
    // Some PDFs name the drawn shape of an Arabic letter, not the letter.
    text = text.replace(/[\uFC5E-\uFC63\uFE70-\uFE7F]/g, (mark) => mark.normalize('NFKC').replace(/ /g, '')); // a vowel mark alone
    return text.replace(/[\uFB50-\uFDFF\uFE70-\uFEFC]+/g, (shapes) => shapes.normalize('NFKC')).replace(/\s+/g, ' ').trim();
  }
  // Arabic words inside an English line, drawn letter by letter from the left
  function turnArabicWords(parts) {
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      let end = i;
      for (let j = i; j < parts.length && (parts[j].rtl || !/[\p{L}\p{N}]/u.test(parts[j].str)) && (j === i || parts[j].x > parts[j - 1].x); j++) if (parts[j].rtl) end = j;
      if (parts[i].rtl && end > i) { out.push(...parts.slice(i, end + 1).reverse()); i = end; } else out.push(parts[i]);
    }
    return out;
  }
  // Reading order: from the right, except for numbers and Latin words, which run to the right.
  const VOWEL_MARK = /^[\s\p{M}\uFC5E-\uFC63\uFE70-\uFE7F]*[\p{M}\uFC5E-\uFC63\uFE70-\uFE7F]\s*$/u;
  // Vowel marks are drawn on their own, over the letter they belong to. They are written right after it.
  function withVowels(parts) {
    const bases = parts.filter((p) => !VOWEL_MARK.test(p.str) && (p.str.trim() || p.width > 0.5)).map((p) => ({ ...p }));
    for (const mark of parts.filter((p) => VOWEL_MARK.test(p.str))) {
      const under = bases.filter((b) => b.str.trim() && b.x <= mark.x + mark.size * 0.1).sort((a, b) => b.x - a.x)[0];
      if (under) under.str += mark.str.trim();
    }
    return bases;
  }
  function rightToLeft(parts) {
    parts = withVowels(parts);
    const out = [];
    let run = []; // a stretch of numbers or Latin text, with the spaces inside it
    const flush = () => {
      const tail = [];
      while (run.length && !/[\p{L}\p{N}]/u.test(run.at(-1).str)) tail.unshift(run.pop());
      out.push(...run.reverse(), ...tail);
      run = [];
    };
    for (const p of [...parts].sort((a, b) => b.x - a.x)) {
      if (!p.rtl && (/[\p{L}\p{N}]/u.test(p.str) || run.length)) run.push(p);
      else { flush(); out.push(p); }
    }
    flush();
    return out;
  }

  // Hindi and Tamil: some vowel signs are drawn before their letter but written after it, and some PDFs keep
  // the drawn order. Such a sign then often follows something that is not a letter, which is never right.
  const DRAWN_FIRST = [
    [/(\u093F)((?:[\u0915-\u0939\u0958-\u095F]\u093C?\u094D)*[\u0915-\u0939\u0958-\u095F]\u093C?)/g, /(^|[^\0\u0915-\u0939\u0958-\u095F\u093C])\u093F/g, /\u093F/g],
    [/([\u0BC6-\u0BC8])([\u0B95-\u0BB9])/g, /(^|[^\0\u0B95-\u0BB9])[\u0BC6-\u0BC8]/g, /[\u0BC6-\u0BC8]/g],
  ];
  function orderVowels(blocks) {
    const all = blocks.map((b) => b.text).join('\n');
    for (const [move, wrong, any] of DRAWN_FIRST) {
      if ((all.match(wrong) || []).length < 0.2 * (all.match(any) || []).length || !wrong.test(all)) continue;
      const fix = (text) => text.replace(move, '$2$1').normalize('NFC');
      for (const b of blocks) { b.text = fix(b.text); if (b.table) b.table = b.table.map((row) => row.map(fix)); }
    }
    return blocks;
  }

  // Some fonts name the Persian or Urdu form of a letter in Arabic text. The voices pronounce those differently.
  function arabicLetters(blocks) {
    if (blocks.some((b) => /[پچژگکٹڈڑںےۓ]/.test(b.text))) return blocks; // it is Persian or Urdu
    const fix = (text) => text.replace(/\u06BE/g, '\u0647').replace(/\u06CC/g, '\u064A');
    for (const b of blocks) { b.text = fix(b.text); if (b.table) b.table = b.table.map((row) => row.map(fix)); }
    return blocks;
  }

  // Page numbers, and headers or footers that repeat at the same height on several pages. Only the first and
  // last lines of a page can be those: a year or an amount alone on a line elsewhere is part of the text.
  function dropRepeats(pages, body) {
    const height = (l) => Math.round(l.y / 4);
    const shape = (l) => `${height(l)}|${l.text.replace(/\d+/g, '#')}`;
    const atEdge = (lines, i) => i < 3 || i >= lines.length - 3;
    const same = new Map(), numbered = new Map();
    const add = (map, key, page) => map.set(key, (map.get(key) || new Set()).add(page));
    // A number that goes up with the pages is a page number: alone, as "page 3" or "3 of 9", or beside a long title.
    // where the number stands apart from it. "Day 1" and "Exercise number 1" are part of the text.
    const counters = (l, page) => (l.size > body * 1.2 || !(/^\W*(page|p\.?)?\s*\d+(\s*(of|\/)\s*\d+)?\W*$/i.test(l.text) || (l.text.replace(/[\d\s]/g, '').length > 12 && (l.cells.some((c) => /^\d+$/.test(c.text)) || /^\d+\s*[|·•–—-]|[|·•–—-]\s*(page\s*)?\d+$|\bpage\s+\d+/i.test(l.text)))) ? [] : (l.text.match(/\d{1,4}/g) || []).map((n, i) => `${shape(l)}|${i}|${n - page}`));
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

  // Rows below each other whose cells stand in the same columns. Returns { rows, end } or null.
  function readTable(lines, start) {
    if ((lines[start].cells || []).length < 2) return null;
    const columns = lines[start].cells.map((c) => ({ x: c.x, right: c.right }));
    const columnOf = (cell) => columns.findIndex((c) => Math.min(c.right, cell.right) - Math.max(c.x, cell.x) > -1);
    const rows = [lines[start].cells.map((c) => c.text)];
    let end = start, full = 1;
    for (let i = start + 1; i < lines.length; i++) {
      const l = lines[i], step = lines[i - 1].y - l.y;
      const cells = l.cells.length ? l.cells : [{ x: l.x, right: l.right, text: l.text }];
      const places = cells.map(columnOf);
      if (step <= 0 || step > l.size * 4 || places.includes(-1) || new Set(places).size < places.length) break;
      // Only some of the columns, close under the row: its text goes on.
      const goesOn = cells.length < columns.length && step < l.size * 1.4 && (places[0] > 0 || cells.length < 2);
      if (cells.length < 2 && !goesOn) break;
      if (!goesOn) { rows.push(columns.map(() => '')); full++; }
      cells.forEach((c, n) => {
        const row = rows.at(-1), at = places[n];
        row[at] = row[at] ? `${row[at]} ${c.text}` : c.text;
        columns[at].x = Math.min(columns[at].x, c.x);
        columns[at].right = Math.max(columns[at].right, c.right);
      });
      end = i;
    }
    return full > 1 ? { rows, end } : null;
  }

  // In a paragraph a line ends because the next word did not fit. Where it did fit, as in an address, the lines
  // were ended on purpose. Returns the lines that start on purpose, judged by the lines around them.
  function hardBreaks(lines, width) {
    const found = new Set();
    let group = [];
    const judge = () => {
      const room = Math.max(...group.map((l) => l.right - l.x));
      const fitted = group.some((l, i) => {
        const before = group[i - 1];
        if (!before || /^\p{Ll}/u.test(l.text) || /[.!?:।؟۔]["'”’)]*$/.test(before.text)) return false;
        const word = l.text.split(' ')[0].length + 1;
        return before.right - before.x + word * ((l.right - l.x) / l.text.length) < room;
      });
      if (room >= width * 0.75 || fitted) group.forEach((l) => found.add(l));
      group = [];
    };
    for (const l of lines) {
      const before = group.at(-1);
      if (before && (Math.abs(before.x - l.x) > l.size || Math.abs(before.size - l.size) > 1 || before.y - l.y > l.size * 1.9 || before.y < l.y)) judge();
      group.push(l);
    }
    if (group.length) judge();
    return found;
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
    const words = new Set(all.flatMap((l) => l.text.toLowerCase().match(/[\p{L}-]+/gu) || []));
    const blocks = [];
    let last = null; // the previous line
    for (const lines of pages) {
      let newPage = true;
      const hard = hardBreaks(lines, width);
      for (let i = 0; i < lines.length; i++) {
        const table = readTable(lines, i);
        if (table) {
          blocks.push({ heading: false, table: table.rows, text: table.rows.map((row) => row.join(' | ')).join('\n') });
          i = table.end;
          last = null; // nothing after a table goes on in it
          newPage = false;
          continue;
        }
        const l = lines[i];
        const heading = l.size > body * 1.2 && l.text.length < 200;
        const block = blocks.at(-1);
        const bullet = BULLET.test(l.text);
        const ended = last && /[.!?:।؟۔]["'”’)]*$/.test(last.text);
        const short = last && last.right - last.x < width * 0.75;
        const gap = last && !newPage && last.y - l.y > Math.max(Math.max(l.size, last.size) * 1.9, pitch > body * 1.9 ? pitch * 1.35 : 0);
        // An address or a short list: the next word would have fitted on the line before.
        const broken = short && last.right - last.x < width * 0.6 && hard.has(l) && !/^\p{Ll}/u.test(l.text) && !/-$/.test(last.text);
        const joins = block && last && !bullet && heading === block.heading && Math.abs(l.size - last.size) < body * 0.15
          && !gap && !(heading && newPage) && !(broken && !heading && !newPage) && !(ended && (short || newPage)) && (heading || !short || !ended);
        if (joins) {
          const hyphen = /\p{Ll}-$/u.test(last.text) && /^\p{Ll}/u.test(l.text);
          // "well-" + "known" keeps its hyphen when the document writes it that way, or after "well" and "self".
          const parts = hyphen && [last.text.match(/[\p{L}-]+$/u)[0].toLowerCase(), l.text.match(/^\p{L}+/u)[0].toLowerCase()];
          const compound = parts && (/^(well|self)-$/.test(parts[0]) || words.has(parts[0] + parts[1]));
          block.text = compound ? block.text + l.text : hyphen ? block.text.slice(0, -1) + l.text : `${block.text} ${l.text}`;
        } else blocks.push({ heading, text: l.text });
        last = l;
        newPage = false;
      }
    }
    return arabicLetters(orderVowels(blocks));
  }

  return { toBlocks };
});
