import { readFileSync } from 'node:fs';
import {
  shownStatus,
  type Approval,
  type ChatMessage,
  type RemoteStarted,
  type Session,
  type StartSessionRequest,
} from '../../shared/api.ts';
import { api, CliError, output, parse, table } from './lib/client.ts';
import { findProject } from './lib/projects.ts';

export const summary = 'List, start, rename, park or inspect sessions.';
export const usage = `shub session list [--project <id|name>]
shub session start <project|global> [--prompt <text>] [--button <id> [--input <text>]] [--name <name>] [--shell] [--automated]
                                     [--machine auto|local|<name>]  (a paired machine, see shub remote; only with
                                     --prompt. auto: the first with room, else here. A bot's crew defaults to auto)
                   [--resume <claude session id>]   (reopens that conversation in its own folder, a worktree too)
shub session status [<session id>]   (defaults to $SHUB_SESSION_ID inside a session)
shub session read <session id> [--last <n>]   (what was said there; default the last 5 messages)
shub session rename <name> [--id <session id>]   (defaults to $SHUB_SESSION_ID; a session may only rename itself)
shub session wait <what for> [--check <what to look at>] [--every <minutes>] [--then <prompt>] [--id <session id>]
                                     (parks the session as "waiting"; --check lets Haiku look every --every minutes, default 30;
                                     once it happened shub types --then into the session ({summary} = the check's answer),
                                     without --then it notifies you; use --then only for clear yes/no waits)
shub session ready [--id <session id>]   (ends the wait: back to "your turn", with a notification when a session calls it)
shub session link <url> [--label <label>] [--id <session id>]
                                     (pins a link as a chip on the session's tab; defaults to $SHUB_SESSION_ID)
shub session todo <text>... [--id <session id>]   (sets your "Your turn" list in the crew panel, one entry per argument;
                                     replaces the old list; --clear empties it)
shub session board <file.json|->  [--id <session id>]   (the progress board in the crew panel; - reads stdin;
                                     {"stages":["Refine","Review","Live"],"groups":[{"title":"M0","items":
                                     [{"title":"#1 Fix date","url":"https://…","stage":2,"status":"in review","state":"work"}]}]};
                                     state: wait, work, test, done or open (colour; "wait" and "work" are listed on top);
                                     replaces the old one; --clear removes it)
shub session budget <n>              (inside a session: ask once to start up to n sessions without further approvals)
shub session close [<session id>]    (defaults to $SHUB_SESSION_ID; closing a session you did not start waits for your OK)`;

export async function run(args: string[], opts: { json: boolean }): Promise<void> {
  const [sub, ...rest] = args;
  const { positional, flags } = parse(rest, [
    'project',
    'prompt',
    'button',
    'input',
    'name',
    'id',
    'check',
    'every',
    'then',
    'label',
    'last',
    'machine',
    'resume',
  ]);
  if (sub === 'list' || sub === undefined) return list(flags.project, opts.json);
  if (sub === 'start') return start(positional[0], flags, opts.json);
  if (sub === 'status') return status(positional[0] ?? process.env.SHUB_SESSION_ID, opts.json);
  if (sub === 'read') return read(positional[0], flags.last, opts.json);
  if (sub === 'rename') {
    return rename(
      typeof flags.id === 'string' ? flags.id : process.env.SHUB_SESSION_ID,
      positional.join(' '),
      opts.json,
    );
  }
  const self = typeof flags.id === 'string' ? flags.id : process.env.SHUB_SESSION_ID;
  if (sub === 'wait') return wait(self, positional.join(' '), flags, opts.json);
  if (sub === 'ready') return wait(self, null, flags, opts.json);
  if (sub === 'link') return link(self, positional[0], flags.label, opts.json);
  if (sub === 'todo') return todo(self, positional, flags.clear === true, opts.json);
  if (sub === 'board') return board(self, positional[0], flags.clear === true, opts.json);
  if (sub === 'budget') return budget(self, positional[0], opts.json);
  if (sub === 'close') return close(positional[0] ?? process.env.SHUB_SESSION_ID, opts.json);
  throw new CliError(`unknown subcommand "${sub}"\n${usage}`);
}

