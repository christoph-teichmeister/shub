import { api, CliError, output, parse } from './lib/client.ts';

export const summary = "Show a page in the Chrome pane next to a session (shub's built-in browser).";
export const usage = `shub browser open <url> [--id <session id>]
                                     (shows an http(s) page in the Chrome pane of the session, e.g. a merge request;
                                      defaults to $SHUB_SESSION_ID. Desktop only: the pane runs on the machine that runs shub)`;

export async function run(args: string[], opts: { json: boolean }): Promise<void> {
  const [sub, ...rest] = args;
  const { positional, flags } = parse(rest, ['id']);
  const url = positional[0];
  if (sub !== 'open' || !url) throw new CliError(`usage: ${usage}`);
  const id = (typeof flags.id === 'string' ? flags.id : undefined) ?? process.env.SHUB_SESSION_ID;
  if (!id) throw new CliError('no session: pass --id <session id> or run inside a shub session ($SHUB_SESSION_ID)');
  const result = await api<{ url: string }>('POST', `/api/sessions/${encodeURIComponent(id)}/browser`, { url });
  output(result, opts.json, () => `Opened ${result.url} in the Chrome pane`);
}
