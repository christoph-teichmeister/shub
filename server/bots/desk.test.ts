import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { addTodo, openCount, parseDesk, readDesk, removeTodo } from './desk.ts';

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

test('to-dos are their own list, apart from the decisions', () => {
  const desk = parseDesk(
    [
      '## Für dich',
      '- Ship it?',
      '## Zu tun',
      '- Upload the photo',
      '  Landscape is fine.',
      '',
      '  - front door',
      '- [ ] Confirm the mail (a/b)',
      '- [x] Already done',
      '  its note',
      'Nothing else.',
    ].join('\n'),
  );
  assert.equal(desk.decisions.length, 1);
  assert.deepEqual(desk.todos, [
    { text: 'Upload the photo', note: 'Landscape is fine.\n- front door' },
    { text: 'Confirm the mail (a/b)', note: '' },
  ]);
  assert.equal(openCount(desk), 3);
  desk.todos[0]!.later = true;
  assert.equal(openCount(desk), 2);
  // A desk from before has none.
  assert.deepEqual(parseDesk('## Für dich\n- Ship it?').todos, []);
});

test('references after the choices keep the card and its buttons', () => {
  const line = (item: string) => parseDesk(`## Für dich\n- ${item}`).decisions[0];
  assert.deepEqual(line('Which side wins? (Remote / Abort) (#12)'), {
    question: 'Which side wins? (#12)',
    choices: ['Remote', 'Abort'],
    advice: '',
  });
  assert.deepEqual(line('Merge it? (Yes / No) ([PR](https://example.com/a/b))')?.choices, ['Yes', 'No']);
  assert.deepEqual(line('Keep the path (a/b)? (Keep / Drop) [[Old notes]]')?.choices, ['Keep', 'Drop']);
  assert.deepEqual(line('Close it? (#12)'), { question: 'Close it? (#12)', choices: ['Ja', 'Nein'], advice: '' });
});

test('no desk, and a desk that is a link elsewhere, read as none', () => {
  assert.equal(readDesk(root), null);
  writeFileSync(join(root, 'secret'), '## Vorbereitet\nsecret');
  symlinkSync(join(root, 'secret'), join(root, 'desk.md'));
  assert.equal(readDesk(root), null);
});

test('the user\'s own to-dos go under "Zu tun" and come off again, the rest of the desk stays', () => {
  const dir = mkdtempSync(join(root, 'add-'));
  const text = () => readFileSync(join(dir, 'desk.md'), 'utf8');
  assert.ok(addTodo(dir, 'First', ''));
  assert.equal(text(), '# Desk\n\n## Zu tun\n- First <!-- user -->\n');

  const before = '# Desk\n## Für dich\n- Ship it?\n\n## In Arbeit\n- topic\n';
  writeFileSync(join(dir, 'desk.md'), before);
  assert.ok(addTodo(dir, 'Mine', 'why\n\nmore'));
  assert.ok(addTodo(dir, 'Also', ''));
  assert.deepEqual(readDesk(dir)!.todos, [
    { text: 'Mine', note: 'why\nmore', mine: true },
    { text: 'Also', note: '', mine: true },
  ]);
  assert.equal(readDesk(dir)!.working, '- topic');
  assert.ok(removeTodo(dir, 'Mine'));
  assert.ok(removeTodo(dir, 'Also'));
  assert.ok(!removeTodo(dir, 'Also'));
  assert.equal(text(), '# Desk\n## Für dich\n- Ship it?\n\n## Zu tun\n\n## In Arbeit\n- topic\n');

  rmSync(join(dir, 'desk.md'));
  symlinkSync(join(root, 'elsewhere.md'), join(dir, 'desk.md'));
  assert.ok(!addTodo(dir, 'x', ''));
});
