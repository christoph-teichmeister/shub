import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDraft, spans, toggleTask } from '../web/src/lib/draft.ts';
import { countWords, cutWords } from '../web/src/lib/typing.ts';

test('inline: code, nested bold and italic, strike, and links that are http(s) only', () => {
  assert.deepEqual(spans('a **b *c* b** `d` ~~e~~'), [
    { text: 'a ' },
    { text: 'b ', bold: true },
    { text: 'c', bold: true, italic: true },
    { text: ' b', bold: true },
    { text: ' ' },
    { text: 'd', code: true },
    { text: ' ' },
    { text: 'e', strike: true },
  ]);
  assert.deepEqual(spans('see [the **post**](https://x.test/a) or [bad](javascript:x)'), [
    { text: 'see ' },
    { text: 'the ', href: 'https://x.test/a' },
    { text: 'post', href: 'https://x.test/a', bold: true },
    { text: ' or ' },
    { text: '[bad](javascript:x)' },
  ]);
  // snake_case and a lone star are no emphasis; "#58" is no PR link here.
  assert.deepEqual(spans('my_var_name 2 * 3 #58'), [{ text: 'my_var_name 2 * 3 #58' }]);
});

test('blocks: headings, paragraphs, nested and task lists, ordered lists, quotes, code, rules', () => {
  const md = [
    '# Title',
    'one',
    'two',
    '',
    '- a',
    '  - b',
    '- [x] done',
    '1. first',
    '2) second',
    '> quoted',
    '> more',
    '```ts',
    '# not a heading',
    '```',
    '---',
  ].join('\n');
  assert.deepEqual(parseDraft(md), [
    { kind: 'heading', level: 1, text: [{ text: 'Title' }] },
    { kind: 'p', text: [{ text: 'one' }, { text: ' ' }, { text: 'two' }] },
    {
      kind: 'list',
      ordered: false,
      items: [
        { text: [{ text: 'a' }], depth: 0 },
        { text: [{ text: 'b' }], depth: 1 },
        { text: [{ text: 'done' }], depth: 0, checked: true, line: 6 },
      ],
    },
    {
      kind: 'list',
      ordered: true,
      items: [
        { text: [{ text: 'first' }], depth: 0 },
        { text: [{ text: 'second' }], depth: 0 },
      ],
    },
    { kind: 'quote', blocks: [{ kind: 'p', text: [{ text: 'quoted' }, { text: ' ' }, { text: 'more' }] }] },
    { kind: 'code', text: '# not a heading', lang: 'ts' },
    { kind: 'rule' },
  ]);
});

test('toggleTask flips only task lines, keeps the rest, ignores code fences', () => {
  const md = ['- [ ] a', '  * [X] b', '```', '- [ ] code', '```', '- plain [ ] x', '1. [x] n'].join('\n');
  const items = parseDraft(md).flatMap((b) => (b.kind === 'list' ? b.items : []));
  assert.deepEqual(
    items.filter((i) => i.line !== undefined).map((i) => i.line),
    [0, 1, 6],
  );
  assert.equal(toggleTask(md, 0).split('\n')[0], '- [x] a');
  assert.equal(toggleTask(md, 1).split('\n')[1], '  * [ ] b');
  assert.equal(toggleTask(md, 6).split('\n')[6], '1. [ ] n');
  assert.equal(toggleTask(toggleTask(md, 0), 0), md);
  for (const n of [2, 5, 99]) assert.equal(toggleTask(md, n), md);
  assert.equal(toggleTask('- [ ] a\r\nb', 0), '- [x] a\r\nb');
});

test('tables: header, rule and rows, with alignment, escaped pipes, links in cells and ragged rows', () => {
  const md = 'Totals:\n| Fruit | Count |\n|:--|--:|\n| [kiwi](https://x.test/k) | 2 |\n| a \\| b |\nafter';
  assert.deepEqual(parseDraft(md), [
    { kind: 'p', text: [{ text: 'Totals:' }] },
    {
      kind: 'table',
      align: ['left', 'right'],
      head: [[{ text: 'Fruit' }], [{ text: 'Count' }]],
      rows: [
        [[{ text: 'kiwi', href: 'https://x.test/k' }], [{ text: '2' }]],
        [[{ text: 'a | b' }], []],
      ],
    },
    { kind: 'p', text: [{ text: 'after' }] },
  ]);
  assert.equal(parseDraft('a | b\n---')[1].kind, 'rule');
  assert.equal(parseDraft('| a | b |\n|--')[0].kind, 'p'); // rule row still streaming in
});

test('tables type in word by word with all columns from the start', () => {
  const blocks = parseDraft('| a | b |\n|---|---|\n| c | d |\n| e | f |');
  assert.equal(countWords(blocks), 6);
  assert.deepEqual(cutWords(blocks, 3), [
    { ...blocks[0], head: [[{ text: 'a' }], [{ text: 'b' }]], rows: [[[{ text: 'c' }], []]] },
  ]);
});

test('a quote holds Markdown of its own: blocks, nested quotes, task lines, typing', () => {
  const md = ['> ## T', '>', '> - [ ] a', '> | x |', '> |---|', '> ```', '> # code', '> ```', '> > deep'].join('\n');
  const [quote] = parseDraft(md);
  assert.ok(quote.kind === 'quote');
  assert.deepEqual(
    quote.blocks.map((b) => b.kind),
    ['heading', 'list', 'table', 'code', 'quote'],
  );
  assert.equal(toggleTask(md, 2).split('\n')[2], '> - [x] a');
  assert.ok(quote.blocks[1].kind === 'list' && quote.blocks[1].items[0].line === 2);
  assert.equal(countWords([quote]), 6);
  assert.equal(countWords(cutWords([quote], 3)), 3);
});

test('ordered lists keep counting across blank lines, item paragraphs, text between them and in quotes', () => {
  const lists = (md: string) => parseDraft(md).filter((b) => b.kind === 'list');
  const [one, ...rest] = lists('1. apple\n\n1. pear\n  still pear\n\n  more pear\n\n1. plum');
  assert.equal(rest.length, 0);
  assert.equal(one.items.length, 3);
  assert.equal(one.items[1].text.map((s) => s.text).join(''), 'pear still pear\nmore pear');
  assert.deepEqual(
    lists('1. apple\n\nbetween\n\n2. pear').map((l) => l.start),
    [undefined, 2],
  );
  const [quote] = parseDraft('> 3. fig\n>\n> 4. kiwi');
  assert.ok(quote.kind === 'quote' && quote.blocks[0].kind === 'list');
  assert.equal(quote.blocks[0].start, 3);
  assert.equal(quote.blocks[0].items.length, 2);
});
