<script module lang="ts">
  /** A file attached in a chat: its path is already typed into Claude's prompt; `url` previews a picture. */
  type Shot = { name: string; url?: string };
  // Kept across session switches (the prompt keeps the paths too). ponytail: a reload forgets the thumbnails.
  const kept = new Map<string, Shot[]>();
  // Sent pictures by path: a chat opened again shows them at once.
  // ponytail: blob URLs live as long as the page; an LRU if a long-lived tab ever gets heavy.
  const pictures = new Map<string, string | Promise<string>>();
</script>

<script lang="ts">
  import { pictureColor, textOn } from '../../botColor.ts';
  import BotAvatar from '../BotAvatar/BotAvatar.svelte';
  import type { ChatDelta, ChatMessage, Session } from '../../../../../shared/api.ts';
  import { api } from '../../stores/api.ts';
  import { isSent } from '../../sent.ts';
  import { longPress } from '../../longPress.ts';
  import { isEmoji, prependChat, takeReactions } from '../../../../../shared/chat.ts';
  import { isQuoted, plain, quoteOf, splitQuotes, unquoted, withQuotes, type Block } from '../../reply.ts';
  import { countWords, readingMs } from '../../typing.ts';
  import { parseDraft } from '../../draft.ts';
  import Typed from './Typed.svelte';
  import { app, resumeSession, sendKeys } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';
  import Button from '../Button/Button.svelte';
  import Icon from '../Icon/Icon.svelte';
  import ImageViewer from '../ImageViewer/ImageViewer.svelte';
  import Preview from '../NotesPanel/Preview.svelte';
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { fade, scale, slide } from 'svelte/transition';
  import { motionMs } from '../../motion.ts';
  import { store, stored, storedJson } from '../../stored.ts';
  import { messageTime, when } from '../../format.ts';

  interface Props {
    session: Session;
    /** Shown between the messages and the input: permission question, command chips. */
    children?: Snippet;
    /** A bot's chat looks like a messenger: its avatar beside its messages, typing dots while it works. */
    bot?: { name: string; avatar?: string | null; color?: string; projectId?: string | null };
  }
  let { session, children, bot }: Props = $props();
  // Paused: a message wakes it. Until then it takes text only.
  const asleep = $derived(session.status === 'paused');

  // The user's bubbles in a bot's chat are in the bot's colour.
  let sampled = $state<string>();
  const avatar = $derived(bot?.avatar);
  $effect(() => {
    const src = avatar;
    sampled = undefined;
    if (!src) return;
    const img = new Image();
    img.onload = () => src === avatar && (sampled = pictureColor(img));
    img.src = src;
  });
  const own = $derived(bot?.color || sampled);

  // Another bot's message carries only its name (as `botMessage` cleans it). Unknown: plain bubble, stand-in avatar.
  const senderOf = (from: string) => app.bots.find((b) => b.name.replace(/["<>\n]/g, '') === from);
  /** The colour of a sender who picked none, read from its avatar once that is drawn. */
  const tints = new SvelteMap<string, string>();
  function tint(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    const color = pictureColor(img);
    if (color) tints.set(img.getAttribute('src')!, color);
  }

  let messages = $state<ChatMessage[]>([]);
  let loaded = $state(false);
  let list = $state<HTMLElement>();
  let stuck = true;
  let behind = $state(false); // scrolled up while new messages arrive: offer the way back down
  let unseen = $state(0); // how many messages arrived down there since
  /** Messages that arrived while the chat was open: only those fly in. */
  const arrived = new Set<string>();
  /** Messages from an older page: they fade in above (opacity only, so the scroll position holds). */
  const paged = new Set<string>();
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
        const { path } = await api<{ path: string }>('sessionPaste', { params: { id: session.id }, body });
        const url = body.type.startsWith('image/') ? URL.createObjectURL(body) : undefined;
        if (url) pictures.set(path, url); // the sent message shows it without loading it back
        shots.push({ name: body.name, url });
      }
    } catch (err) {
      toastError(err);
    } finally {
      attaching--;
    }
  }
  function take(e: Event, data: DataTransfer | null) {
    // Copied cells or office text come with a picture of themselves: the text is what was meant.
    if (!canType || asking || asleep || !data?.files.length || (e.type === 'paste' && data.getData('text/plain')))
      return;
    e.preventDefault();
    void attach([...data.files]);
  }
  // A sent picture, loaded through the API (a phone app's other machine needs its token).
  function load(path: string) {
    let url = pictures.get(path);
    if (!url) {
      url = api<Blob>('image', { query: { path }, blob: true }).then(
        (blob) => {
          const loaded = URL.createObjectURL(blob);
          pictures.set(path, loaded);
          return loaded;
        },
        (err) => {
          pictures.delete(path);
          throw err;
        },
      );
      pictures.set(path, url);
    }
    return url;
  }
  const picture = (path: string) => (img: HTMLImageElement) => {
    const url = load(path);
    if (typeof url === 'string') img.src = url;
    else
      url.then(
        (src) => (img.src = src),
        () => (img.alt = 'Picture no longer there'),
      );
  };
  let viewer = $state<{ paths: string[]; index: number; src: string | null } | null>(null);
  async function view(paths: string[], index: number) {
    viewer = { paths, index, src: null };
    const src = await Promise.resolve(load(paths[index])).catch(() => '');
    if (viewer?.paths === paths && viewer.index === index) viewer.src = src;
  }

  /** Sent from here but not in the transcript yet (Claude Code writes it after the prompt hooks): shown at once.
   *  ponytail: matched by text; a prompt a hook swallows for good stays until the chat is reopened. */
  let pending = $state<{ key: number; text: string; shots: Shot[] }[]>([]);
  let sent = 0;
  let waking = false; // a message went to a sleeping bot: its new chat brings it

  let shown = $state(0);
  const onvisible = () => document.visibilityState === 'visible' && shown++;

  // On every nudge (session.messages: a hook, or the server seeing the transcript grow) fetch what is new after `offset`
  // and merge it by id; a full load on the first call, when /clear gives the session a new transcript, or when the
  // socket or tab comes back (nudges missed meanwhile are gone, the offset still catches up).
  let offset = '';
  let seen = '';
  /** Byte of the transcript where the loaded messages begin; 0 when nothing is older. */
  let start = $state(0);
  let fetchingOlder = false;
  // Scrolled near the top (or too little loaded to scroll at all): the page before goes in front, what is on screen
  // stays where it is. Not during a jump to a quote: moving the list would stop its scroll.
  async function older() {
    if (!start || fetchingOlder || flash || !list?.clientHeight) return;
    if ((stuck ? list.scrollHeight - list.clientHeight : list.scrollTop) >= 200) return;
    fetchingOlder = true;
    const from = start;
    const transcript = seen;
    try {
      const d = await api<ChatDelta>('sessionMessages', {
        params: { id: session.id },
        query: { before: String(from) },
      });
      if (transcript !== seen || from !== start || !list) return;
      const top = list.scrollTop;
      const height = list.scrollHeight;
      for (const m of d.messages) paged.add(m.id);
      messages = prependChat(d.messages, messages);
      start = d.start ?? 0;
      await tick();
      list.scrollTop = lastTop = top + list.scrollHeight - height;
    } catch (err) {
      toastError(err);
    } finally {
      fetchingOlder = false;
    }
    void tick().then(older); // a page with little in it: go on
  }
  $effect(() => {
    void [messages, start, flash];
    void tick().then(older);
  });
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
    // ponytail: no cap, a chat left open keeps all it loaded; trim at the top (and move `start`) if that gets slow.
    return next;
  }
  $effect(() => {
    void app.messagesVersion[session.id];
    void app.connected;
    void shown;
    if (seen !== (session.claudeSessionId ?? '')) {
      // Another transcript (/clear): what was sent into the old one is not coming. Not for the first id, nor for
      // the message that woke a bot into its new chat.
      if (seen && !waking) pending = [];
      waking = false;
      seen = session.claudeSessionId ?? '';
      offset = '';
      start = 0;
      unseen = 0;
    }
    let stale = false;
    api<ChatDelta | ChatMessage[]>('sessionMessages', { params: { id: session.id }, query: { after: offset } }).then(
      (next) => {
        if (stale) return;
        const d = Array.isArray(next) ? { messages: next, offset: 0, reset: true } : next;
        offset = d.reset && Array.isArray(next) ? '' : String(d.offset);
        let fresh = 0;
        if (loaded) {
          const known = new Set(messages.map((m) => m.id));
          // What was streamed is already on screen: it must not fly in a second time.
          const streamed = takeReactions(app.streams[session.id]?.text ?? '').text.slice(0, 40);
          for (const m of d.messages)
            if (known.has(m.id)) continue;
            else if (streamed && m.role === 'assistant' && m.text.startsWith(streamed))
              typed.set(m.id, (fresh++, streamWords)); // carries on where the stream's bubble got to
            else {
              arrived.add(m.id);
              if (m.role === 'user' || m.role === 'assistant') fresh++;
              if (m.role === 'assistant') typed.set(m.id, 0);
            }
        }
        // The transcript's copy of a sent message takes the bubble's place without flying in again. On the first load only the newest prompt can be it.
        const prompts = d.messages.filter((m) => m.role === 'user');
        for (const m of loaded ? prompts.filter((p) => !messages.some((x) => x.id === p.id)) : prompts.slice(-1)) {
          const i = pending.findIndex((p) => isSent(m.text, p.text));
          if (i < 0) continue;
          pending.splice(i, 1);
          arrived.delete(m.id);
        }
        if (d.reset) start = d.start ?? 0;
        messages = merge(d);
        reactions = d.reactions ?? {};
        loaded = true;
        if (!stuck && d.messages.length) {
          behind = true;
          unseen += fresh;
        }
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
      unseen = 0;
    } else if (list!.scrollTop < lastTop) stuck = false;
    lastTop = list!.scrollTop;
    void older();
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

  // The message being replied to, as the one line that goes into the prompt. Kept with the draft.
  // svelte-ignore state_referenced_locally
  const REPLY = `shub.chatReply.${session.id}`;
  let reply = $state(stored(REPLY) ?? '');
  $effect(() => store(REPLY, reply || null));
  // Quotes already answered, above the one being written under: replying again parks the current one here.
  // svelte-ignore state_referenced_locally
  const PARKED = `shub.chatQuotes.${session.id}`;
  let parked = $state<Block[]>((storedJson(PARKED) as Block[] | null) ?? []);
  $effect(() => store(PARKED, parked.length ? JSON.stringify(parked) : null));
  const answered = $derived(parked.some((b) => b.text.trim()));
  // The quote goes, what was written under it stays.
  function unquote(i: number) {
    if (parked[i].text.trim()) parked[i].quote = '';
    else parked.splice(i, 1);
  }
  let composer = $state<HTMLTextAreaElement>();
  function replyTo(body: string) {
    if (reply || (parked.length && text.trim())) {
      parked.push({ quote: reply, text });
      text = '';
    }
    reply = quoteOf(body);
    composer?.focus();
  }
  // The app's own quotes are one short line and clamped; a hand-typed one that is longer shows in full.
  const whole = (quote: string) => quote.includes('\n') || quote.length > 201;
  // A tap on a quote: the newest earlier message it was taken from (none when it is older than what is loaded so far).
  let flash = $state('');
  let flashTimer: ReturnType<typeof setTimeout>;
  const bodyOf = (m: Item) => (m.role === 'user' ? unquoted(m.text) : m.role === 'assistant' ? m.text : '');
  /** The newest message before `before` that `quote` is from. */
  const quotedFrom = (quote: string, before: number) =>
    items.slice(0, before).findLast((m) => m.role !== 'tools' && isQuoted(bodyOf(m), quote));
  async function jump(quote: string, before: number) {
    const from = quotedFrom(quote, before);
    if (!from) return;
    clearTimeout(flashTimer);
    flash = '';
    await tick(); // a second tap flashes again
    flash = from.id;
    flashTimer = setTimeout(() => (flash = ''), 1600);
    stuck = false;
    list?.querySelector(`[data-id="${CSS.escape(from.id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  // Reactions (a bot's chat): the user's own come with every delta, the bot's are entries among the messages.
  const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  let reactions = $state<Record<string, string>>({});
  const botReactions = $derived.by(() => {
    const out = new Map<string, string>();
    const said: { id: string; text: string }[] = [];
    for (const m of messages) {
      if (m.role === 'user') said.push({ id: m.id, text: unquoted(m.text) });
      else if (m.role === 'reaction') {
        const { quote } = m;
        const target = quote ? said.findLast((u) => isQuoted(u.text, quote)) : said.at(-1);
        if (target) out.set(target.id, m.emoji);
      }
    }
    return out;
  });
  /** The message whose picker is open. */
  let picking = $state<string>();
  const pick = (id: string) => (picking = picking === id ? undefined : id);
  // On the right of its bubble; without room there, above (or below) it on its right edge. Never off the chat.
  function beside(el: HTMLElement) {
    const view = list!.getBoundingClientRect();
    const bubble = el.parentElement!.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = el; // not the rect: it is scaled while opening
    const gap = 8;
    const edge = 4;
    const fits = bubble.right + gap + width <= view.right - edge;
    const left = fits ? bubble.right + gap : Math.max(view.left + edge, bubble.right - width);
    const above = bubble.top - height - gap;
    const top = fits ? bubble.top : above >= view.top + edge ? above : bubble.bottom + gap;
    el.style.left = `${left - bubble.left}px`;
    el.style.top = `${Math.max(view.top + edge, Math.min(top, view.bottom - height - edge)) - bubble.top}px`;
  }
  // The same emoji again takes it back.
  async function react(id: string, emoji: string, body: string, own: boolean) {
    picking = undefined;
    const was = reactions[id];
    const next = was === emoji ? null : emoji;
    if (next) reactions[id] = next;
    else delete reactions[id];
    try {
      await api('sessionReact', {
        params: { id: session.id },
        body: { message: id, emoji: next, quote: quoteOf(body), own },
      });
    } catch (err) {
      if (was) reactions[id] = was;
      else delete reactions[id];
      toastError(err);
    }
  }
  function typedEmoji(input: HTMLInputElement, id: string, body: string, own: boolean) {
    const [first] = new Intl.Segmenter().segment(input.value.trim());
    input.value = '';
    if (first && isEmoji(first.segment)) void react(id, first.segment, body, own);
  }
  // A long press opens the message's menu (a finger has no hover): its time and copy, in a bot's chat reactions too.
  const hold = (id: string) => (bot && !canType ? undefined : longPress(() => pick(id), 'button, a, input, pre, img'));

  // A swipe to the right replies. Not inside something that scrolls sideways itself (code, a table).
  const swipe = (body: string) => (el: HTMLElement) => {
    if (!canType) return;
    let x = 0;
    let y = 0;
    let dx = 0;
    const start = (e: TouchEvent) => {
      let node = e.target as HTMLElement | null;
      while (node && node !== el && node.scrollWidth <= node.clientWidth) node = node.parentElement;
      x = node === el && e.touches.length === 1 ? e.touches[0].clientX : NaN;
      y = e.touches[0].clientY;
      dx = 0;
    };
    const move = (e: TouchEvent) => {
      const right = e.touches[0].clientX - x;
      dx = right > 2 * Math.abs(e.touches[0].clientY - y) ? right : 0;
      el.style.transition = 'none'; // follows the finger; the release glides back
      el.style.translate = dx ? `${Math.min(dx, 64)}px` : '';
    };
    const end = (e: TouchEvent) => {
      el.style.transition = '';
      el.style.translate = '';
      if (e.type === 'touchend' && dx >= 56) replyTo(body);
      dx = 0;
    };
    const on = { touchstart: start, touchmove: move, touchend: end, touchcancel: end };
    for (const [type, fn] of Object.entries(on)) el.addEventListener(type, fn as EventListener, { passive: true });
    return () => {
      for (const [type, fn] of Object.entries(on)) el.removeEventListener(type, fn as EventListener);
    };
  };

  // A bot has its own wake: it knows of a newer chat on another host.
  function wake() {
    if (!session.bot) return void resumeSession(session);
    void api('botWake', { params: { slug: session.bot } }).catch(toastError);
  }

  // Only Control types text (paste); a Prompts phone answers questions with the buttons.
  const canType = $derived(!app.me?.caller?.level || app.me.caller.level === 'control');
  let sending = $state(false);
  // The server holds a bot's background /compact back while its chat box is being typed in.
  let typedAt = 0;
  function ontyping() {
    if (!bot || asleep || Date.now() - typedAt < 30_000) return;
    typedAt = Date.now();
    void api('sessionTyping', { params: { id: session.id } }).catch(() => {});
  }
  let held = $state(false); // no Stop right after a send: the second tap of a double tap would hit it
  // A bot reads what you sent before its typing dots show. Only for what is sent from this open chat.
  let reading = $state(false);
  let readTimer: ReturnType<typeof setTimeout>;
  async function send(e: SubmitEvent) {
    e.preventDefault();
    const body = text.trim();
    if ((!body && !answered && (!shots.length || asking)) || sending || attaching) return;
    sending = true;
    const key = ++sent;
    const command = /^(\/[\w:-]+(\s|$)|!)/.test(body);
    // A command must stay the start of the prompt, and pictures alone carry no quote: they wait for the next message.
    const quoting = !command && (!!body || answered);
    const quote = quoting ? reply : '';
    const quotes = quoting ? $state.snapshot(parked) : [];
    const prompt = quoting ? withQuotes([...quotes, { quote, text: body }]) : body;
    if (quoting) {
      reply = '';
      parked = [];
    }
    // A command (/compact, !ls) never comes back from the transcript as a message: no bubble for it.
    if (shots.length || !command) pending.push({ key, text: prompt, shots });
    const sentShots = shots;
    if (bot && !typing) {
      clearTimeout(readTimer);
      reading = true;
      readTimer = setTimeout(() => (reading = false), readingMs(prompt));
    }
    shots = [];
    text = '';
    stuck = true;
    void tick().then(toEnd);
    try {
      // Pasted (bracketed), so newlines stay in the message, and submitted by the server in one call.
      // Only pictures: they are in the prompt already, a space and Enter send them.
      // A bare Enter would confirm a dialog; the paste is what the server refuses while one is open.
      // A bot wakes into a new chat, and only its own route knows of a newer one on another host.
      if (asleep && session.bot) {
        waking = true;
        await api('botTell', { params: { slug: session.bot }, body: { message: prompt } });
      } else await api('sessionPaste', { params: { id: session.id }, body: { text: prompt || ' ', submit: true } });
    } catch (err) {
      pending = pending.filter((p) => p.key !== key);
      waking = false;
      reading = false;
      shots = [...sentShots, ...shots];
      reply ||= quote;
      parked = [...quotes, ...parked];
      store(REPLY, reply || null);
      store(PARKED, parked.length ? JSON.stringify(parked) : null);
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
  type Item = Exclude<ChatMessage, { role: 'tool' | 'reaction' }> | { id: string; role: 'tools'; calls: Tool[] };
  const items = $derived.by(() => {
    const out: Item[] = [];
    for (const m of messages) {
      const last = out.at(-1);
      if (m.role === 'reaction') continue;
      if (m.role !== 'tool') out.push(m);
      else if (!m.name)
        continue; // a result whose call is on an older page
      else if (last?.role === 'tools') last.calls.push(m);
      else out.push({ id: m.id, role: 'tools', calls: [m] });
    }
    return out;
  });
  // The reply as Claude writes it, until the transcript has it (its ids differ, so matched by text).
  const stream = $derived(bot ? app.streams[session.id] : undefined);
  // Without the reaction marker, also a half-written one.
  const live = $derived(
    takeReactions(stream?.text ?? '')
      .text.replace(/(^|\n)\[(react|reply) [^\n]*$/, '')
      .trim(),
  );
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

<svelte:document
  onvisibilitychange={onvisible}
  onclick={reselect}
  onpointerdown={(e) => {
    if (!(e.target as Element).closest?.('.picker, .react')) picking = undefined;
  }}
  onkeydown={(e) => e.key === 'Escape' && (picking = undefined)}
/>

<ImageViewer
  paths={viewer?.paths ?? null}
  index={viewer?.index ?? 0}
  src={viewer?.src ?? null}
  onstep={(i) => viewer && view(viewer.paths, i)}
  onclose={() => (viewer = null)}
/>

{#snippet thumbs(list: Shot[])}
  {#each list as s, i (i)}
    {#if s.url}<img src={s.url} alt={s.name} />{:else}<span class="file">{s.name}</span>{/if}
  {/each}
{/snippet}

{#snippet time(at: string)}
  <time datetime={at} title={when(at)}>{messageTime(at)}</time>
{/snippet}

<!-- The time sits on the far side of the buttons: left of them on yours, right of them on a reply. -->
{#snippet actions(id: string, body: string, own: boolean, at?: string)}
  {#if canType || at}
    <div class="acts">
      {#if at && own}{@render time(at)}{/if}
      {#if canType && bot && !asleep}
        <button type="button" class="react" aria-label="React" title="React" onclick={() => pick(id)}
          ><Icon name="smile" size="sm" /></button
        >
      {/if}
      {#if canType}
        <button type="button" class="reply" aria-label="Reply" title="Reply" onclick={() => replyTo(body)}
          ><Icon name="reply" size="sm" /></button
        >
      {/if}
      {#if at && !own}{@render time(at)}{/if}
    </div>
  {/if}
  {#if picking === id}
    <div
      class="picker"
      class:plain={!bot}
      role="group"
      aria-label={bot ? 'Pick a reaction' : 'Message'}
      {@attach beside}
      transition:scale={{ duration: motionMs(), start: 0.9 }}
    >
      <!-- With a finger there is no hover: the long press shows when it was said. -->
      {#if at}{@render time(at)}{/if}
      {#if bot && !asleep}
        {#each QUICK as emoji (emoji)}
          <button type="button" aria-pressed={reactions[id] === emoji} onclick={() => react(id, emoji, body, own)}
            >{emoji}</button
          >
        {/each}
        <input
          aria-label="Any emoji"
          placeholder="+"
          oninput={(e) => typedEmoji(e.currentTarget, id, body, own)}
          autocomplete="off"
        />
      {/if}
      <!-- A long press is taken for the picker: copying stays possible from here. -->
      <button
        type="button"
        aria-label="Copy message"
        title="Copy message"
        onclick={() => {
          picking = undefined;
          void navigator.clipboard.writeText(body).catch(toastError);
        }}><Icon name="copy" size="sm" /></button
      >
    </div>
  {/if}
  {@const theirs = botReactions.get(id)}
  {@const mine = bot ? reactions[id] : undefined}
  {#if theirs || mine}
    <div class="reactions" transition:scale={{ duration: motionMs(), start: 0.5 }}>
      {#if theirs}<span title="{bot?.name} reacted">{theirs}</span>{/if}
      {#if mine}
        <button
          type="button"
          aria-label="Remove your reaction {mine}"
          disabled={!canType}
          onclick={() => react(id, mine, body, own)}>{mine}</button
        >
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet face(working = false)}
  <BotAvatar {bot} look={working ? 'working' : ''} />
{/snippet}

<!-- Paste and drop attach files, anywhere in the chat. -->
<div
  class="chat"
  class:messenger={bot}
  style:--own={own}
  style:--own-fg={own && textOn(own)}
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
        {#if m.role === 'event'}
          <p class="event" class:failed={m.status === 'failed'} class:paged={paged.has(m.id)}>
            {#if m.status}<span class="how">{m.status}</span>{/if}
            {m.text}
          </p>
        {:else if m.role === 'user'}
          {@const body = unquoted(m.text)}
          {@const sender = m.from ? senderOf(m.from) : undefined}
          <!-- Another bot's avatar and name once per run of its messages. -->
          {@const before = items.slice(0, i).findLast((x) => x.role !== 'tools' && x.role !== 'event')}
          {@const next = !!m.from && !(before?.role === 'user' && before.from === m.from)}
          <div
            class={m.from ? 'row' : 'mine'}
            style:--sender={sender && (sender.color || (sender.avatar && tints.get(sender.avatar)))}
          >
            {#if next}
              <BotAvatar bot={sender} onload={tint} />
            {:else if m.from}
              <span class="gap"></span>
            {/if}
            <div
              class="user"
              class:pics={m.images}
              class:from={!!m.from}
              class:fresh={arrived.has(m.id)}
              class:paged={paged.has(m.id)}
              class:flash={flash === m.id}
              class:reacted={botReactions.has(m.id) || reactions[m.id]}
              data-id={m.id}
              {@attach swipe(body)}
              {@attach hold(m.id)}
            >
              {#if next}<span class="sender">{m.from}</span>{/if}
              {#if m.images}
                {@const paths = m.images}
                <div class="shots">
                  {#each paths as path, n (path)}
                    <button type="button" class="shot" onclick={() => view(paths, n)}>
                      <img {@attach picture(path)} alt="Your attachment" />
                    </button>
                  {/each}
                </div>
              {/if}
              {#each splitQuotes(m.text) as b, n (n)}
                {#if b.quote}
                  {@const quote = b.quote}
                  <button type="button" class="quote" class:whole={whole(quote)} onclick={() => jump(plain(quote), i)}
                    >{quote}</button
                  >
                {/if}
                <p>{m.images ? b.text.replace(/\[Image #\d+\]\s*/g, '') : b.text}</p>
              {/each}
              {@render actions(m.id, body, !m.from, m.at)}
            </div>
          </div>
        {:else if m.role === 'assistant' && bot}
          <!-- The avatar once per turn: at the first message after yours. -->
          {@const first =
            items.slice(0, i).findLast((x) => x.role !== 'tools' && x.role !== 'event')?.role !== 'assistant'}
          <!-- The bot's reply to a message: nothing when no loaded one has those words. -->
          {@const from = m.quote ? quotedFrom(plain(m.quote), i) : undefined}
          <!-- What the bot sent another one, tinted like that bot's own messages. -->
          {@const peer = m.to ? app.bots.find((b) => b.slug === m.to) : undefined}
          <div class="row" class:fresh={arrived.has(m.id)} class:paged={paged.has(m.id)}>
            {#if first}{@render face()}{:else}<span class="gap"></span>{/if}
            <div
              class="assistant"
              class:told={!!m.to}
              style:--sender={peer && (peer.color || (peer.avatar && tints.get(peer.avatar)))}
              class:flash={flash === m.id}
              class:reacted={reactions[m.id]}
              data-id={m.id}
              {@attach swipe(m.text)}
              {@attach hold(m.id)}
            >
              {#if m.to}
                <span class="sender">
                  {#if peer?.avatar}<img src={peer.avatar} alt="" onload={tint} />{/if}
                  to {peer?.name ?? m.to}
                </span>
              {/if}
              {#if from}
                {@const quote = quoteOf(bodyOf(from))}
                <button type="button" class="quote" onclick={() => jump(quote, i)}>{quote}</button>
              {/if}
              {#if typed.has(m.id)}
                <Typed md={m.text} from={typed.get(m.id)} onword={(n) => typed.set(m.id, n)} />
              {:else}
                <Preview md={m.text} bare />
              {/if}
              {@render actions(m.id, m.text, false, m.at)}
            </div>
          </div>
        {:else if m.role === 'assistant'}
          <div
            class="assistant"
            class:paged={paged.has(m.id)}
            class:flash={flash === m.id}
            data-id={m.id}
            {@attach swipe(m.text)}
            {@attach hold(m.id)}
          >
            <Preview md={m.text} bare />
            {@render actions(m.id, m.text, false, m.at)}
          </div>
        {:else}
          {@const bad = m.calls.filter((c) => c.status === 'error').length}
          {@const busy = m.calls.some((c) => c.status === 'running')}
          <details class="group" class:failed={bad > 0} class:paged={paged.has(m.id)}>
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
        {@const shown = p.shots.filter((s) => s.url)}
        <div class="user fresh" class:pics={shown.length}>
          {#if shown.length}
            <div class="shots">
              {#each shown as s, n (n)}<span class="shot"><img src={s.url} alt={s.name} /></span>{/each}
            </div>
          {/if}
          {@render thumbs(p.shots.filter((s) => !s.url))}
          {#each splitQuotes(p.text) as b, n (n)}
            {#if b.quote}<span class="quote" class:whole={whole(b.quote)}>{b.quote}</span>{/if}
            <p>{b.text}</p>
          {/each}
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
    <button type="button" class="latest" onclick={toEnd} transition:fade={{ duration: motionMs() }}
      ><Icon name="chevron-down" size="sm" /> {unseen ? `${unseen} new` : 'Latest'}</button
    >
  {/if}

  {#if asleep}
    <p class="asleep">
      {bot ? `${bot.name} is asleep.` : 'This session is paused.'}
      {canType ? 'A message wakes it.' : ''}
      <Button size="sm" variant="ghost" onclick={wake}>{bot ? `Wake ${bot.name}` : 'Resume'}</Button>
    </p>
  {/if}

  {@render children?.()}

  {#if canType}
    <form class="input" onsubmit={send}>
      <div class="composer">
        {#if shots.length}
          <!-- ponytail: no remove button, the path is already in Claude's prompt; hold uploads until send to get one. -->
          <div class="attached" aria-label="Attached" transition:slide={{ duration: motionMs() }}>
            {@render thumbs(shots)}
          </div>
        {/if}
        {#if parked.length}
          <div class="parked">
            {#each parked as b, i (b)}
              {#if b.quote}
                <div class="replying" role="group" aria-label="Quoted">
                  <span class="quote">{b.quote}</span>
                  <button type="button" class="composer-action" aria-label="Remove quote" onclick={() => unquote(i)}
                    ><Icon name="close" /></button
                  >
                </div>
              {/if}
              <textarea
                bind:value={b.text}
                rows="1"
                aria-label="Answer to quote {i + 1}"
                enterkeyhint="enter"
                {onkeydown}
                oninput={ontyping}></textarea>
            {/each}
          </div>
        {/if}
        {#if reply}
          <div class="replying" role="group" aria-label="Replying to" transition:slide={{ duration: motionMs() }}>
            <span class="quote">{reply}</span>
            <button type="button" class="composer-action" aria-label="Cancel reply" onclick={() => (reply = '')}
              ><Icon name="close" /></button
            >
          </div>
        {/if}
        <div class="composer-row">
          <button
            type="button"
            class="composer-action"
            aria-label="Attach a picture"
            disabled={!!attaching || asking || asleep}
            onclick={() => picker?.click()}><Icon name="paperclip" /></button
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
            bind:this={composer}
            bind:value={text}
            rows="1"
            placeholder="Message to {bot?.name.replace(/ \(.*\)$/, '') ?? 'Claude'}…"
            enterkeyhint="enter"
            {onkeydown}
            oninput={ontyping}></textarea>
          {#if session.status === 'working' && !text.trim() && !answered && !shots.length && !held && !sending}
            <button
              type="button"
              class="composer-action stop"
              aria-label="Stop Claude"
              onclick={() => {
                pending = []; // Stop hands a still queued message back to Claude's input: it was not sent
                void sendKeys(session.id, ['Escape']);
              }}><Icon name="stop" /></button
            >
          {:else}
            <button
              type="submit"
              class="composer-action round"
              aria-label="Send"
              disabled={sending || !!attaching || (!text.trim() && !answered && (!shots.length || asking))}
              ><Icon name="send" /></button
            >
          {/if}
        </div>
      </div>
    </form>
  {/if}
</div>

<style>
  .asleep {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    margin: 0;
    padding: var(--space-1) var(--space-2);
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .chat {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .list {
    /* Basis 0: what sits under the list takes the height it needs first. */
    flex: 1 1 0;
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
    gap: var(--space-4);
    padding: var(--space-3);
    color: var(--fg);
    overflow-wrap: anywhere;
  }

  /* Over the end of the list, taking no room of its own. */
  .latest {
    position: relative;
    align-self: center;
    flex: none;
    height: var(--size-touch);
    margin-block: calc(-1 * var(--size-touch) - var(--space-2)) var(--space-2);
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0 var(--space-3);
    border: 0;
    border-radius: var(--radius-xl);
    background: var(--primary);
    color: var(--primary-fg);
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

  /* A bubble with pictures has a set width and the pictures a set shape: nothing moves when they load. */
  .user.pics {
    width: min(20rem, 85%);
  }

  .shots {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-1);
    margin: calc(-1 * var(--space-1)) calc(-1 * var(--space-2)) 0;
  }

  .shot {
    width: 100%;
    aspect-ratio: 1;
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: var(--radius-md);
    background: color-mix(in srgb, currentcolor 10%, transparent);
    color: inherit;
  }

  /* One on its own takes the whole width. */
  .shot:last-child:nth-child(odd) {
    grid-column: 1 / -1;
    aspect-ratio: 4 / 3;
    max-height: 40dvh;
  }

  .shot img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .user,
  .assistant {
    position: relative;
    transition:
      margin-bottom var(--duration-base) var(--ease-standard),
      translate var(--duration-fast) var(--ease-standard);
  }

  /* Claude Code's own news: a quiet line between the messages, never a bubble. */
  .event {
    align-self: center;
    max-width: 100%;
    margin: 0;
    overflow-wrap: anywhere;
    text-align: center;
    color: var(--fg-2);
    font-size: var(--text-sm);
  }

  .event .how {
    margin-right: var(--space-1);
    font-weight: 600;
  }

  .event.failed {
    color: var(--danger);
  }

  .paged {
    animation: fade-in var(--duration-base) var(--ease-standard);
  }

  @keyframes fade-in {
    from {
      opacity: 0;
    }
  }

  .acts {
    position: absolute;
    top: 0;
    display: flex;
    align-items: flex-start;
    gap: var(--space-1);
    opacity: 0;
    pointer-events: none;
  }

  .acts time {
    position: sticky;
    top: var(--space-1);
    padding: var(--space-1) var(--space-1-5);
    border-radius: var(--radius-md);
    background: var(--panel);
    color: var(--fg-2);
    font-size: var(--text-sm);
    white-space: nowrap;
  }

  .acts button {
    position: sticky;
    top: var(--space-1);
    display: inline-flex;
    padding: var(--space-1-5);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-round);
    background: var(--raised);
    color: var(--fg-2);
    cursor: pointer;
  }

  /* With a finger it is the swipe and the long press; the buttons stay for keyboard and screen reader. */
  .acts:focus-within {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: hover) {
    /* Anywhere in the message's row, the empty space beside the bubble included. */
    :is(.mine, .row, .assistant):hover .acts {
      opacity: 1;
      pointer-events: auto;
    }
  }

  /* A long press is the menu, which copies the message; code stays selectable. */
  @media (hover: none) {
    .user,
    .assistant {
      user-select: none;
      -webkit-touch-callout: none;
    }

    .assistant :global(pre) {
      user-select: text;
      -webkit-touch-callout: default;
    }
  }

  /* Beside the bubble where there is room, else on its top right corner. A column beside a bubble runs its whole
     height: the pointer can leave the bubble anywhere towards the buttons without losing the hover, and they stay
     in view along a tall or scrolled-off message. */
  .user .acts {
    right: 100%;
    bottom: 0;
  }

  .assistant .acts {
    top: calc(-1 * var(--space-2));
    right: 0;
  }

  /* The open picker takes the buttons' place. */
  .messenger :is(.user, .assistant) .acts:has(~ .picker) {
    opacity: 0;
    pointer-events: none;
  }

  /* Placed by `beside`. */
  .picker {
    position: absolute;
    z-index: 2;
    display: grid;
    grid-template-columns: repeat(4, var(--size-touch));
    width: max-content;
    padding: var(--space-1);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-xl);
    background: var(--panel);
    color: var(--fg);
  }

  .picker :is(button, input) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--size-touch);
    height: var(--size-touch);
    padding: 0;
    border: 0;
    border-radius: var(--radius-round);
    background: none;
    color: inherit;
    font-size: var(--text-base);
    text-align: center;
    cursor: pointer;
  }

  .picker.plain {
    grid-template-columns: minmax(var(--size-touch), auto);
    justify-items: center;
  }

  .picker time {
    display: none;
    white-space: nowrap;
    grid-column: 1 / -1;
    text-align: center;
    color: var(--fg-2);
    font-size: var(--text-sm);
  }

  @media (hover: none) {
    .picker time {
      display: block;
    }
  }

  .picker button[aria-pressed='true'] {
    background: var(--raised);
  }

  /* On the lower edge of its bubble, like a messenger. */
  .reactions {
    position: absolute;
    bottom: calc(-1 * var(--space-3));
    left: var(--space-2);
    display: flex;
    gap: var(--space-1);
    padding: 0 var(--space-1-5);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-xl);
    background: var(--panel);
    color: var(--fg);
    font-size: var(--text-sm);
  }

  .reactions button {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    cursor: pointer;
  }

  .reacted {
    margin-bottom: var(--space-3);
  }

  .quote {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    padding: var(--space-1) var(--space-2);
    border: 0;
    border-left: var(--ring) solid currentcolor;
    border-radius: var(--radius-xs);
    background: color-mix(in srgb, currentcolor 10%, transparent);
    color: inherit;
    font: inherit;
    font-size: var(--text-sm);
    text-align: left;
  }

  button.quote {
    cursor: pointer;
  }

  .assistant > .quote {
    width: 100%;
    margin-bottom: var(--space-1-5);
  }

  .replying {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) 0 0 var(--space-2);
    color: var(--fg-2);
  }

  .replying .quote {
    flex: 1 1 auto;
    min-width: 0;
  }

  .quote.whole {
    display: block;
    white-space: pre-wrap;
  }

  /* Many quotes scroll here: the chat above keeps its room. */
  .parked {
    max-height: 30dvh;
    overflow-y: auto;
  }

  .parked textarea {
    width: 100%;
  }

  .flash {
    outline: var(--ring) solid var(--primary);
    outline-offset: var(--ring);
  }

  .attached {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-2) var(--space-1);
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
    gap: var(--space-3);
  }

  .messenger .user {
    background: var(--own, var(--primary));
    color: var(--own-fg, var(--primary-fg));
  }

  /* Your own message: a row as wide as the chat, so the pointer finds its buttons from the side too. */
  .mine {
    display: flex;
    justify-content: flex-end;
  }

  .mine .user {
    min-width: 0;
  }

  .sender {
    font-size: var(--text-sm);
    font-weight: 600;
  }

  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }

  /* Another bot's message: laid out like a reply, tinted in the sender's colour (none known: plain). */
  .list .row .user.from {
    align-self: flex-start;
    background: color-mix(in srgb, var(--sender, var(--raised)) 18%, var(--raised));
    color: inherit;
  }

  .list .row .assistant.told {
    background: color-mix(in srgb, var(--sender, var(--raised)) 18%, var(--raised));
  }

  .told .sender {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .told .sender img {
    width: 1.25em;
    height: 1.25em;
  }

  .gap {
    flex: none;
    width: var(--size-tile-lg);
  }

  .row :is(.assistant, .user.from) {
    --acts-room: 7rem;

    min-width: 0;
    max-width: 85%;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-xs) var(--radius-xl) var(--radius-xl) var(--radius-xl);
    background: var(--raised);
  }

  /* Nothing may reach past the right edge of the list, not even unseen buttons: it would scroll sideways. With a mouse
     the bubble leaves room for them (the time under the buttons); with a finger they sit on the bubble's corner. */
  @media (hover: none), (width <= 699px) {
    .row :is(.assistant, .user.from) .acts {
      inset: calc(-1 * var(--space-2)) 0 auto auto;
    }
  }

  @media (hover: hover) and (width > 699px) {
    .row :is(.assistant, .user.from) {
      max-width: min(85%, calc(100% - var(--size-tile-lg) - var(--space-2) - var(--acts-room)));
    }

    .row :is(.assistant, .user.from) .acts {
      inset: 0 auto 0 100%;
      flex-wrap: wrap;
      align-content: flex-start;
      width: var(--acts-room);
    }

    /* Two sticky lines would land on each other. */
    .row :is(.assistant, .user.from) .acts time {
      position: static;
    }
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
    padding: var(--space-2) var(--space-3) calc(var(--space-3) + env(safe-area-inset-bottom));
  }
</style>
