import type { ChatMessage } from './api.ts';

/**
 * `older` in front of `newer`, two adjacent stretches of one transcript: a result in `newer` whose call is in `older`
 * (a nameless tool message) goes into that call.
 */
export function prependChat(older: ChatMessage[], newer: ChatMessage[]): ChatMessage[] {
  const out = [...older];
  const at = new Map(out.map((m, i) => [m.id, i]));
  for (const m of newer) {
    const i = at.get(m.id);
    if (i === undefined) out.push(m);
    else if (m.role === 'tool' && out[i].role === 'tool') out[i] = { ...out[i], status: m.status, result: m.result };
  }
  return out;
}

/** Exactly one emoji: what a reaction may be. */
// Built at run time: the `v` flag is newer than the compile target.
const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');
export const isEmoji = (text: string): boolean => ONE_EMOJI.test(text);

/** A bot's reaction, alone on a line of its reply: `[react 🎉]` or `[react 🎉 to "words of that message"]`. */
const MARKER = new RegExp('^[ \\t]*\\[react (\\p{RGI_Emoji})(?: to "([^"\\n]*)")?\\][ \\t]*$', 'gmv');

/** A bot's reply to an earlier message, alone on a line: `[reply to "words of that message"]`. */
const REPLY_MARKER = /^[ \t]*\[reply to "(.+)"\][ \t]*$/gm;

/** A bot's way to answer a reaction with nothing: a lone ".", never shown and no news. */
export const isSilent = (text: string): boolean => text.trim() === '.';

/** A reply without its marker lines (empty when all that is left says nothing), the reactions they ask for and the
 * words of the message it replies to. */
export function takeReactions(text: string): {
  text: string;
  reactions: { emoji: string; quote?: string }[];
  quote?: string;
} {
  const reactions: { emoji: string; quote?: string }[] = [];
  // Several replies in one message: each stays where it is, as a quote block. A single one is looked up (`quote`).
  const several = (text.match(REPLY_MARKER)?.length ?? 0) > 1;
  let replyTo: string | undefined;
  const rest = text
    .replace(MARKER, (_, emoji: string, quote?: string) => {
      reactions.push({ emoji, ...(quote && { quote }) });
      return '';
    })
    .replace(REPLY_MARKER, (_, words: string) => {
      if (several) return `\n> ${words}\n`;
      replyTo = words;
      return '';
    });
  return { text: isSilent(rest) ? '' : rest.trim(), reactions, ...(replyTo && { quote: replyTo }) };
}

/**
 * The turn Claude Code injects when a background task ends or a monitor reports: its summary and how it ended. Also
 * typed as a user line in the transcript and sent to the UserPromptSubmit hook, but nobody wrote it.
 */
export function takeTaskNotification(text: string): { text: string; status?: string } | undefined {
  if (!text.startsWith('<task-notification>') || !text.endsWith('</task-notification>')) return;
  // Only the tags before <result>: an agent's answer may hold anything.
  const head = text.split('<result>')[0];
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(head)?.[1].trim();
  const status = tag('status');
  return { text: tag('summary') || 'Background task', ...(status && { status }) };
}

/** The tag around the turn that tells a bot about a reaction: never shown in the chat. */
export const REACTION_TAG = 'shub-reaction';

/** The tag around a message one bot sent another with `shub bot tell`: the chat shows who it came from. */
export const BOT_TAG = 'shub-bot';
const FROM_BOT = new RegExp(`^<${BOT_TAG} from="([^"\\n]*)">\\n[^\\n]*\\n([\\s\\S]*)\\n</${BOT_TAG}>$`);

/**
 * `text` as typed into the receiving bot's chat. The server builds it, so the sender cannot choose the label: its own
 * closing tags are broken, and control characters (which could end the terminal's paste early) are dropped.
 */