/** The sessions here and the crews on paired machines (an older server has no crews). */
async function allSessions(): Promise<Session[]> {
  const here = await api<Session[]>('GET', '/api/sessions');
  return [...here, ...(await api<Session[]>('GET', '/api/remote/crews').catch(() => []))];
}

const isRemote = (r: Session | RemoteStarted | { approval: Approval }): r is RemoteStarted =>
  'remote' in r && 'id' in r.remote!;

async function list(projectRef: string | true | undefined, json: boolean): Promise<void> {
  let sessions = await allSessions();
  if (typeof projectRef === 'string') {
    const project = await findProject(projectRef);
    sessions = sessions.filter((s) => s.projectId === project.id);
  }
  output(sessions, json, () =>
    sessions.length
      ? table([
          ['ID', 'NAME', 'KIND', 'STATUS', 'PROJECT', 'FOLDER'],
          ...sessions.map((s) => [s.id, s.name, s.kind, shownStatus(s), s.projectId ?? 'global', s.cwd]),
        ])
      : 'No sessions.',
  );
}

async function start(ref: string | undefined, flags: Record<string, string | true>, json: boolean): Promise<void> {
  if (!ref) throw new CliError(`usage:\n${usage}`);
  const global = ref === 'global';
  const request: StartSessionRequest = {
    projectId: global ? null : (await findProject(ref)).id,
    kind: global ? 'global' : flags.shell ? 'shell' : 'claude',
  };
  if (typeof flags.name === 'string') request.name = flags.name;
  if (typeof flags.prompt === 'string') request.prompt = flags.prompt;
  if (typeof flags.button === 'string') request.buttonId = flags.button;
  if (typeof flags.input === 'string') request.input = flags.input;
  if (flags.automated) request.automated = true;
  if (flags.machine === true) throw new CliError('--machine auto|local|<name>');
  if (typeof flags.machine === 'string') request.machine = flags.machine;
  if (typeof flags.resume === 'string') request.resumeClaudeSessionId = flags.resume;
  if (request.prompt && request.buttonId) throw new CliError('use either --prompt or --button, not both');
  const result = await api<Session | RemoteStarted | { approval: Approval }>('POST', '/api/sessions', request);
  output(result, json, () =>
    'approval' in result
      ? `Waiting for approval in shub: ${result.approval.summary} (${result.approval.id}).`
      : isRemote(result)
        ? `Started ${result.remote.name} on ${result.remote.machine} (${result.remote.id}). Its last message comes to you as its report.`
        : `Started ${result.name} (${result.id}).`,
  );
}

async function status(id: string | undefined, json: boolean): Promise<void> {
  if (!id) throw new CliError('which session? Pass an id (see "shub session list").');
  const session = (await allSessions()).find((s) => s.id === id);
  if (!session) throw new CliError(`no session "${id}"`);
  output(
    session,
    json,
    () => `${session.name} (${session.id}): ${shownStatus(session)}, last activity ${session.lastActivityAt}`,
  );
}

async function read(id: string | undefined, last: string | true | undefined, json: boolean): Promise<void> {
  if (!id) throw new CliError('which session? Pass an id (see "shub session list").');
  const n = last === undefined ? 5 : Number(last);
  if (!Number.isInteger(n) || n < 1) throw new CliError('--last takes a number of messages, e.g. --last 20');
  const all = await api<ChatMessage[]>('GET', `/api/sessions/${encodeURIComponent(id)}/messages`);
  const said = all.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-n);
  output(said, json, () => (said.length ? said.map((m) => `[${m.role}] ${m.text}`).join('\n\n') : 'Nothing said yet.'));
}

async function rename(id: string | undefined, name: string, json: boolean): Promise<void> {
  if (!name) throw new CliError(`usage:\n${usage}`);
  if (!id) throw new CliError('which session? Pass --id (see "shub session list").');
  const result = await api<Session>('PATCH', `/api/sessions/${encodeURIComponent(id)}`, { name });
  output(result, json, () => `Renamed ${result.id} to ${result.name}.`);
}

