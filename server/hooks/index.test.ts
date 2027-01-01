import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, Router } from '../api/router.ts';
import type { Context } from '../context.ts';
import type { Services } from '../services.ts';
import { create, hookSettings, stableAppDir, userStatusLine } from './index.ts';

test('session settings hook every event and keep Claude tools off the secrets in stateDir', () => {
  const s = hookSettings('/app', '/home/u/.local/state/shub/') as {
    hooks: Record<string, unknown>;
    permissions: { deny: string[] };
  };
  assert.ok(s.hooks.SessionStart && s.hooks.Stop && s.hooks.PostToolUse && s.hooks.SessionEnd);
  assert.equal(s.hooks.WorktreeCreate, undefined);
  assert.match(
    JSON.stringify(s.hooks.PreToolUse),
    /report\.sh' PreToolUse.*"matcher":"Bash\|Edit\|Write\|MultiEdit\|NotebookEdit".*guard\.sh/,
  );
  assert.deepEqual(s.permissions.deny, [
    'Read(//home/u/.local/state/shub/token)',
    'Read(//home/u/.local/state/shub/shub.db*)',
    'Read(//home/u/.local/state/shub/vapid.json)',
    'Edit(//home/u/.local/state/shub/**)',
  ]);
});

test("the status line reports to shub and still draws the user's own one", () => {
  const home = mkdtempSync(join(tmpdir(), 'shub-home-'));
  const cwd = join(home, 'repo');
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(join(cwd, '.claude'), { recursive: true });
  writeFileSync(
    join(home, '.claude', 'settings.json'),
    '{"statusLine":{"type":"command","command":"user it\'s","padding":1}}',
  );
  writeFileSync(join(cwd, '.claude', 'settings.json'), '{"permissions":{}}');
  const line = userStatusLine(cwd, home);
  assert.deepEqual(line, { type: 'command', command: "user it's", padding: 1 });
  const s = hookSettings('/app', '/state', line);
  assert.equal(s.statusLine.command, `sh '/app/server/hooks/statusline.sh' 'user it'\\''s'`);
  assert.equal(s.statusLine.padding, 1);
  assert.equal(hookSettings('/app', '/state').statusLine.command, `sh '/app/server/hooks/statusline.sh'`);
});

test('the status line sets the window Claude Code reports', async () => {
  const set: unknown[] = [];
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => ({ id: 's1', status: 'working', context: { tokens: 170_000, window: 200_000 } }),
      setContext: (_id: string, context: unknown) => set.push(context),
    },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const line = (payload: object) =>
    handler({
      caller: { id: 'session:s1' },
      params: { event: 'StatusLine' },
      json: async () => payload,
    } as unknown as Request);
  await line({ context_window: { context_window_size: 1_000_000 } });
  await line({ context_window: {} });
  assert.deepEqual(set, [{ tokens: 170_000, window: 1_000_000 }]);
});

test('the status line reports the 5h/7d limits once per change, and GET /api/usage returns the last', async () => {
  const events: unknown[] = [];
  const services = { stats: { hook() {} }, sessions: { get: () => ({ id: 's1' }) } } as unknown as Services;
  const handlers: Array<(req: Request) => Promise<unknown>> = [];
  const router = {
    add: (_spec: string, h: (req: Request) => Promise<unknown>) => handlers.push(h),
  } as unknown as Router;
  create({ bus: { emit: (e: unknown) => events.push(e) } } as unknown as Context, services).module.routes!(router);
  const usage = handlers[0]!;
  const hook = handlers.at(-1)!;
  const line = (payload: object) =>
    hook({
      caller: { id: 'session:s1' },
      params: { event: 'StatusLine' },
      json: async () => payload,
    } as unknown as Request);
  const limits = { five_hour: { used_percentage: 42, resets_at: 100 }, seven_day: { used_percentage: 7 } };
  await line({ rate_limits: limits });
  await line({ rate_limits: limits });
  await line({});
  assert.equal(events.length, 1);
  assert.deepEqual(await usage({} as Request), { fiveHour: { used: 42, resetsAt: 100 }, sevenDay: { used: 7 } });
});

