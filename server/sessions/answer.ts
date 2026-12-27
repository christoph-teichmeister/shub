// Claude's AskUserQuestion dialog, read off the pane and answered key by key. Blind keys break on anything
// unexpected (a tab already answered in the terminal, the cursor on the text row), so every step is checked
// against the screen (dialog layout of Claude Code 2.1.358) and anything else ends in "use the terminal".
import type { AskedQuestion, QuestionAnswer } from '../../shared/api.ts';
import { HttpError } from '../api/router.ts';
import { hasInputBox } from './liveness.ts';

export const OTHER_MAX = 2000;
const WAIT_MS = 4000;
const KEY_GAP_MS = 150;

/** A dialog (question, permission, trust, picker) instead of the input box, from `capture-pane -p`. */
export function dialogOnScreen(screen: string): boolean {
  if (hasInputBox(screen)) return false;
  // The footer wraps in a narrow pane: look at the last lines as one, spaces aside.
  const tail = screen
    .split('\n')
    .filter((l) => l.trim())
    .slice(-5);
  return /esc\s*to\s*(cancel|close|exit|go\s*back)/i.test(tail.join(' '));
}

interface Row {
  n: number;
  checked: boolean;
  label: string;
}

/** What the dialog shows: option rows of the question asked for, and where the cursor is. */
export interface Shown {
  rows: Row[];
  /** An option number, or 'next' for a multi-select's Next / Submit row. */
  cursor: number | 'next' | null;
}

const OPTION = /^\s*(❯)?\s*(\d)\.\s+(?:\[([ ✔x])\]\s*)?(.*)$/;
const NEXT = /^\s*(❯)?\s*(Next|Submit)\s*$/;
// │ is the gutter Claude draws before every line of a long question.
const squash = (s: string) => s.replace(/[\s*_`~#│]+/g, '');

export function readQuestion(screen: string, q: AskedQuestion): Shown | null {
  if (!dialogOnScreen(screen)) return null;
  const lines = screen.split('\n');
  const wanted = squash(q.question).slice(0, 80);
  // The last place the question starts: earlier ones are transcript or old frames.
  let start = -1;
  for (let i = lines.length - 1; i >= 0 && start < 0; i--) {
    if (squash(lines.slice(i).join('')).includes(wanted)) start = i;
  }
  if (start < 0) return null;
  const rows: Row[] = [];
  let cursor: Shown['cursor'] = null;
  for (const line of lines.slice(start)) {
    const option = OPTION.exec(line);
    // Numbers in order only: a description may hold a numbered list.
    if (option && Number(option[2]) === rows.length + 1) {
      // A revisited single choice carries its ✔ behind the label.
      rows.push({ n: rows.length + 1, checked: !!option[3]?.trim(), label: option[4].replace(/\s*✔\s*$/, '').trim() });
      if (option[1]) cursor = rows.length;
    } else if (NEXT.exec(line)?.[1]) cursor = 'next';
  }
  const matches = q.options.every((label, i) => {
    const shown = squash(rows[i]?.label ?? '');
    return !!shown && squash(label).startsWith(shown);
  });
  return matches && rows.length > q.options.length ? { rows, cursor } : null;
}

const onReview = (screen: string) => dialogOnScreen(screen) && /❯?\s*1\.\s*Submit answers/.test(screen);

export interface AnswerPane {
  capture(): string;
  key(name: string): void;
  type(text: string): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const giveUp = (why: string) => new HttpError(409, `${why}: answer in the terminal`);

export async function answerQuestions(
  pane: AnswerPane,
  questions: AskedQuestion[],
  answers: QuestionAnswer[],
): Promise<void> {
  const tabs = questions.length > 1;
  const press = async (key: string) => {
    pane.key(key);
    await sleep(KEY_GAP_MS);
  };
  const until = async <T>(read: (screen: string) => T | null | false, why: string): Promise<T> => {
    for (const end = Date.now() + WAIT_MS; ; await sleep(100)) {
      const found = read(pane.capture());
      if (found) return found;
      if (Date.now() > end) throw giveUp(why);
    }
  };
  const shown = (q: AskedQuestion) =>
    until((s) => readQuestion(s, q), 'The question on screen is not the one shown here');
  /** Walks the cursor down to a row, checking each step. */
  const moveTo = async (q: AskedQuestion, target: number | 'next') => {
    for (let i = 0; i <= q.options.length + 3; i++) {
      if ((await shown(q)).cursor === target) return;
      await press('Down');
    }
    throw giveUp('The cursor does not move as expected');
  };

  // Someone may have moved on in the terminal: go back to the first tab. The text row eats Left, so leave it.
  await until((s) => questions.some((q) => readQuestion(s, q)) || onReview(s), 'Claude’s question is not on screen');
  for (let i = 0; tabs && i <= questions.length && !readQuestion(pane.capture(), questions[0]); i++) {
    const at = questions.map((q) => ({ q, s: readQuestion(pane.capture(), q) })).find((x) => x.s);
    if (at && at.s!.cursor === at.q.options.length + 1) await press('Up');
    await press('Left');
  }

  for (const [i, q] of questions.entries()) {
    const { picked, other } = answers[i];
    const textRow = q.options.length + 1;
    let now = await shown(q);
    if (now.cursor === textRow) {
      await press('Up');
      now = await shown(q);
    }
    if (!/^Type something/i.test(now.rows[textRow - 1].label)) {
      throw giveUp('The dialog already holds typed text');
    }
    if (q.multiSelect) {
      for (const [n] of q.options.entries()) {
        if (now.rows[n].checked !== picked.includes(n)) await press(String(n + 1));
      }
      await until(
        (s) =>
          readQuestion(s, q)
            ?.rows.slice(0, q.options.length)
            .every((r, n) => r.checked === picked.includes(n)),
        'The checkboxes do not match',
      );
    }
    if (other) {
      await moveTo(q, textRow);
      pane.type(other);
      await sleep(KEY_GAP_MS);
      await until(
        (s) => !/^Type something/i.test(readQuestion(s, q)?.rows[textRow - 1].label ?? 'Type something'),
        'The text did not arrive',
      );
    }
    if (q.multiSelect) {
      await moveTo(q, 'next');
      await press('Enter');
    } else if (other) await press('Enter');
    else await press(String(picked[0] + 1));
  }

  // Several questions end on a review page.
  if (tabs) {
    await until(onReview, 'The review page did not show up');
    await press('1');
  }
  await until((s) => !dialogOnScreen(s), 'The dialog is still open');
}

/** The request's answers, one per question, or a 400. */
export function checkAnswers(questions: AskedQuestion[], answers: unknown): QuestionAnswer[] {
  const bad = new HttpError(400, 'answers: one { picked, other? } per question');
  if (!Array.isArray(answers) || answers.length !== questions.length) throw bad;
  return answers.map((a, i) => {
    const q = questions[i];
    const picked: unknown = a?.picked;
    // One line: a newline in the text row would submit it half written.
    const other = typeof a?.other === 'string' ? a.other.replace(/[\p{Cc}\s]+/gu, ' ').trim() : '';
    const valid = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < q.options.length;
    if (!Array.isArray(picked) || !picked.every(valid) || other.length > OTHER_MAX) throw bad;
    const count = picked.length + (other ? 1 : 0);
    if (q.multiSelect ? count < 1 : count !== 1) throw bad;
    return { picked: picked as number[], ...(other && { other }) };
  });
}