async function wait(
  id: string | undefined,
  reason: string | null,
  flags: Record<string, string | true>,
  json: boolean,
): Promise<void> {
  if (reason === '') throw new CliError(`usage:\n${usage}`);
  if (!id) throw new CliError('which session? Pass --id (see "shub session list").');
  const body: Record<string, unknown> = { waitingFor: reason };
  if (typeof flags.check === 'string') {
    body.waitCheck = flags.check;
    if (/yes\s*\/\s*no|ja\s*\/\s*nein|answer is|antwort ist/i.test(flags.check))
      console.error(
        'warning: --check names its own answer format; the checker replies HAPPENED / NOT YET, so describe what to look at instead.',
      );
  }
  if (typeof flags.then === 'string') body.waitOnDone = flags.then;
  if (typeof flags.every === 'string') {
    const every = Number(flags.every);
    if (!Number.isFinite(every)) throw new CliError('--every takes minutes, e.g. --every 30');
    body.waitEveryMinutes = every;
  }
  const result = await api<Session>('PATCH', `/api/sessions/${encodeURIComponent(id)}`, body);
  output(result, json, () =>
    result.waitingFor
      ? `${result.name} waits for: ${result.waitingFor}${result.waitCheck ? ` (checked every ${result.waitCheck.everyMinutes} min)` : ''}.`
      : `${result.name} is ready again.`,
  );
}

async function link(id: string | undefined, url: string | undefined, label: string | true | undefined, json: boolean) {
  if (!url) throw new CliError(`usage:\n${usage}`);
  if (!id) throw new CliError('which session? Pass --id (see "shub session list").');
  const body = { label: typeof label === 'string' ? label : new URL(url).host, url };
  const result = await api<Session>('POST', `/api/sessions/${encodeURIComponent(id)}/links`, body);
  output(result, json, () => `Linked ${body.label} to ${result.name}.`);
}

async function todo(id: string | undefined, todos: string[], clear: boolean, json: boolean): Promise<void> {
  // No texts and no --clear is a slip, not "wipe my list".
  if (clear === todos.length > 0) throw new CliError(`usage:\n${usage}`);
  if (!id) throw new CliError('which session? Pass --id (see "shub session list").');
  const result = await api<Session>('PUT', `/api/sessions/${encodeURIComponent(id)}/todos`, { todos });
  output(result, json, () =>
    clear ? `Cleared the list of ${result.name}.` : `Set ${todos.length} on ${result.name}.`,
  );
}

async function board(id: string | undefined, file: string | undefined, clear: boolean, json: boolean): Promise<void> {
  if (clear === !!file) throw new CliError(`usage:\n${usage}`);
  if (!id) throw new CliError('which session? Pass --id (see "shub session list").');
  let body: unknown = null;
  if (file) {
    try {
      body = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'));
    } catch (err) {
      throw new CliError(`cannot read the board: ${(err as Error).message}`);
    }
  }
  const result = await api<Session>('PUT', `/api/sessions/${encodeURIComponent(id)}/board`, { board: body });
  output(result, json, () => `${clear ? 'Cleared' : 'Set'} the board of ${result.name}.`);
}

async function budget(id: string | undefined, starts: string | undefined, json: boolean): Promise<void> {
  if (!starts) throw new CliError(`usage:\n${usage}`);
  if (!id) throw new CliError('only inside a shub session');
  const result = await api<{ approval: Approval }>('POST', `/api/sessions/${encodeURIComponent(id)}/budget`, {
    starts: Number(starts),
  });
  output(result, json, () => `Waiting for approval in shub: ${result.approval.summary} (${result.approval.id}).`);
}

async function close(id: string | undefined, json: boolean): Promise<void> {
  if (!id) throw new CliError('which session? Pass an id (see "shub session list").');
  const result = await api<{ ok: boolean } | { approval: Approval }>(
    'DELETE',
    `/api/sessions/${encodeURIComponent(id)}`,
  );
  output(result, json, () =>
    'approval' in result
      ? `Waiting for approval in shub: ${result.approval.summary} (${result.approval.id}).`
      : `Closed ${id}.`,
  );
}
