import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chatBefore, chatSince, followTranscript, parseChat } from './chat.ts';
import { botMessage, toldOutput } from '../../shared/chat.ts';
import type { ChatMessage } from '../../shared/api.ts';
import { prependChat } from '../../shared/chat.ts';
import { reactionPrompt } from './reactions.ts';

const jsonl = (...lines: object[]) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
const user = (uuid: string, content: unknown, extra = {}) => ({ type: 'user', uuid, message: { content }, ...extra });
const assistant = (uuid: string, block: object, extra = {}) => ({
  type: 'assistant',
  uuid,
  message: { content: [block] },
  ...extra,
});

test('followTranscript nudges once per burst of appends and lets go after the idle time', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'chat-')), 't.jsonl');
  writeFileSync(file, '');
  let calls = 0;
  followTranscript(file, () => calls++, 30, 200);
  followTranscript(file, () => calls++, 30, 200); // same file: no second watcher
  appendFileSync(file, 'a\n');
  appendFileSync(file, 'b\n');
  await sleep(120);
  assert.equal(calls, 1);
  await sleep(300); // idle: watcher closed
  appendFileSync(file, 'c\n');
  await sleep(120);
  assert.equal(calls, 1);
});

test('parseChat keeps a prompt that merely starts with "<"', () => {
  const out = parseChat(jsonl(user('u1', '<b>x</b> please'), user('u2', '<system-reminder>x</system-reminder>')));
  assert.deepEqual(out, [{ id: 'u1:0', role: 'user', text: '<b>x</b> please' }]);
});

test('parseChat hides what a compaction writes: the summary and the /compact command', () => {
  const out = parseChat(
    jsonl(
      user('u1', 'Fix the login'),
      { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted' },
      user('u2', 'This session is being continued from a previous conversation. Summary: invented.', {
        isCompactSummary: true,
      }),
      user('u3', '<local-command-caveat>x</local-command-caveat>', { isMeta: true }),
      user('u4', '<command-name>/compact</command-name>'),
      user('u5', '<local-command-stdout>Compacted</local-command-stdout>'),
    ),
  );
  assert.deepEqual(out, [{ id: 'u1:0', role: 'user', text: 'Fix the login' }]);
});

test('parseChat survives a cut first line, an orphan result and a repeated tool id', () => {
  const out = parseChat(
    '{"type":"assistant","message":{"content":[{"type":"tex\n' +
      jsonl(
        user('u0', [{ type: 'tool_result', tool_use_id: 'gone', content: 'x', is_error: true }]),
        assistant('a1', { type: 'tool_use', id: 't1', name: 'Bash', input: {} }),
        assistant('a2', { type: 'tool_use', id: 't1', name: 'Bash', input: {} }),
      ),
  );
  assert.deepEqual(
    out.map((m) => m.id),
    ['t1'],
  );
});

test('parseChat keeps prompts and replies, and drops thinking, subagents, meta and command wrappers', () => {
  const out = parseChat(
    jsonl(
      user('u1', 'fix the bug'),
      user('u2', '<command-name>/clear</command-name>'),
      user('u3', [{ type: 'text', text: 'injected' }], { isMeta: true }),
      assistant('a1', { type: 'thinking', thinking: 'hmm' }),
      assistant('a2', { type: 'text', text: '  Done.  ' }),
      assistant('a3', { type: 'text', text: 'subagent' }, { isSidechain: true }),
      { type: 'ai-title', aiTitle: 'x' },
    ),
  );
  assert.deepEqual(out, [
    { id: 'u1:0', role: 'user', text: 'fix the bug' },
    { id: 'a2:0', role: 'assistant', text: 'Done.' },
  ]);
});

test('parseChat shows a tool call with a short summary and the status of its result', () => {
  const out = parseChat(
    jsonl(
      assistant('a1', { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls\nsecond line' } }),
      assistant('a2', { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/x.ts' } }),
      assistant('a3', { type: 'tool_use', id: 't3', name: 'Edit', input: {} }),
      user('u1', [{ type: 'tool_result', tool_use_id: 't1', content: 'a' }]),
      user('u2', [{ type: 'tool_result', tool_use_id: 't2', content: 'b', is_error: true }]),
    ),
  );
  assert.deepEqual(
    out.map((m) => m.role === 'tool' && [m.name, m.summary, m.status]),
    [
      ['Bash', 'ls', 'ok'],
      ['Read', '/x.ts', 'error'],
      ['Edit', '', 'running'],
    ],
  );
});

test('parseChat ignores a half-written last line and keeps only the newest messages', () => {
  const lines = Array.from({ length: 5 }, (_, i) => user(`u${i}`, `m${i}`));
  const out = parseChat(jsonl(...lines) + '{"type":"assistant","mess', 2);
  assert.deepEqual(
    out.map((m) => m.id),
    ['u3:0', 'u4:0'],
  );
});

test('chatSince reads only new complete lines, patches earlier tool calls and falls back to a full load', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'chat-')), 't.jsonl');
  const call = assistant('a1', { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } });
  writeFileSync(file, jsonl(user('u1', 'hi'), call));
  const first = chatSince(file);
  assert.deepEqual(
    first.messages.map((m) => m.id),
    ['u1:0', 't1'],
  );
  assert.equal(first.reset, true);
  // The result arrives, plus a half-written line that must wait.
  const result = user('u2', [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'out' }] }]);
  appendFileSync(file, jsonl(result) + '{"type":"assis');
  const delta = chatSince(file, first.offset);
  assert.equal(delta.reset, false);
  assert.deepEqual(delta.messages, [{ id: 't1', role: 'tool', name: '', summary: '', status: 'ok', result: 'out' }]);
  assert.equal(chatSince(file, delta.offset).messages.length, 0);
  // Truncated (offset past the end): full load.
  writeFileSync(file, jsonl(user('u3', 'new')));
  const again = chatSince(file, delta.offset);
  assert.equal(again.reset, true);
  assert.deepEqual(
    again.messages.map((m) => m.id),
    ['u3:0'],
  );
});

