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
