import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripInline } from '../shared/inline.ts';
import { formatted, linkify, spans } from '../web/src/lib/draft.ts';
import { parseMarkdown } from '../web/src/lib/markdown.ts';

test('release notes: headings, one list per run of items, paragraphs, code and PR links', () => {
  const md = '### Fixes\n\n- park a `session` (#58)\n- other\n\nChanges since\nv1.';
  assert.deepEqual(parseMarkdown(md), [
    { kind: 'heading', level: 3, text: [{ text: 'Fixes' }] },
    {
      kind: 'list',
      items: [
        [{ text: 'park a ' }, { text: 'session', code: true }, { text: ' (' }, { text: '#58', pr: 58 }, { text: ')' }],
        [{ text: 'other' }],
      ],
    },
    { kind: 'p', text: [{ text: 'Changes since' }, { text: ' ' }, { text: 'v1.' }] },
  ]);
});

test('links: bare URLs and [text](url) are links, only http(s), the rest stays as written', () => {
  const url = 'https://example.com/a/pull/5';
  assert.deepEqual(linkify(`see **PR** (${url}).`), [
    { text: 'see **PR** (' },
    { text: url, href: url },
    { text: ').' },
  ]);
  assert.deepEqual(linkify(`[docs](https://x.test/a_(b)) and https://x.test/y_(z), [no](javascript:alert)`), [
    { text: 'docs', href: 'https://x.test/a_(b)' },
    { text: ' and ' },
    { text: 'https://x.test/y_(z)', href: 'https://x.test/y_(z)' },
    { text: ', [no](javascript:alert)' },
  ]);
  assert.deepEqual(spans(`**at ${url}**, [${url}](https://x.test) \`${url}\``), [
    { text: 'at ', bold: true },
    { text: url, bold: true, href: url },
    { text: ', ' },
    { text: url, href: 'https://x.test' },
    { text: ' ' },
    { text: url, code: true },
  ]);
});

test('chat formatting: emphasis works, globs, paths and file_names stay as written', () => {
  const same = 'my_file_name.ts, src/*.ts and test/*.ts, **/*.js or **/*.ts, *.a *.b, 2*3*4, a/_x_/b, __init__.py';
  assert.equal(stripInline(same), same);
  assert.equal(stripInline('**a** *b* _c_ ~~d~~, *e*.'), 'a b c d, e.');
  assert.deepEqual(formatted('*hi*\n```\n**raw** `x`\n```\n~~no~~'), [
    { text: 'hi', italic: true },
    { text: '\n' },
    { text: '```\n**raw** `x`\n```' },
    { text: '\n' },
    { text: 'no', strike: true },
  ]);
});
