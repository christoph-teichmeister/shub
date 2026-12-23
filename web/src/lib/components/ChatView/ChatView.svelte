<script module lang="ts">
  /** A file attached in a chat: its path is already typed into Claude's prompt; `url` previews a picture. */
  type Shot = { name: string; url?: string };
  // Kept across session switches (the prompt keeps the paths too). ponytail: a reload forgets the thumbnails.
  const kept = new Map<string, Shot[]>();
</script>

<script lang="ts">
  import { avatarSrc } from '../../bots.ts';
  import type { ChatDelta, ChatMessage, Session } from '../../../../../shared/api.ts';
  import { api } from '../../stores/api.ts';
  import { isSent } from '../../sent.ts';
  import { countWords, readingMs } from '../../typing.ts';
  import { parseDraft } from '../../draft.ts';
  import Typed from './Typed.svelte';
  import { app, sendKeys } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';
  import Icon from '../Icon/Icon.svelte';
  import Preview from '../NotesPanel/Preview.svelte';
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';
  import { store, stored } from '../../stored.ts';

  interface Props {
    session: Session;
    /** Shown between the messages and the input: permission question, command chips. */
    children?: Snippet;
    /** A bot's chat looks like a messenger: its avatar beside its messages, typing dots while it works. */
    bot?: { name: string; avatar?: string | null };
  }
  let { session, children, bot }: Props = $props();

  let messages = $state<ChatMessage[]>([]);
  let loaded = $state(false);
  let list = $state<HTMLElement>();
  let stuck = true;
  let behind = $state(false); // scrolled up while new messages arrive: offer the way back down
  /** Messages that arrived while the chat was open: only those fly in. */
  const arrived = new Set<string>();
  /** Bot replies that type themselves in: the word each has reached. History is never in it. */
  const typed = new Map<string, number>();
  // What was streamed before this chat opened is not typed again.
  // svelte-ignore state_referenced_locally
  let streamWords = $state(countWords(parseDraft(app.streams[session.id]?.text.trim() ?? '')));

  // svelte-ignore state_referenced_locally
  let shots = $state<Shot[]>(kept.get(session.id) ?? []);
  // svelte-ignore state_referenced_locally
  $effect(() => void kept.set(session.id, [...shots]));
  let attaching = $state(0); // uploads under way
  // A permission or question dialog is open: a path typed or a bare Enter would answer it.
  const asking = $derived(!!session.pendingPermission);
  let picker = $state<HTMLInputElement>();
  // The same route the terminal's paste and drop use: saved, and its path typed into the prompt.
  async function attach(files: Iterable<File>) {
    attaching++;
    try {
      for (const body of files) {
        await api('sessionPaste', { params: { id: session.id }, body });
        shots.push({ name: body.name, url: body.type.startsWith('image/') ? URL.createObjectURL(body) : undefined });
      }
    } catch (err) {
      toastError(err);
    } finally {
      attaching--;
    }
  }
  function take(e: Event, data: DataTransfer | null) {
    // Copied cells or office text come with a picture of themselves: the text is what was meant.
    if (!canType || asking || !data?.files.length || (e.type === 'paste' && data.getData('text/plain'))) return;
    e.preventDefault();
    void attach([...data.files]);
  }
  // A sent picture, loaded through the API (a phone app's other machine needs its token).
  const picture = (path: string) => (img: HTMLImageElement) => {
    let url = '';
    let gone = false;
    api<Blob>('image', { query: { path }, blob: true }).then(
      (blob) => !gone && (img.src = url = URL.createObjectURL(blob)),
      () => (img.alt = 'Picture no longer there'),
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  };

  /** Sent from here but not in the transcript yet (Claude Code writes it after the prompt hooks): shown at once.
   *  ponytail: matched by text; a prompt a hook swallows for good stays until the chat is reopened. */
  let pending = $state<{ key: number; text: string; shots: Shot[] }[]>([]);
  let sent = 0;

  let shown = $state(0);
  const onvisible = () => document.visibilityState === 'visible' && shown++;

  // On every nudge (session.messages: a hook, or the server seeing the transcript grow) fetch what is new after `offset`
  // and merge it by id; a full load on the first call, when /clear gives the session a new transcript, or when the
  // socket or tab comes back (nudges missed meanwhile are gone, the offset still catches up).
  let offset = '';
  let seen = '';
  function merge(d: ChatDelta) {
    if (d.reset) return d.messages;
    const next = [...messages];
    for (const m of d.messages) {
      const i = next.findIndex((x) => x.id === m.id);
      if (i < 0) next.push(m);
      else if (m.role === 'tool' && next[i].role === 'tool')
        next[i] = { ...next[i], status: m.status, result: m.result };
      else next[i] = m;
    }
    return next.slice(-200);
  }
  $effect(() => {
    void app.messagesVersion[session.id];
    void app.connected;
    void shown;
    if (seen !== (session.claudeSessionId ?? '')) {
      // Another transcript (/clear): what was sent into the old one is not coming. Not for the first id.
      if (seen) pending = [];
      seen = session.claudeSessionId ?? '';
      offset = '';
    }
    let stale = false;
    api<ChatDelta | ChatMessage[]>('sessionMessages', { params: { id: session.id }, query: { after: offset } }).then(
      (next) => {
        if (stale) return;
        const d = Array.isArray(next) ? { messages: next, offset: 0, reset: true } : next;
        offset = d.reset && Array.isArray(next) ? '' : String(d.offset);
        if (loaded) {
          const known = new Set(messages.map((m) => m.id));
          // What was streamed is already on screen: it must not fly in a second time.
          const streamed = app.streams[session.id]?.text.trim().slice(0, 40);
          for (const m of d.messages)
            if (known.has(m.id)) continue;
            else if (streamed && m.role === 'assistant' && m.text.startsWith(streamed))
              typed.set(m.id, streamWords); // carries on where the stream's bubble got to
            else {
              arrived.add(m.id);
              if (m.role === 'assistant') typed.set(m.id, 0);
            }
        }
        // The transcript's copy of a sent message takes the bubble's place without flying in again. On the first load only the newest prompt can be it.
        const prompts = d.messages.filter((m) => m.role === 'user');
        for (const m of loaded ? prompts.filter((p) => !messages.some((x) => x.id === p.id)) : prompts.slice(-1)) {
          const i = pending.findIndex((p) => isSent(m.text, p.text));
          if (i < 0) continue;
          for (const s of pending.splice(i, 1)[0].shots) if (s.url) URL.revokeObjectURL(s.url);
          arrived.delete(m.id);
        }
        messages = merge(d);
        loaded = true;
        if (!stuck && d.messages.length) behind = true;
      },
      () => (loaded = true),
    );
    return () => (stale = true);
  });

  // Stay at the bottom while it is where the reader is; scrolling up to read stops the follow. Only a move up does:
  // content growing under a reader at the end, or a smooth scroll still under way, is not "scrolled up".
  let lastTop = 0;
  const atEnd = () => !list || list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const onscroll = () => {
    if (atEnd()) {
      stuck = true;
      behind = false;
    } else if (list!.scrollTop < lastTop) stuck = false;
    lastTop = list!.scrollTop;
  };
  const toEnd = () => {
    stuck = true;
    list?.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  };
  // Whatever changes a height (messages, a picture loading, the reply streaming, the composer growing) keeps the end.
  const follow = (feed: HTMLElement) => {
    const box = feed.parentElement!;
    const sizes = new ResizeObserver(() => stuck && box.scrollTo({ top: box.scrollHeight, behavior: 'instant' }));
    sizes.observe(box);
    sizes.observe(feed);
    return () => sizes.disconnect();
  };
  // A click on this chat where it is already open (sidebar row, pane link, tab) goes to the end again.
  function reselect(e: MouseEvent) {
    const again = `a[href$="/${encodeURIComponent(session.id)}"], [aria-label="Panes"] [role="tab"][aria-selected="true"]`;
    if ((e.target as Element).closest?.(again)) toEnd();
  }

  // The caller keys this component by session id, so the id never changes under it.
  // svelte-ignore state_referenced_locally
  const DRAFT = `shub.chatDraft.${session.id}`;
  let text = $state(stored(DRAFT) ?? '');
  $effect(() => store(DRAFT, text || null));

  // Only Control types text (paste); a Prompts phone answers questions with the buttons.
  const canType = $derived(!app.me?.caller?.level || app.me.caller.level === 'control');
  let sending = $state(false);
  let held = $state(false); // no Stop right after a send: the second tap of a double tap would hit it
  // A bot reads what you sent before its typing dots show. Only for what is sent from this open chat.
  let reading = $state(false);
  let readTimer: ReturnType<typeof setTimeout>;
  async function send(e: SubmitEvent) {
    e.preventDefault();
    const body = text.trim();
    if ((!body && (!shots.length || asking)) || sending || attaching) return;
    sending = true;
    const key = ++sent;
    // A command (/compact, !ls) never comes back from the transcript as a message: no bubble for it.
    if (shots.length || !/^(\/[\w:-]+(\s|$)|!)/.test(body)) pending.push({ key, text: body, shots });
    const sentShots = shots;
    if (bot && !typing) {
      clearTimeout(readTimer);
      reading = true;
      readTimer = setTimeout(() => (reading = false), readingMs(body));
    }
    shots = [];
    text = '';
    stuck = true;
    void tick().then(toEnd);
    try {
      // Pasted (bracketed), so newlines stay in the message, and submitted by the server in one call.
      // Only pictures: they are in the prompt already, Enter sends them.
      if (body) await api('sessionPaste', { params: { id: session.id }, body: { text: body, submit: true } });
      else await api('sessionKeys', { params: { id: session.id }, body: { keys: ['Enter'] } });
    } catch (err) {
      pending = pending.filter((p) => p.key !== key);
      reading = false;
      shots = [...sentShots, ...shots];
      // Back into the input, ahead of anything typed meanwhile.
      text = text.trim() ? `${body}\n${text}` : body;
      store(DRAFT, text); // the chat may be closed by now, its draft effect with it
      toastError(err);
    } finally {
      sending = false;
      held = true;
      setTimeout(() => (held = false), 600);
    }
  }

  // With a mouse and keyboard Enter sends and Shift+Enter breaks the line; on a phone Enter is a new line.
  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !matchMedia('(pointer: fine)').matches) return;
    e.preventDefault();
    (e.currentTarget as HTMLTextAreaElement).form?.requestSubmit();
  }

  const STATUS = { running: 'running', ok: 'done', error: 'failed' } as const;

  // A run of tool calls is noise between two messages: one folded line, the calls inside.
  type Tool = Extract<ChatMessage, { role: 'tool' }>;
  type Item = Exclude<ChatMessage, { role: 'tool' }> | { id: string; role: 'tools'; calls: Tool[] };
  const items = $derived.by(() => {
    const out: Item[] = [];
    for (const m of messages) {
      const last = out.at(-1);
      if (m.role !== 'tool') out.push(m);
      else if (last?.role === 'tools') last.calls.push(m);
      else out.push({ id: m.id, role: 'tools', calls: [m] });
    }
    return out;
  });
  // The reply as Claude writes it, until the transcript has it (its ids differ, so matched by text).
  const stream = $derived(bot ? app.streams[session.id] : undefined);
  const live = $derived(stream?.text.trim() ?? '');
  // Only a finished reply is looked up: a half one may start like an earlier one ("Done.").
  const written = $derived(
    !!live &&
      !!stream?.final &&
      messages
        .slice(messages.findLastIndex((m) => m.role === 'user') + 1)
        .some((m) => m.role === 'assistant' && (live === m.text || live.endsWith(m.text))),
  );
  $effect(() => {
    if (written) delete app.streams[session.id];
  });
  $effect(() => {
    if (!live) streamWords = 0;
  });
  // Claude waiting for a permission or an answer is not typing.
  const typing = $derived(session.status === 'working' && !session.pendingPermission);
  const names = (calls: Tool[]) => [...new Set(calls.map((c) => c.name).filter(Boolean))].join(', ');