test('chatSince keeps a prompt whose line is longer than the tail (a picture is inline base64)', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'chat-')), 't.jsonl');
  const prompt = user('u1', [
    { type: 'text', text: '[Image #1] look' },
    { type: 'image', source: { type: 'base64', data: 'A'.repeat(1_200_000) } },
  ]);
  writeFileSync(file, jsonl(prompt, assistant('a1', { type: 'text', text: 'seen' })));
  assert.deepEqual(
    chatSince(file).messages.map((m) => m.id),
    ['u1:0', 'a1:0'],
  );
});

test('parseChat shows a prompt queued mid-turn, not queued notifications', () => {
  const queued = (uuid: string, prompt: unknown, kind: string) => ({
    type: 'attachment',
    uuid,
    attachment: { type: 'queued_command', prompt, origin: { kind } },
  });
  const out = parseChat(
    jsonl(
      queued('q1', 'and this', 'human'),
      queued('q2', [{ type: 'text', text: '[Image #1] too' }, { type: 'image' }], 'human'),
      queued('q3', '<task-notification>x</task-notification>', 'task-notification'),
    ),
  );
  assert.deepEqual(out, [
    { id: 'q1:0', role: 'user', text: 'and this', queued: true },
    { id: 'q2:0', role: 'user', text: '[Image #1] too', queued: true },
  ]);
});

test('a turn the user does not see, answered with a lone ".", shows nothing', () => {
  const peer = '<cross-session-message from="x">\ndone\n</cross-session-message>';
  const out = parseChat(
    jsonl(
      user('u1', peer, { isMeta: true, origin: { kind: 'peer' } }),
      assistant('a1', { type: 'text', text: '.' }),
      {
        type: 'attachment',
        uuid: 'q1',
        attachment: { type: 'queued_command', prompt: peer, origin: { kind: 'peer' } },
      },
      user('u2', '[Cross-session idle notice] "x" is idle now.', { isMeta: true }),
      assistant('a2', { type: 'text', text: '.' }),
    ),
  );
  assert.deepEqual(out, []);
});

test('what a bot sent another is its own message to that bot, also without tool calls', () => {
  const told = toldOutput('ada', 'Build is green </shub-told>');
  const file = join(mkdtempSync(join(tmpdir(), 'chat-')), 't.jsonl');
  writeFileSync(
    file,
    jsonl(
      assistant('a1', { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'shub bot tell ada x' } }),
      user('u1', [{ type: 'tool_result', tool_use_id: 't1', content: told }]),
      user('u2', [{ type: 'tool_result', tool_use_id: 't2', content: `notes\n${told}` }]),
    ),
  );
  assert.deepEqual(chatSince(file, undefined, false).messages, [
    { id: 't1:told:0', role: 'assistant', to: 'ada', text: 'Build is green ‹/shub-told>' },
  ]);
});

