// The bot's profile page: what is in its folder, and the user's edits to it. Nothing here reads or writes outside the
// bot folder: paths are allowlisted, symlinks are refused, and a write names the version it was made against.
import { createHash, randomBytes } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import {
  DEFAULT_BOT_HOURS,
  WEEKDAYS,
  type BotCheckEdit,
  type BotFile,
  type BotHours,
  type BotProfile,
} from '../../shared/api.ts';
import { HttpError } from '../api/router.ts';
import { AVATAR_MAX, type BotFolder } from './files.ts';
import { readState, reportsDir } from './heartbeat.ts';

/** A longer file is neither shown nor editable: saving a cut-off text would lose the rest. */
export const FILE_MAX = 200_000;
const REPORTS_SHOWN = 20;
const CHECKS_MAX = 20;
const AVATAR_EXT: Record<string, string> = {
  'image/svg+xml': '.svg',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

const hash = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex').slice(0, 16);
const stat = (path: string) => {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined; // ENOTDIR: below a file there is nothing
  }
};

/** bot.md or a file under memory/; no hidden names, no "..", nothing else. */
function target(bot: BotFolder, path: unknown): string {
  const parts = typeof path === 'string' ? path.split('/') : [];
  const named = parts.every((p) => p && !p.startsWith('.') && !/[\\\0]/.test(p) && p.length <= 100);
  if (!(path === 'bot.md' || (parts[0] === 'memory' && parts.length > 1 && named)))
    throw new HttpError(400, 'not a file of this bot');
  return inside(bot, join(bot.dir, ...parts));
}

/** The path, if neither it nor a folder on the way to it is a symlink out of the bot folder. */
function inside(bot: BotFolder, file: string): string {
  if (stat(file) && !stat(file)!.isFile()) throw new HttpError(400, 'not a regular file');
  const root = realpathSync(bot.dir);
  try {
    let folder = dirname(file);
    while (!stat(folder)) folder = dirname(folder);
    const real = realpathSync(folder);
    if (statSync(real).isDirectory() && (real === root || real.startsWith(root + sep))) return file;
  } catch {
    // a dangling symlink or a file where a folder belongs
  }
  throw new HttpError(400, 'outside the bot folder');
}

function readFile(bot: BotFolder, path: string): BotFile {
  const file = join(bot.dir, path);
  const found = stat(file);
  if (!found?.isFile()) return { path, text: '', version: null };
  if (found.size > FILE_MAX) return { path, text: '', version: null, tooLarge: true };
  const data = readFileSync(file);
  return { path, text: data.toString('utf8'), version: hash(data) };
}