</script>

<svelte:document onvisibilitychange={onvisible} onclick={reselect} />

{#snippet thumbs(list: Shot[])}
  {#each list as s, i (i)}
    {#if s.url}<img src={s.url} alt={s.name} />{:else}<span class="file">{s.name}</span>{/if}
  {/each}
{/snippet}

{#snippet face(working = false)}
  {#if bot?.avatar}<img class="face" src={avatarSrc(bot.avatar, working)} alt="" />{:else}<span class="face"
      ><Icon name="sparkle" /></span
    >{/if}
{/snippet}

<!-- Paste and drop attach files, anywhere in the chat. -->
<div
  class="chat"
  class:messenger={bot}
  role="group"
  onpaste={(e) => take(e, e.clipboardData)}
  ondragover={(e) => canType && e.dataTransfer?.types.includes('Files') && e.preventDefault()}
  ondrop={(e) => take(e, e.dataTransfer)}
>
  <!-- Opening a tool call is reading it: no follow that would push its line away. -->
  <div
    class="list"
    bind:this={list}
    {onscroll}
    ontogglecapture={() => (stuck = atEnd())}
    role="log"
    aria-label="Conversation"
  >
    <div class="feed" {@attach follow}>
      {#each items as m, i (m.id)}
        {#if m.role === 'user'}
          <div class="user" class:fresh={arrived.has(m.id)}>
            {#each m.images ?? [] as path (path)}<img {@attach picture(path)} alt="Your attachment" />{/each}
            <p>{m.images ? m.text.replace(/\[Image #\d+\]\s*/g, '') : m.text}</p>
          </div>
        {:else if m.role === 'assistant' && bot}
          <!-- The avatar once per turn: at the first message after yours. -->
          {@const first = items.slice(0, i).findLast((x) => x.role !== 'tools')?.role !== 'assistant'}
          <div class="row" class:fresh={arrived.has(m.id)}>
            {#if first}{@render face()}{:else}<span class="face gap"></span>{/if}
            <div class="assistant">
              {#if typed.has(m.id)}
                <Typed md={m.text} from={typed.get(m.id)} onword={(n) => typed.set(m.id, n)} />
              {:else}
                <Preview md={m.text} bare />
              {/if}
            </div>
          </div>
        {:else if m.role === 'assistant'}
          <div class="assistant"><Preview md={m.text} bare /></div>
        {:else}
          {@const bad = m.calls.filter((c) => c.status === 'error').length}
          {@const busy = m.calls.some((c) => c.status === 'running')}
          <details class="group" class:failed={bad > 0}>
            <summary>
              <span class="name">{m.calls.length} {m.calls.length === 1 ? 'tool call' : 'tool calls'}</span>
              <span class="summary">{names(m.calls)}</span>
              <span class="state">{bad ? `${bad} failed` : busy ? 'running' : 'done'}</span>
            </summary>
            {#each m.calls as c (c.id)}
              <details class="tool" class:failed={c.status === 'error'}>
                <summary>
                  <span class="name">{c.name}</span>
                  <span class="summary">{c.summary}</span>
                  <span class="state">{STATUS[c.status]}</span>
                </summary>
                {#if c.result}<pre class="result">{c.result}</pre>{/if}
              </details>
            {/each}
          </details>
        {/if}
      {:else}
        {#if loaded && !live && !pending.length && !(bot && typing)}<p class="empty">
            No messages yet. Write one below.
          </p>{/if}
      {/each}
      {#each pending as p (p.key)}
        <div class="user fresh">
          {@render thumbs(p.shots)}
          <p>{p.text}</p>
        </div>
      {/each}
      {#if live && !written}
        <div class="row fresh">
          {@render face(true)}
          <div class="assistant"><Typed md={live} from={streamWords} onword={(n) => (streamWords = n)} /></div>
        </div>
      {:else if bot && typing && !reading}
        <div class="row">
          {@render face(true)}
          <div class="assistant typing" role="status">
            <span class="visually-hidden">{bot.name} is typing</span><i></i><i></i><i></i>
          </div>
        </div>
      {/if}
    </div>
  </div>

  {#if behind}
    <button type="button" class="latest" onclick={toEnd}><Icon name="chevron-down" size="sm" /> Latest</button>
  {/if}

  {@render children?.()}

  {#if canType && shots.length}
    <!-- ponytail: no remove button, the path is already in Claude's prompt; hold uploads until send to get one. -->
    <div class="attached" aria-label="Attached">{@render thumbs(shots)}</div>
  {/if}

  {#if canType}
    <form class="input" onsubmit={send}>
      <button
        type="button"
        class="round ghost"
        aria-label="Attach a picture"
        disabled={!!attaching || asking}
        onclick={() => picker?.click()}><Icon name="plus" /></button
      >
      <input
        bind:this={picker}
        type="file"
        accept="image/*"
        multiple
        hidden
        onchange={(e) => {
          void attach([...(e.currentTarget.files ?? [])]);
          e.currentTarget.value = '';
        }}
      />
      <label class="visually-hidden" for="chat-msg">Message to {bot?.name ?? 'Claude'}</label>
      <textarea
        id="chat-msg"
        bind:value={text}
        rows="1"
        placeholder="Message to {bot?.name.replace(/ \(.*\)$/, '') ?? 'Claude'}…"
        enterkeyhint="enter"
        {onkeydown}></textarea>
      {#if session.status === 'working' && !text.trim() && !shots.length && !held && !sending}
        <button
          type="button"
          class="round stop"
          aria-label="Stop Claude"
          onclick={() => {
            pending = []; // Stop hands a still queued message back to Claude's input: it was not sent
            void sendKeys(session.id, ['Escape']);
          }}><Icon name="stop" /></button
        >
      {:else}
        <button
          type="submit"
          class="round"
          aria-label="Send"
          disabled={sending || !!attaching || (!text.trim() && (!shots.length || asking))}><Icon name="send" /></button
        >
      {/if}
    </form>
  {/if}
</div>

<style>
  .chat {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
  }

  .feed {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-3);
    color: var(--fg);
    overflow-wrap: anywhere;
  }

  .latest {
    position: relative;
    align-self: center;
    flex: none;
    height: 0;
    margin-top: calc(-1 * var(--space-10, 2.5rem));
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1-5) var(--space-3);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-xl);
    background: var(--raised);
    color: var(--fg);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .user {
    align-self: flex-end;
    max-width: 85%;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-xl) var(--radius-xl) var(--radius-xs) var(--radius-xl);
    background: var(--raised);
    font-size: var(--text-base);
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
  }

  .user p {
    margin: 0;
    white-space: pre-wrap;
  }

  .user p:empty {
    display: none;
  }

  .user img {
    align-self: flex-end;
    max-width: 100%;
    max-height: 40dvh;
    border-radius: var(--radius-md);
  }

  .attached {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3) 0;
    background: var(--panel);
    font-size: var(--text-sm);
  }

  .attached img {
    width: var(--size-touch);
    height: var(--size-touch);
    border-radius: var(--radius-md);
    object-fit: cover;
  }

  .assistant {
    line-height: 1.5;
  }

  .group {
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .group > summary {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    cursor: pointer;
  }

  .tool {
    padding: var(--space-1-5) var(--space-2-5);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-md);
    background: var(--panel);
    font-size: var(--text-sm);
  }

  .tool summary {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    cursor: pointer;
  }

  .result {
    max-height: 40dvh;
    margin: var(--space-2) 0 0;
    overflow: auto;
    color: var(--fg-2);
    font-family: var(--font-mono);
    white-space: pre-wrap;
  }

  .name {
    flex: none;
    font-weight: var(--weight-semibold);
  }

  .summary {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--fg-2);
    font-family: var(--font-mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .state {
    flex: none;
    color: var(--muted);
  }

  .failed .state {
    color: var(--danger);
  }

  /* Messenger (a bot's chat): bubbles on both sides, no tool calls. */
  .messenger .feed {
    gap: var(--space-2);
  }

  .messenger .user {
    background: var(--primary);
    color: var(--primary-fg);
  }

  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }

  .face {
    flex: none;
    width: var(--size-tile-lg);
    height: var(--size-tile-lg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-round);
    background: var(--raised);
    object-fit: cover;
  }

  .face.gap {
    height: 0;
    background: none;
  }

  .row .assistant {
    min-width: 0;
    max-width: 85%;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-xs) var(--radius-xl) var(--radius-xl) var(--radius-xl);
    background: var(--raised);
  }

  .typing {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-height: var(--size-tile-lg);
  }

  .typing i {
    width: var(--space-1-5);
    height: var(--space-1-5);
    border-radius: var(--radius-round);
    background: var(--muted);
  }

  @media (prefers-reduced-motion: no-preference) {
    .messenger .fresh {
      animation: fly-in var(--duration-base) var(--ease-standard);
    }

    .typing i {
      animation: typing 1.2s var(--ease-standard) infinite;
    }

    .typing i:nth-of-type(2) {
      animation-delay: 0.15s;
    }

    .typing i:nth-of-type(3) {
      animation-delay: 0.3s;
    }
  }

  @keyframes fly-in {
    from {
      opacity: 0;
      transform: translateY(var(--space-4)) scale(0.96);
    }
  }

  @keyframes typing {
    30% {
      opacity: 0.4;
      transform: translateY(calc(-1 * var(--space-1)));
    }
  }

  .empty {
    margin: auto;
    color: var(--muted);
  }

  .input {
    flex: none;
    display: flex;
    align-items: flex-end;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3) calc(var(--space-3) + env(safe-area-inset-bottom));
    background: var(--panel);
  }

  textarea {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--size-touch);
    max-height: 40dvh;
    padding: var(--space-2-5) var(--space-3);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-md);
    background: var(--bg);
    color: var(--fg);
    resize: none;
    field-sizing: content;
  }

  .round {
    flex: none;
    width: var(--size-touch);
    height: var(--size-touch);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--radius-md);
    background: var(--primary);
    color: var(--primary-fg);
    cursor: pointer;
  }

  .round:disabled {
    opacity: 0.5;
  }

  .round.ghost {
    border: var(--hairline) solid var(--line-strong);
    background: var(--raised);
    color: var(--fg-2);
  }

  .round.stop {
    background: var(--danger);
  }
</style>
