import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_COLORS, evenedHex, textOn } from '../web/src/lib/botColor.ts';
import { contrastRatio } from '../web/src/lib/tokens/contrast.ts';

test('text on a bot colour is readable, whatever was picked', () => {
  assert.equal(textOn('#ffee00'), '#000');
  assert.equal(textOn('#101040'), '#fff');
  for (const hex of [...BOT_COLORS.map(([, c]) => c), '#767676', '#808080', '#ff0000', '#00ff00', '#0000ff'])
    assert.ok(contrastRatio(textOn(hex), hex)! >= 4.5, hex);
  // The stage carries white text: a pale pick is darkened for it.
  assert.ok(contrastRatio('#fff', evenedHex('#ffee00'))! > 4.5);
});
