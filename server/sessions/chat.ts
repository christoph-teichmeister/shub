// The phone's chat view: the tail of a Claude transcript as a short typed message list.
//
// Transcript facts (Claude Code, checked on real transcripts): one line per content block. `user` lines carry the
// prompt (a string, or text blocks) or `tool_result` blocks; `assistant` lines carry one `text`, `thinking` or
// `tool_use` block. Subagent lines have `isSidechain`, injected context `isMeta`, the summary written after a compaction `isCompactSummary`; prompts that start with "<" are
// command wrappers (`<command-name>`, `<local-command-stdout>`); a prompt like "<div> breaks" is real.
import { closeSync, openSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';
import type { ChatDelta, ChatMessage } from '../../shared/api.ts';
import {
  deskRunLabel,
  prependChat,
  takeBotMessage,
  takeReactions,
  takeTaskNotification,
  takeTold,
} from '../../shared/chat.ts';

// Transcripts carry big non-message lines (attachments, request logs): 512 KB lost the first prompt of a new chat.
const TAIL = 2 * 1024 * 1024;
/** A page of history is read backwards in chunks of this size until it holds LIMIT messages. */
const CHUNK = 256 * 1024;
/** One request reads no further back than this (or forward, on a poll): the client asks again for more. */
const PAGE_MAX = 16 * 1024 * 1024;
/** How far back a cut line is searched for its start: a prompt with a picture is one line of several MB (base64). */
const LINE_MAX = 32 * 1024 * 1024;
const LIMIT = 80;
const SUMMARY_MAX = 120;
const RESULT_MAX = 2000;
/** Wrapper tags Claude Code puts around commands and injected context; any other prompt starting with "<" is real. */
const WRAPPER =
  /^<(shub-reaction|command-name|command-message|command-args|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|system-reminder)\b/;
/** A `!` command the user ran at the prompt. */
const BASH_INPUT = /^<bash-input>([\s\S]*)<\/bash-input>$/;
/**
 * A prompt without the `<pasted_content id="…">` lines Claude Code puts around long pasted input; the pasted text
 * stays. Only a pair with the same id counts, so a prompt that mentions the tag keeps it.
 */
export const unwrapPaste = (text: string): string =>
  text.replace(/<pasted_content id="(\w+)">\n([\s\S]*?)\n<\/pasted_content id="\1">/g, '$2');

/** The tool input that says best what a call does, first one present wins. */
const SUMMARY_FIELDS = ['file_path', 'command', 'pattern', 'path', 'url', 'query', 'skill', 'description'];

function summary(input: Record<string, unknown> | undefined): string {
  for (const field of SUMMARY_FIELDS) {
    const value = input?.[field];
    if (typeof value === 'string' && value.trim()) return value.trim().split('\n')[0].slice(0, SUMMARY_MAX);
  }
  return '';
}

/** A tool result's text: a string, or the text blocks of an array. */
function resultText(content: unknown, max = RESULT_MAX): string {
  const text = Array.isArray(content)
    ? content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
    : content;
  return typeof text === 'string' ? text.trim().slice(0, max) : '';
}

// AskUserQuestion is conversation, also in a chat without tool calls: the question is a message as soon as the call
// is written (the dialog is still open then), the answer follows with the result.
const questionTexts = (questions: unknown): string[] =>
  Array.isArray(questions) ? questions.map((q) => String(q?.question ?? '')) : [];

function answered(id: string, result: any, at?: string): ChatMessage[] {
  const asked = questionTexts(result?.questions);
  if (!asked.length || !result.answers) return [];
  const given = asked.map((q) => String(result.answers[q] ?? ''));
  return [{ id: `${id}:answer`, role: 'user', text: given.join('\n\n'), ...(at && { at }) }];
}

/**
 * Messages of the transcript lines in `jsonl` (oldest first, at most `limit`); a tool call shows its result's status
 * and text. With `patches`, a result whose call is not in `jsonl` (an earlier chunk) comes out as a nameless tool
 * message for the client to merge into the call it already has. `tells` are the calls that run `shub bot tell`.
 */
export function parseChat(jsonl: string, limit = LIMIT, patches = false, tells = new Set<string>()): ChatMessage[] {
  const out: ChatMessage[] = [];
  const tools = new Map<string, Extract<ChatMessage, { role: 'tool' }>>();
  for (const line of jsonl.split('\n')) {
    let entry: Record<string, any>;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // blank, or a half-written last line
    }
    // A prompt typed while Claude works and taken in mid-turn is only written as this attachment, not as a user line.
    const queued =
      entry.attachment?.type === 'queued_command' && entry.attachment.origin?.kind === 'human'
        ? entry.attachment
        : null;
    if (queued) entry.type = 'user';
    if (entry.isMeta && entry.type === 'user' && !entry.isSidechain) {
      // Where an attached picture was read from: the line Claude Code writes after the prompt that carried it.
      const last = out.findLast((m) => m.role === 'user');
      const paths = JSON.stringify(entry.message?.content ?? '').matchAll(/\[Image: source: ([^\]"]+)\]/g);
      if (last) for (const [, path] of paths) (last.images ??= []).push(path);
    }
    if (
      entry.isSidechain ||
      entry.isMeta ||
      entry.isCompactSummary ||
      (entry.type !== 'user' && entry.type !== 'assistant')
    )
      continue;
    const content = queued ? queued.prompt : entry.message?.content;
    const blocks: Record<string, any>[] =
      typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    const at: string | undefined = typeof entry.timestamp === 'string' ? entry.timestamp : undefined;
    blocks.forEach((b, i) => {
      const id = `${entry.uuid}:${i}`;
      if (b.type === 'text' && typeof b.text === 'string') {
        const raw = (entry.type === 'user' ? unwrapPaste(b.text) : b.text).trim();
        const event = entry.type === 'user' ? takeTaskNotification(raw) : undefined;
        if (event) {
          out.push({ id, role: 'event', ...event, ...(at && { at }) });
          return;
        }
        const bot = entry.type === 'user' ? takeBotMessage(raw) : undefined;
        const { text, reactions, quote } =
          entry.type === 'assistant'
            ? takeReactions(raw)
            : {
                text: bot?.text ?? deskRunLabel(raw) ?? raw.replace(BASH_INPUT, '!$1'),
                reactions: [],
                quote: undefined,
              };
        if (text && !(entry.type === 'user' && WRAPPER.test(text)))
          out.push({
            id,
            role: entry.type,
            text,
            ...(bot && { from: bot.from }),
            ...(queued && { queued: true as const }),
            ...(at && { at }),
            ...(quote && { quote }),
          });
        reactions.forEach((r, n) => out.push({ id: `${id}:r${n}`, role: 'reaction', ...r }));
      } else if (b.type === 'tool_use' && entry.type === 'assistant' && !tools.has(b.id ?? id)) {
        const tool = {
          id: b.id ?? id,
          role: 'tool',
          name: String(b.name),
          summary: summary(b.input),
          status: 'running',
        } as const;
        tools.set(tool.id, tool);
        out.push(tool);
        if (/\bbot\s+tell\b/.test(String(b.input?.command ?? ''))) tells.add(tool.id);
        const text = tool.name === 'AskUserQuestion' ? questionTexts(b.input?.questions).join('\n\n') : '';
        if (text) out.push({ id: `${tool.id}:question`, role: 'assistant', text, ...(at && { at }) });
      } else if (b.type === 'tool_result') {
        const tool = tools.get(b.tool_use_id);
        const status = b.is_error ? 'error' : 'ok';
        const result = resultText(b.content);
        if (tool) Object.assign(tool, { status, result });
        else if (patches) out.push({ id: b.tool_use_id, role: 'tool', name: '', summary: '', status, result });
        // Also of a failed command: the tells before (or after) the failing one were delivered.
        takeTold(resultText(b.content, Infinity), tells.has(b.tool_use_id)).forEach((told, n) =>
          out.push({ id: `${b.tool_use_id}:told:${n}`, role: 'assistant', ...told, ...(at && { at }) }),
        );
        out.push(...answered(b.tool_use_id, entry.toolUseResult, at));
      }
    });
  }
  return out.slice(-limit);
}

/** The lines in bytes `start` to `end`. */
function lines(fd: number, start: number, end: number): Buffer {
  const buf = Buffer.alloc(end - start);
  readSync(fd, buf, 0, buf.length, start);
  return buf;
}

/** `parseChat` of `text`, which starts at byte `begin`: a result's call, and so its command, may be just before. */
function parseAt(fd: number, begin: number, text: string): ChatMessage[] {
  const tells = new Set<string>();
  if (begin > 0 && text.includes('<shub-told'))
    parseChat(lines(fd, Math.max(0, begin - CHUNK), begin).toString('utf8'), Infinity, true, tells);
  return parseChat(text, Infinity, true, tells);
}

/**
 * The messages before byte `end` (where a line starts), read backwards until there are LIMIT of them, `max` bytes are
 * read or the transcript begins. `start` is where they begin, for the page before; 0 when nothing is older.
 */
function page(fd: number, end: number, tools: boolean, max: number): { messages: ChatMessage[]; start: number } {
  let start = end;
  let messages: ChatMessage[] = [];
  let found = 0;
  while (start > 0 && found < LIMIT && end - start < max) {
    const pos = start - CHUNK;
    // A line is never cut: a huge one (a prompt with a picture) would be lost whole.
    let begin = pos > 0 ? lineStart(fd, pos) : 0;
    if (begin < 0) begin = pos; // longer than LINE_MAX: given up on
    const chunk = parseAt(fd, begin, lines(fd, begin, start).toString('utf8')).filter(
      (m) => tools || m.role !== 'tool',
    );
    found += chunk.filter((m) => (m.role === 'tool' ? m.name : m.role !== 'reaction')).length;
    messages = prependChat(chunk, messages);
    start = begin;
  }
  return { messages, start };
}

/**
 * The chat of a transcript file by byte offset. Without `after` (or when it is past the end, or PAGE_MAX behind) it is
 * the last page (`reset`, with `start` for the pages before it); otherwise only the messages of the lines complete
 * since `after`. `offset` is where the next call continues: after the last complete line. Without `tools` (a bot's
 * chat) tool calls are left out before the count, so a long run of them cannot push the conversation out.
 */
export function chatSince(file: string, after?: number, tools = true, max = PAGE_MAX): ChatDelta {
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    if (after === undefined || after > size || size - after > PAGE_MAX) {
      const offset = Math.max(0, lineStart(fd, size)); // an unfinished last line waits
      return { ...page(fd, offset, tools, max), offset, reset: true };
    }
    const buf = lines(fd, after, size);
    const to = buf.lastIndexOf(10) + 1;
    return {
      messages: parseAt(fd, after, buf.toString('utf8', 0, to)).filter((m) => tools || m.role !== 'tool'),
      offset: after + to,
      reset: false,
    };
  } finally {
    closeSync(fd);
  }
}

/** The page of messages before byte `before`, the `start` of the page the client has. */
export function chatBefore(file: string, before: number, tools = true): ChatDelta {
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    return { ...page(fd, Math.min(before, size), tools, PAGE_MAX), offset: size, reset: false };
  } finally {
    closeSync(fd);
  }
}

/** The newest prompt or reply in the transcript's tail, with when it was written; tool calls do not count. */
export function lastSaid(file: string): { at: string; text: string; own: boolean } | undefined {
  const size = statSync(file).size;
  const buf = Buffer.alloc(Math.min(size, TAIL));
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buf, 0, buf.length, size - buf.length);
  } finally {
    closeSync(fd);
  }
  for (const line of buf.toString('utf8').split('\n').reverse()) {
    const message = parseChat(line)
      .filter((m) => !('to' in m)) // told another bot: nothing said to the user
      .findLast((m) => m.role === 'user' || m.role === 'assistant');
    if (message)
      return {
        at: JSON.parse(line).timestamp ?? '',
        text: message.text,
        own: message.role === 'user' && !message.from,
      };
  }
}