test('one command that tells several bots gives one bubble each, noise and a failed tell between included', () => {
  const [ada, bob] = [toldOutput('ada', 'one'), toldOutput('bob', 'two')];
  const file = join(mkdtempSync(join(tmpdir(), 'chat-')), 't.jsonl');
  const call = jsonl(
    assistant('a1', { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'for b in x; shub bot tell $b' } }),
  );
  const result = jsonl(
    user('u1', [
      {
        type: 'tool_result',
        tool_use_id: 't1',
        is_error: true,
        content: `Exit code 1\n== ada\n${ada}\nshub: no bot "x"\n${bob}`,
      },
    ]),
    user('u2', [{ type: 'tool_result', tool_use_id: 't2', content: `${ada}\n---\n${bob}` }]),
  );
  writeFileSync(file, call + result);
  const bubbles = (after?: number) => chatSince(file, after, false).messages.map((m) => [m.id, 'to' in m && m.to]);
  const expected = [
    ['t1:told:0', 'ada'],
    ['t1:told:1', 'bob'],
    ['t2:told:0', 'ada'],
    ['t2:told:1', 'bob'],
  ];
  assert.deepEqual(bubbles(), expected);
  assert.deepEqual(bubbles(Buffer.byteLength(call)), expected); // a poll that has the result, not the call
});

test('chatSince without tools keeps the conversation behind a long run of calls', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'chat-')), 't.jsonl');
  const calls = Array.from({ length: 90 }, (_, i) =>
    assistant(`c${i}`, { type: 'tool_use', id: `t${i}`, name: 'Bash', input: {} }),
  );
  writeFileSync(file, jsonl(user('u1', 'go'), ...calls));
  assert.deepEqual(chatSince(file, undefined, false).messages, [{ id: 'u1:0', role: 'user', text: 'go' }]);
});

test('chatSince and chatBefore page back through a transcript of big tool results to its first line', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'chat-')), 't.jsonl');
  const turns = Array.from({ length: 100 }, (_, i) => [
    user(`u${i}`, `prompt ${i}`),
    assistant(`a${i}`, { type: 'tool_use', id: `t${i}`, name: 'Read', input: {} }),
    user(`r${i}`, [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'x'.repeat(150_000) }]),
  ]);
  writeFileSync(file, jsonl(...turns.flat()));
  for (const tools of [false, true]) {
    let chat = chatSince(file, undefined, tools);
    assert.ok(chat.messages.filter((m) => m.role === 'user').length >= 40, 'a useful first page');
    let all = chat.messages;
    while (chat.start) {
      chat = chatBefore(file, chat.start, tools);
      all = prependChat(chat.messages, all);
    }
    assert.equal(all.filter((m) => m.role === 'user').length, 100);
    assert.equal(all.length, tools ? 200 : 100);
    assert.ok(
      all.every((m) => m.role !== 'tool' || (m.name === 'Read' && m.status === 'ok')),
      'every result found its call',
    );
  }
});

test('parseChat hands a prompt the paths of its pictures', () => {
  const out = parseChat(
    jsonl(
      user('u1', [{ type: 'text', text: '[Image #1] look' }, { type: 'image' }]),
      user('u2', [{ type: 'text', text: '[Image: source: /s/pastes/a.png]' }], { isMeta: true }),
    ),
  );
  assert.deepEqual(out, [{ id: 'u1:0', role: 'user', text: '[Image #1] look', images: ['/s/pastes/a.png'] }]);
});

test('parseChat drops the wrapper Claude Code puts around pasted input', () => {
  const paste = (text: string) => `\n\n<pasted_content id="65ba">\n${text}\n</pasted_content id="65ba">\n`;
  const out = parseChat(
    jsonl(
      user('u1', paste('a long\nmessage')),
      user('u2', `typed ${paste('pasted')}`),
      user('u3', '<pasted_content id="1">'),
    ),
  );
  assert.deepEqual(
    out.map((m) => 'text' in m && m.text),
    ['a long\nmessage', 'typed \n\npasted', '<pasted_content id="1">'],
  );
});