test('hooks of an installed app go through current, so pruning an old version does not break sessions', () => {
  const home = mkdtempSync(join(tmpdir(), 'shub-home-'));
  const appDir = join(home, 'versions', '1.0.0');
  mkdirSync(appDir, { recursive: true });
  assert.equal(stableAppDir(`${appDir}/`), appDir);
  symlinkSync('versions/1.0.0', join(home, 'current'));
  assert.equal(stableAppDir(`${appDir}/`), join(home, 'current'));
  assert.equal(stableAppDir('/home/u/src/shub/'), '/home/u/src/shub');
});

test('a hook reports the permission mode Claude runs in (for "inherit")', async () => {
  const modes: string[] = [];
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => ({ id: 's1', status: 'working', claudeSessionId: null }),
      setReported: () => {},
      setPermissionMode: (_id: string, mode: string) => modes.push(mode),
      setStatus: () => {},
      started: () => {},
    },
    notify: { yourTurn: () => {}, needsYou: () => {} },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const hook = (event: string, payload: object) =>
    handler({ caller: { id: 'session:s1' }, params: { event }, json: async () => payload } as unknown as Request);
  await hook('UserPromptSubmit', { permission_mode: 'auto' });
  await hook('SessionStart', { source: 'resume', permission_mode: 'bypassPermissions' });
  await hook('PostToolUse', { tool_name: 'Bash', permission_mode: 'acceptEdits' });
  await hook('Stop', { permission_mode: 'nonsense' });
  await hook('Stop', {});
  assert.deepEqual(modes, ['auto', 'bypassPermissions', 'acceptEdits']);
  // Hooked for later shub versions: accepted and ignored. Anything else is not a hook.
  assert.deepEqual(await hook('PreCompact', { permission_mode: 'plan' }), { ok: true });
  assert.deepEqual(modes, ['auto', 'bypassPermissions', 'acceptEdits']);
  await assert.rejects(hook('Bogus', {}), /unknown hook event/);
});

test('Claude quitting inside a bot parks it, so the chat cannot type into the leftover shell', async () => {
  const paused: string[] = [];
  const session = { id: 's1', status: 'your-turn', bot: 'ada' as string | undefined };
  const services = {
    sessions: { get: () => session, pause: (id: string) => paused.push(id) },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const end = (reason: string) =>
    handler({
      caller: { id: 'session:s1' },
      params: { event: 'SessionEnd' },
      json: async () => ({ reason }),
    } as unknown as Request);
  await end('clear');
  await end('prompt_input_exit');
  session.bot = undefined;
  await end('prompt_input_exit');
  assert.deepEqual(paused, ['s1']);
});

test('the guard denies changes to a protected main checkout and stays quiet otherwise', async () => {
  let mainCheckout: object | undefined = { branch: 'develop', updateMinutes: 15 };
  const services = {
    stats: { hook() {} },
    sessions: { get: (id: string) => (id === 's1' ? { id: 's1', projectId: 'p' } : undefined) },
    config: { project: () => ({ id: 'p', path: '/no/such/repo', mainCheckout }) },
  } as unknown as Services;
  const handlers: Record<string, (req: Request) => Promise<unknown>> = {};
  const router = {
    add: (spec: string, h: (req: Request) => Promise<unknown>) => (handlers[spec] = h),
  } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const ask = (command: string, caller = 'session:s1') =>
    handlers['POST /api/guard']!({
      caller: { id: caller },
      json: async () => ({ cwd: '/no/such/repo', tool_name: 'Bash', tool_input: { command } }),
    } as unknown as Request);

  const denied = (await ask('git checkout -b fix/x')) as { hookSpecificOutput: Record<string, string> };
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(await ask('git fetch'), {});
  mainCheckout = { branch: 'develop', updateMinutes: 15, protect: false };
  assert.deepEqual(await ask('git checkout -b fix/x'), {});
  mainCheckout = undefined;
  assert.deepEqual(await ask('git checkout -b fix/x'), {});
  await assert.rejects(ask('git status', 'user'), /only answers shub sessions/);
});

test('the first prompt names a "Session N" session, later prompts and given names stay', async () => {
  const renames: string[] = [];
  let name = 'Session 8';
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => ({ id: 's1', status: 'your-turn', claudeSessionId: null, name }),
      nameFromPrompt: (_id: string, prompt: string) => renames.push((name = prompt)),
      nameFromMr: () => {},
      setReported: () => {},
      setPermissionMode: () => {},
      setStatus: () => {},
    },
    notify: { yourTurn: () => {}, needsYou: () => {} },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const hook = (event: string, payload: object) =>
    handler({ caller: { id: 'session:s1' }, params: { event }, json: async () => payload } as unknown as Request);
  await hook('UserPromptSubmit', { prompt: 'system note', source: 'system' });
  await hook('UserPromptSubmit', { prompt: '  ' });
  await hook('UserPromptSubmit', { prompt: 'fix the login redirect after logout please now' });
  await hook('UserPromptSubmit', { prompt: 'second prompt' });
  assert.deepEqual(renames, ['fix the login redirect after logout please now']);
});

