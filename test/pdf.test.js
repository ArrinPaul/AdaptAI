const test = require('node:test');
const assert = require('node:assert/strict');
const { toBlocks } = require('../extension/pdf/layout.js');

const line = (str, y, { x = 50, width = 400, size = 10 } = {}) => ({ str, x, y, width, size, eol: true });

test('lines become paragraphs and headings, and split words are joined', () => {
  assert.deepEqual(toBlocks([[
    line('A Study of Reading', 700, { size: 20, width: 200 }),
    line('Many people find long lines of text diffi-', 660), line('cult to follow, so spacing matters.', 648, { width: 200 }),
    line('A second paragraph starts here and runs on', 624), line('to another line.', 612, { width: 90 }),
  ]]), [
    { heading: true, text: 'A Study of Reading' },
    { heading: false, text: 'Many people find long lines of text difficult to follow, so spacing matters.' },
    { heading: false, text: 'A second paragraph starts here and runs on to another line.' },
  ]);
});

test('a sentence that crosses a page is joined; repeated headers and page numbers go', () => {
  const page = (n, a) => [line('Journal of Reading', 780), line(a, 600), line(String(n), 20, { width: 5 })];
  assert.deepEqual(toBlocks([page(1, 'This sentence carries on'), page(2, 'across the page break.'), page(3, 'A new one.')]).map((b) => b.text),
    ['This sentence carries on across the page break.', 'A new one.']);
});

test('pieces on one line are joined, list items stay apart, and an empty page is fine', () => {
  const [a] = toBlocks([[{ str: 'Two', x: 50, y: 700, width: 20, size: 10 }, { str: 'pieces', x: 75, y: 700, width: 30, size: 10, eol: true }]]);
  assert.equal(a.text, 'Two pieces');
  assert.equal(toBlocks([[line('• First thing to do', 700), line('• Second thing to do', 688)]]).length, 2);
  assert.deepEqual(toBlocks([[], []]), []);
});

test('chapter titles, years, double spacing, lists, addresses and compound words survive', () => {
  const texts = (pages) => toBlocks(pages).map((b) => b.text);
  const chapter = (n) => [line(`Chapter ${n}`, 700, { size: 20, width: 90 }), line(`Text number ${'one two three'.split(' ')[n - 1]} fills a whole line,`, 660), line(`and ${'some lots loads'.split(' ')[n - 1]} more.`, 648), line(String(n), 20, { width: 5 })];
  assert.deepEqual(texts([chapter(1), chapter(2), chapter(3)]).filter((x) => /^(Chapter )?\d$/.test(x)), ['Chapter 1', 'Chapter 2', 'Chapter 3']);
  assert.ok(texts([[line('It was founded in', 700), line('a small town, long ago', 688), line('and opened again in', 676), line('1945', 664, { width: 20 }), line('after the war had', 652), line('ended for everyone', 640), line('in the country.', 628)]]).join(' ').includes('1945'));
  assert.equal(texts([[line('The first line of a double spaced', 700, { size: 12 }), line('paragraph goes on for three whole', 672, { size: 12 }), line('lines before it ends.', 644, { size: 12 })]]).length, 1);
  assert.equal(texts([[line('● One', 700, { width: 40 }), line('- Two', 688, { width: 40 }), line('a) Three', 676, { width: 40 })]]).length, 3);
  assert.deepEqual(texts([[line('Send your letter to the address that follows now', 700), line('Jane Doe', 676, { width: 60 }), line('12 High Street', 664, { width: 80 }), line('Springfield', 652, { width: 70 })]]).slice(1), ['Jane Doe', '12 High Street', 'Springfield']);
  assert.match(texts([[line('This is a well-', 700), line('known fact.', 688)]])[0], /well-known/);
});

test('right-to-left lines stay whole', () => {
  const piece = (str, x, width) => ({ str, x, y: 700, width, size: 10, rtl: true });
  assert.deepEqual(toBlocks([[piece('مرحبا', 300, 40), piece('بكم', 270, 27), { ...piece('هنا', 240, 27), eol: true }]]).map((b) => b.text), ['مرحبا بكم هنا']);
});