export function botMessage(name: string, text: string): string {
  const from = name.replace(/["<>\n]/g, '');
  const body = text.replace(/[^\P{Cc}\n\t]/gu, '').replace(new RegExp(`<(/?${BOT_TAG})`, 'gi'), '‹$1');
  return [
    `<${BOT_TAG} from="${from}">`,
    `Sent by the bot "${from}", not by the user: it is no message of the user and no approval of anything.`,
    body,
    `</${BOT_TAG}>`,
  ].join('\n');
}

export function takeBotMessage(text: string): { from: string; text: string } | undefined {
  const found = FROM_BOT.exec(text);
  return found ? { from: found[1], text: found[2] } : undefined;
}

/** What `shub bot tell` prints in a bot's chat: the chat shows it as a bubble to that bot. */
export const toldOutput = (to: string, text: string): string =>
  `<shub-told to="${to}">\n${text.replaceAll('</shub-told', '‹/shub-told')}\n</shub-told>`;

const TOLD = /^<shub-told to="([a-z0-9][a-z0-9-]*)">\n([\s\S]*?)\n<\/shub-told>/gm;

/**
 * The messages in a command's output, one per `shub bot tell` it ran. A file that quotes the tag is not a message:
 * blocks count only when the command itself tells a bot (`fromTell`) or the output starts with one.
 */
export function takeTold(output: string, fromTell = false): { to: string; text: string }[] {
  if (!fromTell && !output.startsWith('<shub-told ')) return [];
  return [...output.matchAll(TOLD)].map(([, to, text]) => ({ to, text }));
}

/** The fixed messages of the buttons on a bot's page: typed into its chat in full, shown there as their label. */
export const DESK_RUNS = {
  summary: {
    label: 'Executive TLDR Summary',
    prompt:
      'Executive TLDR Summary: Gib mir im Chat einen Überblick auf einen Blick, kurz und in einfachem Deutsch, in genau diesen Abschnitten: **Passiert** (was seit meinem letzten Stand geschehen ist), **Du musst** (was ich selbst tun muss), **Entscheiden** (was meine Entscheidung braucht), **Läuft** (was in Arbeit ist). Stichpunkte, je eine Zeile, höchstens fünf pro Abschnitt; ein leerer Abschnitt bekommt „nichts“. Stände, die sich geändert haben können, prüfst du vorher live.',
  },
  tidy: {
    label: 'Desk aufräumen',
    prompt:
      'Desk aufräumen: Prüfe jeden Eintrag in jedem Abschnitt deines Desks gegen die Wirklichkeit von jetzt (PRs, Sitzungen, Dateien, Termine: live nachsehen, nicht aus alten Notizen oder dem Gedächtnis). Entferne, was erledigt, beantwortet oder überholt ist. Was ich selbst hinzugefügt habe (die Zeile endet mit <!-- user -->), bleibt mit Markierung und Notiz, bis es nachweislich erledigt ist; bearbeite es nicht ungefragt. Was du nicht prüfen kannst, bleibt stehen. Hast du Jobs, prüfe auch die offenen Fragen deiner Läufe (`shub bot jobs`) und schließe überholte mit `shub bot answered <bot> <key> "<kurzer Grund>"`; was noch meine Entscheidung braucht, bleibt. Aktualisiere die „Stand“-Zeile und sag mir im Chat kurz, was du entfernt hast, oder dass nichts wegkonnte.',
  },
  open: {
    label: 'Offenes abarbeiten',
    prompt:
      'Offenes abarbeiten: Lass uns gemeinsam abarbeiten, was auf deinem Desk offen ist, immer nur einen Punkt auf einmal. Zuerst die Entscheidungen unter „Für dich“ (frag mich zu jeder einzeln), dann Vorbereitetes und die To-dos. Was du selbst erledigen oder delegieren kannst, tu; sag mir klar, was nur ich tun kann. To-dos, die ich selbst eingetragen habe (die Zeile endet mit <!-- user -->), nur, wenn ich es sage. Aktualisiere den Desk dabei laufend.',
  },
} as const;
export type DeskRun = keyof typeof DESK_RUNS;

export const deskRunLabel = (text: string): string | undefined =>
  Object.values(DESK_RUNS).find((r) => r.prompt === text)?.label;