test('a hook nudges the chat view once per burst, and not for a subagent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: unknown[] = [];
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => ({ id: 's1', status: 'working', claudeSessionId: null }),
      setReported: () => {},
      setPermissionMode: () => {},
      keepBackground: () => {},
      noteTurn: () => {},
      setStatus: () => {},
      started: () => {},
    },
    notify: { yourTurn: () => {}, needsYou: () => {} },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit: (e: unknown) => events.push(e) } } as unknown as Context, services).module.routes!(router);
  const hook = (event: string, payload: object) =>
    handler({ caller: { id: 'session:s1' }, params: { event }, json: async () => payload } as unknown as Request);
  await hook('UserPromptSubmit', { agent_id: 'sub' });
  await hook('PostToolUse', { agent_id: 'sub' });
  t.mock.timers.tick(2000);
  assert.deepEqual(events, []);
  await hook('UserPromptSubmit', {});
  await hook('PostToolUse', { tool_name: 'Bash' });
  await hook('PostToolUse', { tool_name: 'Bash' });
  t.mock.timers.tick(2000);
  assert.deepEqual(events, [{ type: 'session.messages', sessionId: 's1' }]);
  await hook('Stop', {});
  t.mock.timers.tick(2000);
  assert.equal(events.length, 2);
});

test('two subagent hooks arriving together both land in the agent list', async () => {
  let agents: { id: string; type: string }[] = [];
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => ({ id: 's1', status: 'working', agents }),
      setAgents: (_id: string, a: typeof agents) => (agents = a),
      keepBackground: () => {},
      setStatus: () => {},
    },
    notify: { yourTurn: () => {}, needsYou: () => {} },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const start = (id: string) =>
    handler({
      caller: { id: 'session:s1' },
      params: { event: 'SubagentStart' },
      json: async () => ({ agent_id: id, agent_type: 'x' }),
    } as unknown as Request);
  await Promise.all([start('a1'), start('a2')]);
  assert.deepEqual(agents.map((a) => a.id).sort(), ['a1', 'a2']);
});

test("a bot's reply is passed on while Claude writes it, and only bots get the hook", async () => {
  assert.equal(hookSettings('/app', '/state').hooks.MessageDisplay, undefined);
  assert.match(
    hookSettings('/app', '/state', undefined, true).hooks.MessageDisplay[0].hooks[0].command,
    /MessageDisplay$/,
  );
  const events: unknown[] = [];
  let bot: string | undefined = 'ada';
  const services = { sessions: { get: () => ({ id: 's1', bot }) } } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit: (e: unknown) => events.push(e) } } as unknown as Context, services).module.routes!(router);
  const show = (payload: object) =>
    handler({
      caller: { id: 'session:s1' },
      params: { event: 'MessageDisplay' },
      json: async () => payload,
    } as unknown as Request);
  await show({ message_id: 'm1', index: 0, delta: 'Hello\n' });
  await show({ message_id: 'm1', index: 1, delta: '', final: true });
  bot = undefined;
  await show({ message_id: 'm2', index: 0, delta: 'not a bot' });
  const base = { type: 'session.stream', sessionId: 's1', messageId: 'm1' };
  assert.deepEqual(events, [
    { ...base, index: 0, final: false, delta: 'Hello\n' },
    { ...base, index: 1, final: true, delta: '' },
  ]);
});

