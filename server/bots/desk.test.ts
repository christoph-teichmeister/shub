import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseDesk, readDesk } from './desk.ts';

const root = mkdtempSync(join(tmpdir(), 'shub-desk-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('the desk is split into decisions and sections', () => {
  const desk = parseDesk(
    [
      '# Desk',
      'Stand: 2026-01-05 09:30',
      '## Für dich',
      '- Ship the draft? (Ship / Wait for review)',
      '  Recommendation: wait.',
      '  The tests are still running.',
      '- Keep the old path a/b? (Keep a/b / Drop)',
      '- Rename it?',
      '- A fourth one? (x/y)',
      '## Vorbereitet',
      '- draft',
      '## In Arbeit',
      '## Zurufe',
      '- "tidy up": done',
    ].join('\r\n'),
  );
  assert.equal(desk.updated, '2026-01-05 09:30');
  assert.deepEqual(desk.decisions, [
    {
      question: 'Ship the draft?',
      choices: ['Ship', 'Wait for review'],
      advice: 'Recommendation: wait.\nThe tests are still running.',
    },
    { question: 'Keep the old path a/b?', choices: ['Keep a/b', 'Drop'], advice: '' },
    { question: 'Rename it?', choices: ['Ja', 'Nein'], advice: '' },
  ]);
  assert.equal(desk.notes, '- A fourth one? (x/y)');
  assert.equal(desk.prepared, '- draft');
  assert.equal(desk.working, '');
  // Desks written before keep a "Zurufe" section: it is left out.
  assert.ok(!JSON.stringify(desk).includes('tidy up'));
  assert.deepEqual(parseDesk('## Für dich\nNothing open.').decisions, []);
});

test('no desk, and a desk that is a link elsewhere, read as none', () => {
  assert.equal(readDesk(root), null);
  writeFileSync(join(root, 'secret'), '## Vorbereitet\nsecret');
  symlinkSync(join(root, 'secret'), join(root, 'desk.md'));
  assert.equal(readDesk(root), null);
});
