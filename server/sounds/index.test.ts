import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SOUND_MAX } from '../../shared/api.ts';
import { deleteSound, listSounds, saveSound } from './index.ts';

test('only audio files under plain names are stored and deleted', () => {
  const root = mkdtempSync(join(tmpdir(), 'shub-sounds-'));
  const dir = join(root, 'sounds');
  const wav = Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1');
  saveSound(dir, 'ding.wav', wav);
  saveSound(dir, 'Bell 2.MP3', Buffer.from('ID3\x04', 'latin1'));
  assert.deepEqual(listSounds(dir), ['Bell 2.MP3', 'ding.wav']);

  assert.throws(() => saveSound(dir, 'ding.wav', wav), { status: 409 });
  for (const name of ['../out.wav', 'a/b.wav', 'a\\b.wav', '.hidden.wav', 'run.sh', 'x.constructor', '']) {
    assert.throws(() => saveSound(dir, name, wav), { status: 400 }, name);
  }
  assert.throws(() => saveSound(dir, 'text.wav', Buffer.from('#!/bin/sh')), { status: 415 });
  assert.throws(() => saveSound(dir, 'big.wav', Buffer.concat([wav, Buffer.alloc(SOUND_MAX)])), { status: 413 });

  writeFileSync(join(root, 'outside.wav'), wav);
  assert.throws(() => deleteSound(dir, '../outside.wav'), { status: 400 });
  deleteSound(dir, 'ding.wav');
  assert.throws(() => deleteSound(dir, 'ding.wav'), { status: 404 });
  assert.deepEqual(listSounds(dir), ['Bell 2.MP3']);
});
