// A bot on disk: <botsDir>/<slug>/bot.json {name, project, avatar}, bot.md (role and rules) and memory/.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import type { Config } from '../../shared/api.ts';
import { expandHome } from '../config/index.ts';

export interface BotFolder {
  slug: string;
  dir: string;
  name: string;
  /** As written in bot.json: a project id, name or folder name. */
  project: string;
  avatar?: string;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const AVATAR_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
const AVATAR_MAX = 256 * 1024;
/** More memory than this stays out of the system prompt; the bot is told to read the files itself. */
const MEMORY_MAX = 60_000;

export function botsDir(config: Pick<Config, 'botsDir'>, configDir: string): string {
  return config.botsDir ? resolve(expandHome(config.botsDir.trim(), homedir())) : join(configDir, 'bots');
}

/** null when the folder is no bot (bad slug, no readable bot.json with a name and a project). */
export function readBot(dir: string, slug: string): BotFolder | null {
  if (!SLUG.test(slug)) return null;
  const folder = join(dir, slug);
  try {
    const { name, project, avatar } = JSON.parse(readFileSync(join(folder, 'bot.json'), 'utf8'));
    if (typeof name !== 'string' || !name.trim() || typeof project !== 'string' || !project) return null;
    return {
      slug,
      dir: folder,
      name: name.trim().slice(0, 40),
      project,
      ...(typeof avatar === 'string' && { avatar }),
    };
  } catch {
    return null;
  }
}

export function listBots(dir: string): BotFolder[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((slug) => readBot(dir, slug) ?? []);
}

/** The avatar as a data: URL, so an <img> needs no login of its own. Only a small picture inside the bot folder. */
export function avatarUrl(bot: BotFolder): string | undefined {
  if (!bot.avatar) return;
  const file = resolve(bot.dir, bot.avatar);
  const type = AVATAR_TYPES[extname(file).toLowerCase()];
  if (!type || !file.startsWith(bot.dir + sep)) return;
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > AVATAR_MAX) return;
  return `data:${type};base64,${readFileSync(file).toString('base64')}`;
}

/** The project bot.json means: by id, else by name, else by the project folder's name. */
export function botProject<T extends { id: string; name: string; path: string }>(bot: BotFolder, projects: T[]) {
  return (
    projects.find((p) => p.id === bot.project) ??
    projects.find((p) => p.name === bot.project) ??
    projects.find((p) => basename(p.path) === bot.project)
  );
}

function read(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function memory(dir: string): string {
  const folder = join(dir, 'memory');
  const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.md')) : [];
  let out = '';
  const left: string[] = [];
  for (const file of files.sort()) {
    const part = `\n\n## memory/${file}\n\n${read(join(folder, file))}`;
    if (out.length + part.length > MEMORY_MAX) left.push(file);
    else out += part;
  }
  if (left.length) out += `\n\nToo long to include, read them yourself when needed: ${left.join(', ')}`;
  return out.trim() || 'Nothing yet.';
}

export function botPrompt(bot: BotFolder, projectId: string): string {
  return `You are "${bot.name}", a shub bot: the user's chat partner for this project. Your folder is ${bot.dir}.
Your session is disposable, your memory is not: whatever must survive goes into ${join(bot.dir, 'memory')} as short Markdown files. Write there as soon as you learn something durable (decisions, preferences, open points).
You do not do code work yourself. Delegate it to crew sessions: \`shub session start ${projectId} --name "<title>" --prompt "<task with everything it needs>"\` (\`shub session list\` shows them; they report back to you).

# Your role (bot.md)

${read(join(bot.dir, 'bot.md')) || 'No role written yet.'}

# Your memory

${memory(bot.dir)}`;
}

/**
 * On top of shub's own rules (its deny list stays): the bot reads its folder and writes its memory without asking,
 * but never changes who it is, not even in a mode that accepts edits.
 */
export function withBotAccess<T extends { permissions: { deny: string[] } }>(settings: T, bot: BotFolder) {
  const identity = ['bot.json', 'bot.md', ...(bot.avatar ? [bot.avatar] : [])];
  return {
    ...settings,
    permissions: {
      deny: [...settings.permissions.deny, ...identity.map((file) => `Edit(/${resolve(bot.dir, file)})`)],
      allow: [`Edit(/${join(bot.dir, 'memory')}/**)`],
      additionalDirectories: [bot.dir],
    },
  };
}
