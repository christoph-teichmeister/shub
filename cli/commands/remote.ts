import type { RemoteCaller, RemoteMachine } from '../../shared/api.ts';
import { api, CliError, output, table } from './lib/client.ts';

export const summary = 'Let another shub host start sessions on this one, or pair with a host to do that there.';
export const usage = [
  'shub remote                      both lists',
  'shub remote code                 a one-time code that lets a host work on THIS machine (5 minutes)',
  'shub remote revoke <id>          that host may no longer work here',
  'shub remote add <url> <code>     pair with the machine that made the code, to work there',
  'shub remote remove <id>          forget a machine',
  '',
  '<id> may be a unique prefix.',
].join('\n');

function find<T extends { id: string }>(list: T[], prefix: string | undefined): T {
  if (!prefix) throw new CliError(`missing id.\n${usage}`);
  const matches = list.filter((e) => e.id.startsWith(prefix));
  if (matches.length !== 1) throw new CliError(`${matches.length ? 'several' : 'no'} entries match "${prefix}"`);
  return matches[0];
}

export async function run(args: string[], opts: { json: boolean }): Promise<void> {
  const [action, value, code] = args;
  if (!action || action === 'list') {
    const callers = await api<RemoteCaller[]>('GET', '/api/remote/callers');
    const machines = await api<RemoteMachine[]>('GET', '/api/remote/machines');
    return output({ callers, machines }, opts.json, () =>
      [
        'May work here:',
        callers.length ? table(callers.map((c) => [c.id.slice(0, 8), c.name, c.lastSeenAt ?? 'never'])) : 'nobody',
        '',
        'This host may work on:',
        machines.length ? table(machines.map((m) => [m.id.slice(0, 8), m.name, m.url])) : 'nothing',
      ].join('\n'),
    );
  }
  if (action === 'code') {
    const made = await api<{ code: string; expiresAt: string; url?: string }>('POST', '/api/remote/code');
    return output(made, opts.json, () =>
      [
        `Code: ${made.code} (single use, until ${new Date(made.expiresAt).toLocaleTimeString()})`,
        made.url
          ? `On the other host: shub remote add ${made.url} ${made.code}`
          : 'This host has no tailnet address yet: share it first (Settings > Devices, phone access).',
      ].join('\n'),
    );
  }
  if (action === 'add') {
    if (!value || !code) throw new CliError(`usage:\n${usage}`);
    const machine = await api<RemoteMachine>('POST', '/api/remote/machines', { url: value, code });
    return output(machine, opts.json, () => `Paired: this host may start sessions on ${machine.name}.`);
  }
  if (action === 'revoke') {
    const caller = find(await api<RemoteCaller[]>('GET', '/api/remote/callers'), value);
    await api('DELETE', `/api/remote/callers/${encodeURIComponent(caller.id)}`);
    return output({ ok: true }, opts.json, () => `${caller.name} may no longer work here`);
  }
  if (action === 'remove') {
    const machine = find(await api<RemoteMachine[]>('GET', '/api/remote/machines'), value);
    await api('DELETE', `/api/remote/machines/${encodeURIComponent(machine.id)}`);
    return output({ ok: true }, opts.json, () => `${machine.name} forgotten`);
  }
  throw new CliError(`unknown action "${action}".\n${usage}`);
}
