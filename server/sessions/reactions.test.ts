import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readReactions, setReaction, waitingTurns } from './reactions.ts';

test('a reaction is kept until it is taken back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'react-'));
  setReaction(dir, 's1', 'a:0', '👍');
  setReaction(dir, 's1', 'b:0', '😂');
  setReaction(dir, 's1', 'a:0', null);
  assert.deepEqual(readReactions(dir, 's1'), { 'b:0': '😂' });
});

test('a turn waits while a dialog is open, and goes with its reaction', () => {
  let blocked = true;
  const sent: string[] = [];
  const turns = waitingTurns(
    () => blocked,
    (_, text) => sent.push(text),
  );
  turns.put('s1', 'a:0', 'one');
  turns.put('s1', 'b:0', 'two');
  turns.put('s1', 'a:0', null);
  turns.flush('s1');
  assert.deepEqual(sent, []);
  blocked = false;
  turns.flush('s1');
  turns.flush('s1');
  assert.deepEqual(sent, ['two']);
  turns.put('s1', 'c:0', 'three');
  assert.deepEqual(sent, ['two', 'three']);
});
