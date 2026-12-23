// PreToolUse gate of a bot's unattended run and its helpers: `node guard.ts <botDir>`, the hook's JSON on stdin.
// Exit 0 lets the call through to the permission rules, exit 2 refuses it. Everything not listed here is refused.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/** What an unattended run may write, relative to its bot folder. */
export const WRITABLE_FILE = 'desk.md';
export const WRITABLE_DIRS = ['journal', 'work', 'memory'];

/** Why the call is refused; null when it may go on. */
export function refusal(botDir: string, tool: string, input: Record<string, unknown>, cwd: string): string | null {
  if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') return null;
  if (tool === 'Agent' || tool === 'Task') {
    // A worktree, a cloud or a background helper would leave these limits; a model override the token budget.
    const extra = Object.keys(input).filter(
      (k) => !['description', 'prompt', 'subagent_type'].includes(k) && input[k] !== false,
    );
    return extra.length ? `a helper takes description, prompt and subagent_type only, not ${extra}` : null;
  }
  if (tool !== 'Write' && tool !== 'Edit') return `${tool} is not allowed in an unattended run`;
  const path = input.file_path;
  const only = `only ${WRITABLE_FILE} and .md files in ${WRITABLE_DIRS.join('/, ')}/ of ${botDir} may be written`;
  // `..` after a link means something else to the system than to a path function.
  if (typeof path !== 'string' || path.split(/[\\/]/).includes('..')) return only;
  const target = resolve(cwd, path);
  const real = realpathSync(botDir);
  const rel = [resolve(botDir), real]
    .map((root) => relative(root, target))
    .find((r) => r && !r.startsWith('..') && resolve(r) !== r);
  const parts = rel?.split(sep) ?? [];
  const listed = rel === WRITABLE_FILE || (parts.length > 1 && WRITABLE_DIRS.includes(parts[0]));
  // .md only: a script or package planted here could be picked up by a check, which runs as the user.
  if (!listed || !parts.at(-1)!.endsWith('.md')) return only;
  if (parts.some((p) => p.startsWith('.') || /^claude(\.local)?\.md$/i.test(p))) return only;
  let current = real;
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) return `${current} is a link`;
    if (i === parts.length - 1 && (!stat.isFile() || stat.nlink > 1)) return `${current} is not a plain file`;
  }
  return null;
}

if (import.meta.main) {
  let why: string | null;
  try {
    const call = JSON.parse(readFileSync(0, 'utf8'));
    why = refusal(process.argv[2], call.tool_name, call.tool_input ?? {}, call.cwd);
  } catch (err) {
    why = `the guard failed: ${(err as Error).message}`;
  }
  if (why) {
    console.error(why);
    process.exit(2);
  }
}