/** The offset where the line containing byte `pos` starts, or -1 when it is longer than LINE_MAX. */
function lineStart(fd: number, pos: number): number {
  const CHUNK = 256 * 1024;
  for (let end = pos; end > 0 && pos - end < LINE_MAX;) {
    const begin = Math.max(0, end - CHUNK);
    const buf = Buffer.alloc(end - begin);
    readSync(fd, buf, 0, buf.length, begin);
    const nl = buf.lastIndexOf(10);
    if (nl >= 0) return begin + nl + 1;
    end = begin;
  }
  return pos > 0 && pos < LINE_MAX ? 0 : -1;
}

const following = new Map<string, { idle: NodeJS.Timeout; stop: () => void }>();

/**
 * Calls `onChange` (at most once per `throttleMs`) while `file` grows, so the chat sees each block as Claude writes it,
 * not only after the next hook. Every call keeps the watch alive; it closes after `idleMs` without one (the phone
 * refetches on each change, so an open chat keeps it going and a closed one lets it lapse).
 * ponytail: Claude writes a transcript line per finished block, not per token; true token streaming is not in the data.
 */
export function followTranscript(file: string, onChange: () => void, throttleMs = 250, idleMs = 5 * 60_000): void {
  const known = following.get(file);
  if (known) {
    known.idle.refresh();
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher;
  try {
    watcher = watch(file, { persistent: false }, () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        onChange();
      }, throttleMs);
    });
  } catch {
    return; // file gone: the next fetch tries again
  }
  const entry = {
    idle: setTimeout(() => entry.stop(), idleMs).unref(),
    stop: () => {
      clearTimeout(entry.idle);
      clearTimeout(timer);
      watcher.close();
      following.delete(file);
    },
  };
  watcher.on('error', entry.stop);
  following.set(file, entry);
}
