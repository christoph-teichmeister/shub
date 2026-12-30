import { api, CliError, output } from './lib/client.ts';
import { toldOutput } from '../../shared/chat.ts';

export const summary = 'Call something in to a bot, run its jobs.';
export const usage = `shub bot tell <bot> <text>...
                (typed into the bot's session as a call-in; a sleeping bot starts with it.
                A bot's chat may run this too: the message is then labelled with that bot)
shub bot jobs <bot> [on|off|--dry-run]
                (its jobs from jobs.json: state, last runs, problems and open questions; --dry-run: what would start now)
shub bot pause|resume <bot> <lock>
                (no more jobs on one thing, and back)
shub bot retry <bot> <key>
                (run a job again that already ran for this state)
shub bot answered <bot> <key> [<reason>...]
                (a run's question is settled: take it off the list. A bot's chat may do this for its own
                bot, with a reason, which \`shub bot jobs <bot>\` then lists)
All but tell need the access token, so they do not work from inside a shub session, except that
a bot's chat may read its own jobs (\`shub bot jobs <bot>\`) and close its own questions.`;

export async function run(args: string[], opts: { json: boolean }): Promise<void> {
  const [sub, slug, ...words] = args;
  const text = words.join(' ').trim();
  const bad = () => new CliError(`usage:\n${usage}`);
  if (!slug) throw bad();
  const bot = `/api/bots/${encodeURIComponent(slug)}`;
  if (sub === 'tell') {
    if (!text) throw bad();
    // From a bot's chat the output is what the chat view shows as a bubble "to <bot>" (takeTold).
    const told = () => (process.env.SHUB_BOT ? toldOutput(slug, text) : `Told ${slug}.`);
    return output(await api('POST', `${bot}/tell`, { text }), opts.json, told);
  }
  if (sub === 'jobs' && text === '--dry-run') {
    const plan = await api<any>('GET', `${bot}/jobs?dryRun=1`);
    return output(
      plan,
      opts.json,
      () =>
        [
          ...plan.jobs.map((j: any) => `${j.blocked ? `- (${j.blocked})` : '+'} ${j.action} ${j.lock}  ${j.key}`),
          ...plan.asks.map((a: any) => `? ${a.text}${a.url ? ` ${a.url}` : ''}`),
        ].join('\n') || 'Nothing to do.',
    );
  }
  const change = ['pause', 'resume', 'retry', 'answered'].includes(sub);
  if (change ? !text : sub !== 'jobs' || !['', 'on', 'off'].includes(text)) throw bad();
  const status: any =
    change || text
      ? await api('POST', `${bot}/jobs`, {
          do: change ? sub : text,
          arg: sub === 'answered' ? words[0] : change ? text : undefined,
          reason: sub === 'answered' ? words.slice(1).join(' ') || undefined : undefined,
        })
      : await api('GET', `${bot}/jobs`);
  output(status, opts.json, () => {
    if (!status.configured) return `${slug} has no jobs.json.`;
    return [
      `jobs ${status.on ? 'on' : 'off'}${status.changed ? ', stopped: config changed, switch on again' : ''}`,
      ...status.running.map((r: any) => `running ${r.action} ${r.lock} (${r.session})${r.held ? ' held' : ''}`),
      ...status.paused.map((l: string) => `paused ${l}`),
      ...(status.last ?? []).map((r: any) => `last ${r.action} ${r.lock}: ${r.outcome} ${r.at}`),
      ...(status.problems ?? []).map((p: string) => `! ${p}`),
      ...status.asks.map((a: any) => `? ${a.text}${a.url ? ` ${a.url}` : ''}  [${a.key}]`),
      ...(status.closed ?? []).map((c: any) => `closed ${c.at} [${c.key}] ${c.text}\n  because: ${c.reason}`),
    ].join('\n');
  });
}
