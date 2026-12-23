// The PreToolUse hook: `node guard-hook.ts <botDir>`, the call as JSON on stdin. Exit 0 leaves it to the permission
// rules, exit 2 refuses it. A file of its own that always runs: a skipped "am I the entry point" would allow.
import { readFileSync } from 'node:fs';
import { refusal } from './guard.ts';

let why: string | null;
try {
  const call = JSON.parse(readFileSync(0, 'utf8'));
  why = refusal(process.argv[2], call.tool_name, call.tool_input ?? {}, call.cwd);
} catch (err) {
  why = `the guard failed: ${(err as Error).message}`;
}
if (why) {
  console.error(why);
  process.exitCode = 2;
}