test('a crew session is reported once it messages its starter, until it gets new input', async () => {
  const set: boolean[] = [];
  const session = { id: 'p-2', status: 'working', startedBy: 'session:p-1', parentId: null, name: 'crew' };
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => session,
      setReported: (_id: string, reported: boolean) => set.push(reported),
      setStatus: () => {},
      nameFromMr: () => {},
    },
    notify: { yourTurn: () => {}, needsYou: () => {} },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const hook = (event: string, payload: object) =>
    handler({ caller: { id: 'session:p-2' }, params: { event }, json: async () => payload } as unknown as Request);
  const send = (to: string, success = true) =>
    hook('PostToolUse', { tool_name: 'SendMessage', tool_input: { to }, tool_response: { success } });

  await send('tmux shub-p-9:');
  await send('tmux shub-p-1:', false);
  await hook('UserPromptSubmit', { prompt: '<task-notification>done</task-notification>' });
  assert.deepEqual(set, []);
  await send('tmux shub-p-1:');
  await hook('UserPromptSubmit', { prompt: 'one more thing' });
  assert.deepEqual(set, [true, false]);
});

test('a turn that says only "." is announced as silent and pushes nothing', async () => {
  const seen: string[] = [];
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => ({ id: 's1', status: 'working', claudeSessionId: null }),
      setReported: () => {},
      setPermissionMode: () => {},
      setStatus: () => {},
    },
    notify: { yourTurn: () => seen.push('push'), needsYou: () => {} },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  const bus = { emit: (e: { type: string }) => seen.push(e.type) };
  create({ bus } as unknown as Context, services).module.routes!(router);
  const stop = (last_assistant_message: string) =>
    handler({
      caller: { id: 'session:s1' },
      params: { event: 'Stop' },
      json: async () => ({ last_assistant_message }),
    } as unknown as Request);
  await stop(' . ');
  assert.deepEqual(
    seen.filter((s) => s === 'push' || s === 'session.silent'),
    ['session.silent'],
  );
  seen.length = 0;
  await stop('Done.');
  assert.deepEqual(
    seen.filter((s) => s === 'push' || s === 'session.silent'),
    ['push'],
  );
});

test('a prompt queued while a question dialog is open keeps the question', async () => {
  const set: unknown[] = [];
  let open = true;
  const services = {
    stats: { hook() {} },
    sessions: {
      get: () => ({
        id: 's1',
        name: 'Bot',
        status: 'needs-you',
        claudeSessionId: null,
        pendingPermission: { tool: 'AskUserQuestion', summary: 'Which colour?' },
      }),
      dialogOpen: () => open,
      setReported: () => {},
      setPermissionMode: () => {},
      nameFromMr: () => {},
      setStatus: (...args: unknown[]) => set.push(args[1]),
    },
    notify: { yourTurn: () => {}, needsYou: () => {} },
  } as unknown as Services;
  let handler!: (req: Request) => Promise<unknown>;
  const router = { add: (_spec: string, h: typeof handler) => (handler = h) } as unknown as Router;
  create({ bus: { emit() {} } } as unknown as Context, services).module.routes!(router);
  const prompt = () =>
    handler({
      caller: { id: 'session:s1' },
      params: { event: 'UserPromptSubmit' },
      json: async () => ({ prompt: 'queued note' }),
    } as unknown as Request);
  await prompt();
  assert.deepEqual(set, []);
  // Answered with Esc in the terminal: the input box is back, the next prompt clears the card.
  open = false;
  await prompt();
  assert.deepEqual(set, ['working']);
});