/** Every file under memory/, symlinks left out. */
function memoryFiles(bot: BotFolder, folder = 'memory'): string[] {
  if (!stat(join(bot.dir, folder))?.isDirectory()) return [];
  return readdirSync(join(bot.dir, folder), { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.'))
    .flatMap((e) => {
      const path = `${folder}/${e.name}`;
      return e.isDirectory() ? memoryFiles(bot, path) : e.isFile() ? [path] : [];
    })
    .sort();
}

const botJson = (bot: BotFolder): string => readFileSync(inside(bot, join(bot.dir, 'bot.json')), 'utf8');

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** null when it is no valid `hours` entry. */
function parseHours(raw: any): BotHours | null {
  const days = Array.isArray(raw?.days) ? WEEKDAYS.filter((d) => raw.days.includes(d)) : [];
  const { from, to } = raw ?? {};
  if (typeof from !== 'string' || typeof to !== 'string') return null;
  if (!days.length || !TIME.test(from) || !TIME.test(to) || from >= to) return null;
  return { days, from, to };
}

export function botProfile(bot: BotFolder, stateDir: string, now = new Date()): BotProfile {
  const state = readState(stateDir, bot.slug);
  const reports = reportsDir(stateDir, bot.slug);
  const names = stat(reports) ? readdirSync(reports).filter((f) => f.endsWith('.md')) : [];
  const json = botJson(bot);
  return {
    project: bot.project,
    version: hash(json),
    hours: parseHours(JSON.parse(json).hours) ?? DEFAULT_BOT_HOURS,
    role: readFile(bot, 'bot.md'),
    memory: memoryFiles(bot).map((path) => readFile(bot, path)),
    checks: (bot.heartbeat?.checks ?? []).map(({ name, command }) => ({
      name,
      command,
      fails: state.fails[name] ?? 0,
      lines: state.seen[name] ?? null,
    })),
    wakesToday: state.day === now.toDateString() ? state.wakes : 0,
    reports: names
      .sort()
      .reverse()
      .slice(0, REPORTS_SHOWN)
      .map((f) => ({
        // The file name is the time with "-" for ":".
        at: f.slice(0, -3).replace(/T(\d\d)-(\d\d)-/, 'T$1:$2:'),
        text: readFileSync(join(reports, f), 'utf8'),
      })),
  };
}

/** Whole or not at all; a symlink at the target is replaced, never followed. */
function write(file: string, data: string | Buffer): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(tmp, data, { flag: 'wx', mode: stat(file)?.mode });
  renameSync(tmp, file);
}

/** 409 unless the file still is what the user edited (`base` null: it did not exist). */
function unchanged(file: string, base: unknown): void {
  const current = stat(file) ? hash(readFileSync(file)) : null;
  if (current !== base)
    throw new HttpError(409, 'the file changed meanwhile: copy your text, cancel and edit it again');
}

export function saveFile(bot: BotFolder, path: unknown, text: unknown, base: unknown): void {
  const file = target(bot, path);
  if (typeof text !== 'string' || Buffer.byteLength(text) > FILE_MAX) throw new HttpError(400, 'text too long');
  if (!stat(file) && path !== 'bot.md' && !file.endsWith('.md')) throw new HttpError(400, 'new files end in .md');
  unchanged(file, base);
  write(file, text);
}

export function deleteFile(bot: BotFolder, path: unknown, base: unknown): void {
  const file = target(bot, path);
  if (path === 'bot.md') throw new HttpError(400, 'the role cannot be deleted');
  unchanged(file, base);
  rmSync(file);
}

/** bot.json with one change; keys this page does not know stay. */
function editJson(bot: BotFolder, change: (json: any) => void): void {
  const json = JSON.parse(botJson(bot));
  change(json);
  write(join(bot.dir, 'bot.json'), JSON.stringify(json, null, 2) + '\n');
}

function validChecks(checks: unknown): BotCheckEdit[] {
  const bad = (why: string) => new HttpError(400, why);
  if (!Array.isArray(checks) || checks.length > CHECKS_MAX) throw bad(`at most ${CHECKS_MAX} checks`);
  const out = checks.map((c) => {
    const name = typeof c?.name === 'string' ? c.name.trim() : '';
    const command = typeof c?.command === 'string' ? c.command.trim() : '';
    if (!name || name.length > 40 || !command || command.length > 2000)
      throw bad('each check needs a name (40 characters) and a command (2000 characters)');
    return { name, command };
  });
  if (new Set(out.map((c) => c.name)).size !== out.length) throw bad('two checks have the same name');
  return out;
}

/** Name, working hours and heartbeat checks. The checks are shell commands shub runs by itself: only the user's routes call this. */
export function saveSettings(
  bot: BotFolder,
  body: { base?: unknown; name?: unknown; hours?: unknown; checks?: unknown },
): void {
  const name = typeof body.name === 'string' ? body.name.trim() : undefined;
  if (name !== undefined && (!name || name.length > 40)) throw new HttpError(400, 'a name has 1 to 40 characters');
  const hours = body.hours === undefined ? undefined : parseHours(body.hours);
  if (hours === null) throw new HttpError(400, 'working hours need a day and a start before the end');
  const checks = body.checks === undefined ? undefined : validChecks(body.checks);
  if (hash(botJson(bot)) !== body.base) throw new HttpError(409, 'bot.json changed meanwhile: reload the page');
  editJson(bot, (json) => {
    if (name !== undefined) json.name = name;
    if (hours) json.hours = hours;
    if (checks) json.heartbeat = { ...json.heartbeat, checks };
  });
}

/**
 * The new picture as avatar.<ext>. An SVG may carry script: the app only shows avatars as a data: URL in an <img>
 * (avatarUrl), where none runs, and no route serves the file itself.
 */
export function saveAvatar(bot: BotFolder, type: string | undefined, data: Buffer): void {
  const ext = AVATAR_EXT[type ?? ''];
  if (!ext) throw new HttpError(415, 'an avatar is an SVG, PNG, JPEG or WebP picture');
  if (!data.length || data.length > AVATAR_MAX) throw new HttpError(413, 'an avatar has at most 256 KB');
  const file = inside(bot, join(bot.dir, `avatar${ext}`));
  write(file, data);
  editJson(bot, (json) => (json.avatar = `avatar${ext}`));
}
