import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readFrom } from './tokens.ts';

const file = join(mkdtempSync(join(tmpdir(), 'shub-tokens-')), 't.jsonl');

test('readFrom walks a file in chunks cut at line ends', () => {
  writeFileSync(file, 'aaaa\nbbbb\ncc');
  let r = readFrom(file, 0, 7);
  assert.deepEqual(r, { text: 'aaaa\n', offset: 5 });
  r = readFrom(file, r.offset, 7);
  assert.deepEqual(r, { text: 'bbbb\n', offset: 10 });
  assert.deepEqual(readFrom(file, 10, 7), { text: '', offset: 10 }); // partial last line waits
});

test('a line longer than the chunk still gets read', () => {
  writeFileSync(file, `${'x'.repeat(30)}\nnext\n`);
  assert.deepEqual(readFrom(file, 0, 8), { text: `${'x'.repeat(30)}\n`, offset: 31 });
});

test('a truncated file restarts at 0', () => {
  writeFileSync(file, 'ab\n');
  assert.equal(readFrom(file, 99).offset, 0);
});
