import { api, CliError, output } from './lib/client.ts';

export const summary = 'Call something in to a bot.';
export const usage = `shub bot tell <bot> <text>...
                (typed into the bot's session as a call-in; a sleeping bot starts with it.
                 Needs the access token, so it does not work from inside a shub session.)`;

export async function run(args: string[], opts: { json: boolean }): Promise<void> {
  const [sub, slug, ...words] = args;
  const text = words.join(' ').trim();
  if (sub !== 'tell' || !slug || !text) throw new CliError(`usage:\n${usage}`);
  const result = await api('POST', `/api/bots/${encodeURIComponent(slug)}/tell`, { text });
  output(result, opts.json, () => `Told ${slug}.`);
}
