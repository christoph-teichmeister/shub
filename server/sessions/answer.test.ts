// Screens as Claude Code 2.1.358 draws them; the fake dialog behaves as the real one did under tmux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AskedQuestion } from '../../shared/api.ts';
import { answerQuestions, checkAnswers, dialogOnScreen, readQuestion } from './answer.ts';

const RULE = '─'.repeat(60);
const fruit: AskedQuestion = { question: 'Which fruit do you want?', multiSelect: true, options: ['Apple', 'Pear'] };
const pet: AskedQuestion = { question: 'Which pet do you want?', multiSelect: false, options: ['Cat', 'Dog'] };

test('a dialog is on screen only without the input box', () => {
  assert.ok(dialogOnScreen(`${RULE}\n Trust this folder?\n ❯ No\n enter to confirm · esc to cancel\n\n`));
  assert.ok(dialogOnScreen(`${RULE}\n ↑/↓ to navigate · space to toggle · esc to\n cancel\n`), 'wrapped footer');
  assert.ok(!dialogOnScreen(`● the footer says esc to cancel\n${RULE}\n❯ \n${RULE}\n  ⏵⏵ auto mode on\n`));
  assert.ok(!dialogOnScreen(`✻ Working… (esc to interrupt)\n${RULE}\n❯ \n${RULE}\n`));
  assert.ok(!dialogOnScreen('$ ls\n$ '));
});

test('one answer per question, a single choice has exactly one', () => {
  assert.deepEqual(checkAnswers([fruit, pet], [{ picked: [0], other: ' fig\n1 ' }, { picked: [1] }]), [
    { picked: [0], other: 'fig 1' },
    { picked: [1] },
  ]);
  for (const bad of [[{ picked: [] }], [{ picked: [2] }], [{ picked: ['0'] }], [], null]) {
    assert.throws(() => checkAnswers([fruit], bad), /answers/);
  }
  assert.throws(() => checkAnswers([pet], [{ picked: [0], other: 'x' }]), /answers/);
});

/** The dialog as a state machine: tabs, checkboxes, the text row, the review page. */
function dialog(questions: AskedQuestion[]) {
  const state = questions.map(() => ({ checked: new Set<number>(), other: '', chosen: -1 }));
  let tab = 0;
  let cursor = 0;
  let done = false;
  const tabs = questions.length > 1;
  const go = (t: number) => ((tab = t), (cursor = 0), (done = !tabs && t > 0));
  const capture = () => {
    if (done) return `● Answered\n${RULE}\n❯ \n${RULE}\n`;
    if (tab === questions.length) return `${RULE}\n  ❯ 1. Submit answers\n    2. Cancel\n  esc to cancel\n`;
    const q = questions[tab];
    const s = state[tab];
    const rows = [...q.options, s.other || 'Type something else'].map((label, i) => {
      const box = q.multiSelect ? (s.checked.has(i) ? '[✔] ' : '[ ] ') : '';
      const mark = !q.multiSelect && s.chosen === i ? ' ✔' : '';
      return `  ${cursor === i ? '❯' : ' '} ${i + 1}. ${box}${label}${mark}\n         about it`;
    });
    if (q.multiSelect) rows.push(`  ${cursor === q.options.length + 1 ? '❯' : ' '}    Next`);
    return `${RULE}\n  ${q.question}\n${rows.join('\n')}\n  ↑/↓ to navigate · esc to cancel\n`;
  };
  const onText = () => tab < questions.length && cursor === questions[tab].options.length;
  const key = (name: string) => {
    const q = questions[tab];
    if (name === 'Up') cursor--;
    else if (name === 'Down') cursor++;
    else if (name === 'Left') void (!onText() && go(tab - 1));
    else if (name === 'Enter') {
      if (!q.multiSelect) state[tab].chosen = cursor;
      go(tab + 1);
    } else if (tab === questions.length) {
      assert.equal(name, '1');
      done = true;
    } else if (onText()) assert.fail(`key ${name} typed into the text row`);
    else {
      const n = Number(name) - 1;
      assert.ok(n >= 0 && n < q.options.length, `unexpected key ${name}`);
      if (!q.multiSelect) {
        state[tab].chosen = n;
        go(tab + 1);
      } else if (!state[tab].checked.delete(n)) state[tab].checked.add(n);
    }
  };
  const type = (text: string) => {
    assert.ok(onText(), 'typed outside the text row');
    state[tab].other += text;
    if (questions[tab].multiSelect) state[tab].checked.add(cursor);
  };
  const result = () =>
    questions.map((q, i) => {
      const s = state[i];
      if (!q.multiSelect) return s.chosen === q.options.length ? s.other : q.options[s.chosen];
      return [...s.checked]
        .sort()
        .map((n) => q.options[n] ?? s.other)
        .join(', ');
    });
  return { capture, key, type, result, isDone: () => done };
}

test('answers every dialog shape', async () => {
  const cases: [AskedQuestion[], { picked: number[]; other?: string }[], string[]][] = [
    [[pet], [{ picked: [1] }], ['Dog']],
    [[pet], [{ picked: [], other: 'fish 2' }], ['fish 2']],
    [[fruit], [{ picked: [0, 1] }], ['Apple, Pear']],
    [[fruit], [{ picked: [1], other: 'fig 1' }], ['Pear, fig 1']],
    [
      [fruit, pet],
      [{ picked: [0] }, { picked: [], other: 'ant' }],
      ['Apple', 'ant'],
    ],
  ];
  for (const [questions, answers, expected] of cases) {
    const d = dialog(questions);
    await answerQuestions(d, questions, answers);
    assert.deepEqual(d.result(), expected);
    assert.ok(d.isDone());
  }
});

test('starts over when the terminal got further', async () => {
  const d = dialog([fruit, pet]);
  for (const k of ['1', 'Down', 'Down', 'Down', 'Enter', '1']) d.key(k); // already on the review page
  await answerQuestions(d, [fruit, pet], [{ picked: [1] }, { picked: [1] }]);
  assert.deepEqual(d.result(), ['Pear', 'Dog']);
});

test('reads a wrapped question behind its gutter', () => {
  const q = { ...pet, question: 'Which of these two animals do you want to keep as a pet at home?' };
  const screen = `${RULE}
  Ask · Pet

  │ Which of these two animals do you want to
  │ keep as a pet at home?
  ❯ 1. Cat
    2. Dog
    3. Type something else

  ↑/↓ to navigate · enter to select · esc to cancel
`;
  assert.equal(readQuestion(screen, q)?.cursor, 1);
});

test('gives up, typing nothing, on leftover text or a different question', async () => {
  const d = dialog([fruit]);
  d.key('Down');
  d.key('Down');
  d.type('Right111');
  await assert.rejects(answerQuestions(d, [fruit], [{ picked: [0] }]), /typed text: answer in the terminal/);
  assert.equal(readQuestion(dialog([pet]).capture(), fruit), null);
});