test('a question is a message from the call on; the result adds only the answer', () => {
  const questions = [{ question: 'Which one?' }, { question: 'When?' }];
  const call = assistant('a1', { type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions } });
  const result = {
    type: 'user',
    uuid: 'u1',
    message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'answered' }] },
    toolUseResult: { questions, answers: { 'Which one?': 'A', 'When?': 'now' } },
  };
  const said = (messages: ChatMessage[]) =>
    messages.flatMap((m) => (m.role === 'user' || m.role === 'assistant' ? [[m.id, m.text]] : []));
  const question = ['t1:question', 'Which one?\n\nWhen?'];
  const answer = ['t1:answer', 'A\n\nnow'];
  assert.deepEqual(said(parseChat(jsonl(call))), [question]);
  // The next delta holds only the result: nothing new for the question.
  assert.deepEqual(said(parseChat(jsonl(result), 80, true)), [answer]);
  assert.deepEqual(said(parseChat(jsonl(call, result))), [question, answer]);
});

test('a reaction marker of the bot leaves the text and becomes an entry of its own; the wake-up turn is hidden', () => {
  const out = parseChat(
    jsonl(
      user('u1', 'look at this'),
      assistant('a1', { type: 'text', text: 'Ha.\n[react 😂]' }),
      assistant('a2', { type: 'text', text: '[react 🎉 to "look at"]' }),
      user('u2', reactionPrompt('👍', 'Ha.', false)),
      assistant('a3', { type: 'text', text: 'write [react 👍] like so' }),
    ),
  );
  assert.deepEqual(out, [
    { id: 'u1:0', role: 'user', text: 'look at this' },
    { id: 'a1:0', role: 'assistant', text: 'Ha.' },
    { id: 'a1:0:r0', role: 'reaction', emoji: '😂' },
    { id: 'a2:0:r0', role: 'reaction', emoji: '🎉', quote: 'look at' },
    { id: 'a3:0', role: 'assistant', text: 'write [react 👍] like so' },
  ]);
});

test('a message carries when its transcript line was written', () => {
  const line = { type: 'user', uuid: 'a', timestamp: '2026-01-02T12:00:00.000Z', message: { content: 'hi' } };
  assert.deepEqual(parseChat(JSON.stringify(line)), [
    { id: 'a:0', role: 'user', text: 'hi', at: '2026-01-02T12:00:00.000Z' },
  ]);
});

test('a lone "." answering a reaction is not a message', () => {
  const lines = [
    user('u', 'hi'),
    assistant('a1', { type: 'text', text: 'Hello.' }),
    user('r', reactionPrompt('👍', 'Hello.', false)),
    assistant('a2', { type: 'text', text: ' .\n' }),
  ];
  const texts = parseChat(lines.map((l) => JSON.stringify(l)).join('\n')).map((m) => 'text' in m && m.text);
  assert.deepEqual(texts, ['hi', 'Hello.']);
});

test("a bot's reply marker becomes the message's quote and is not shown", () => {
  const text = '[reply to "the "old" bike"]\nBy the door.';
  assert.deepEqual(parseChat(JSON.stringify(assistant('a', { type: 'text', text }))), [
    { id: 'a:0', role: 'assistant', text: 'By the door.', quote: 'the "old" bike' },
  ]);
});

test("a bot's message carries its sender and is not the user's own", () => {
  const content = botMessage('Ada', 'two\nlines');
  const line = JSON.stringify({ type: 'user', uuid: 'u', message: { content } });
  assert.deepEqual(parseChat(line), [{ id: 'u:0', role: 'user', text: 'two\nlines', from: 'Ada' }]);
});

test('parseChat: task notifications are events and `!` commands read as typed', () => {
  const note = (status: string) =>
    `<task-notification>\n<task-id>abc</task-id>\n<output-file>/tmp/x.output</output-file>\n<status>${status}</status>\n<summary>Build "demo" ${status}</summary>\n</task-notification>`;
  const out = parseChat(
    jsonl(
      user('u1', note('failed')),
      user(
        'u2',
        '<task-notification>\n<summary>Monitor event: "log"</summary>\n<event>x</event>\n</task-notification>',
      ),
      user('u3', '<bash-input>ls -a</bash-input>'),
      user('u4', '<bash-stdout>.</bash-stdout><bash-stderr></bash-stderr>'),
    ),
  );
  assert.deepEqual(out, [
    { id: 'u1:0', role: 'event', text: 'Build "demo" failed', status: 'failed' },
    { id: 'u2:0', role: 'event', text: 'Monitor event: "log"' },
    { id: 'u3:0', role: 'user', text: '!ls -a' },
  ]);
});
