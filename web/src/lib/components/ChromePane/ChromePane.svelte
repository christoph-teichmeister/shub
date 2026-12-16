<script lang="ts">
  import { onMount } from 'svelte';
  import { addressUrl } from '../../address.ts';
  import { storedJson, store } from '../../stored.ts';
  import { wsTarget } from '../../stores/api.ts';
  import { onResume } from '../../stores/resume.ts';
  import { toast } from '../../stores/toasts.svelte.ts';
  import Button from '../Button/Button.svelte';
  import Dialog from '../Dialog/Dialog.svelte';
  import IconButton from '../IconButton/IconButton.svelte';
  import Menu, { type MenuItem } from '../Menu/Menu.svelte';
  import TextField from '../TextField/TextField.svelte';
  import Resizer, { savedSize } from '../Resizer/Resizer.svelte';

  let { sessionId, onhide }: { sessionId: string; onhide: () => void } = $props();

  type Tab = { id: string; title: string; url: string };
  let size = $state(savedSize('chrome', true));
  let tabs = $state<Tab[]>([]);
  let activeId = $state<string | null>(null);
  let address = $state('');
  let editing = false;
  let status = $state('Starting Chrome...');
  let canvas = $state<HTMLCanvasElement>();
  let box = $state<HTMLDivElement>();
  let addressInput = $state<HTMLInputElement>();
  let findInput = $state<HTMLInputElement>();
  let finding = $state(false);
  let query = $state('');
  let missed = $state(false);
  type Ctx = { x: number; y: number; href: string; src: string; text: string; editable: boolean };
  let menu = $state<Ctx | null>(null);
  let menuAt: { x: number; y: number } | null = null;
  // A page's alert/confirm/prompt/beforeunload blocks the page until answered here.
  // A page's <select> (headless Chrome draws no popup) as a menu at its bottom edge.
  let dropdown = $state<{
    x: number;
    y: number;
    options: { id: string; label: string; disabled: boolean; on: boolean }[];
  } | null>(null);
  let fileInput = $state<HTMLInputElement>();
  let chooseMany = $state(false);
  type Popup = { kind: string; message: string; value: string };
  let popup = $state<Popup | null>(null);
  let ws: WebSocket | undefined;

  const send = (o: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
  const urlKey = $derived(`shub.chrome.${sessionId}`);

  function go(e: SubmitEvent) {
    e.preventDefault();
    if (address.trim()) send({ t: 'nav', url: addressUrl(address) });
    editing = false;
    canvas?.focus();
  }

  $effect(() => {
    const tab = tabs.find((t) => t.id === activeId);
    if (tab && !editing) address = tab.url === 'about:blank' ? '' : tab.url;
    // Remember the last page per session; opening the pane there again goes back to it.
    if (tab && tab.url.startsWith('http')) store(urlKey, JSON.stringify({ url: tab.url }));
  });

  onMount(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    let gen = 0; // a resume while a connect is in flight must not leave two sockets
    let seq = 0; // frames are decoded async: a late older frame must not overwrite a newer one
    let drawn = 0;
    const ctx = () => canvas?.getContext('2d');
    let restored = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined; // armed by the first server ping (older servers send none)

    const connect = async () => {
      const mine = ++gen;
      let target: Awaited<ReturnType<typeof wsTarget>>;
      try {
        target = await wsTarget(`/api/chrome?session=${encodeURIComponent(sessionId)}`);
      } catch {
        if (!closed && mine === gen) {
          retry = setTimeout(connect, delay);
          delay = Math.min(delay * 2, 5000);
        }
        return;
      }
      if (closed || mine !== gen) return;
      const sock = new WebSocket(target.url, target.protocols);
      ws = sock;
      sock.binaryType = 'blob';
      sock.onopen = () => {
        status = '';
        delay = 1000;
        fit();
      };
      sock.onmessage = async (m) => {
        if (typeof m.data === 'string') {
          let msg;
          try {
            msg = JSON.parse(m.data);
          } catch {
            return;
          }
          if (msg.t === 'ping') {
            clearTimeout(watchdog);
            watchdog = setTimeout(() => sock.close(), 25_000); // silent socket = dead path, reconnect
            return;
          }
          if (msg.t === 'cursor' && canvas) canvas.style.cursor = msg.cursor;
          if (msg.t === 'copy') void navigator.clipboard?.writeText(msg.text).catch(() => {});
          if (msg.t === 'note') toast(msg.text, 'neutral', 2500);
          if (msg.t === 'found') missed = !msg.ok;
          if (msg.t === 'dialog') popup = { kind: msg.kind, message: msg.message, value: msg.value ?? '' };
          if (msg.t === 'dialog-closed') popup = null;
          if (msg.t === 'select' && canvas) {
            const r = canvas.getBoundingClientRect();
            dropdown = { x: r.left + msg.fx * r.width, y: r.top + msg.fy * r.height, options: msg.options };
          }
          if (msg.t === 'chooser') {
            chooseMany = msg.multiple;
            queueMicrotask(() => fileInput?.click());
          }
          if (msg.t === 'ctx' && menuAt) menu = { ...menuAt, ...msg };
          if (msg.t !== 'tabs') return;
          tabs = msg.tabs;
          activeId = msg.active;
          if (!restored && msg.tabs.length === 1 && msg.tabs[0].url === 'about:blank') {
            restored = true;
            const saved = storedJson(urlKey) as { url?: string } | null;
            if (saved?.url) send({ t: 'nav', url: saved.url });
          }
          return;
        }
        const n = ++seq;
        const bmp = await createImageBitmap(m.data).catch(() => null);
        if (!bmp) return;
        if (canvas && n > drawn) {
          drawn = n;
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          ctx()?.drawImage(bmp, 0, 0);
        }
        bmp.close();
      };
      sock.onclose = () => {
        clearTimeout(watchdog);
        if (ws === sock) ws = undefined;
        if (closed) return;
        status = 'Chrome not reachable (desktop only). Retrying...';
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 5000);
      };
    };
    void connect();
    // Back from sleep: a socket can look open and be dead, so reconnect now instead of waiting for the backoff.
    const off = onResume(() => {
      clearTimeout(retry);
      clearTimeout(watchdog);
      if (ws) ws.onclose = null;
      ws?.close();
      ws = undefined;
      delay = 1000;
      void connect();
    });

    let timer: ReturnType<typeof setTimeout>;
    const fit = () => {
      if (!box) return;
      const w = Math.floor(box.clientWidth);
      const h = Math.floor(box.clientHeight);
      if (w > 200 && h > 200) send({ t: 'size', w, h });
    };
    const ro = new ResizeObserver(() => (clearTimeout(timer), (timer = setTimeout(fit, 150))));
    if (box) ro.observe(box);

    return () => {
      closed = true;
      off();
      clearTimeout(retry);
      clearTimeout(timer);
      clearTimeout(watchdog);
      ro.disconnect();
      ws?.close();
    };
  });

  const mods = (e: MouseEvent | KeyboardEvent) =>
    (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  const BUTTONS = ['left', 'middle', 'right'] as const;
  const pos = (e: MouseEvent) => {
    const r = canvas!.getBoundingClientRect();
    // A share of the picture: the server knows the page's size (it changes with the zoom).
    return { fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height };
  };

  // Moves and wheel ticks fire faster than frames come back: keep the latest move and the summed wheel, send once per animation frame.
  let move: object | null = null;
  let wheelAcc: { fx: number; fy: number; deltaX: number; deltaY: number; modifiers: number } | null = null;
  let flushing = 0;
  function flush() {
    flushing = 0;
    if (move) send(move);
    if (wheelAcc) send({ t: 'mouse', type: 'mouseWheel', ...wheelAcc });
    move = wheelAcc = null;
  }
  const later = () => (flushing ||= requestAnimationFrame(flush));

  function mouse(e: MouseEvent, type: 'mousePressed' | 'mouseReleased' | 'mouseMoved') {
    const msg = {
      t: 'mouse',
      type,
      ...pos(e),
      button: type === 'mouseMoved' && !e.buttons ? 'none' : (BUTTONS[e.button] ?? 'left'),
      buttons: e.buttons,
      clickCount: type === 'mouseMoved' ? 0 : e.detail || 1,
      modifiers: mods(e),
    };
    if (type === 'mouseMoved') {
      move = msg;
      later();
      return;
    }
    flush(); // order: the pending move lands before the press or release
    canvas?.focus();
    send(msg);
  }

  function wheel(e: WheelEvent) {
    e.preventDefault();
    const acc = wheelAcc ?? { ...pos(e), deltaX: 0, deltaY: 0, modifiers: 0 };
    wheelAcc = { ...acc, ...pos(e), deltaX: acc.deltaX + e.deltaX, deltaY: acc.deltaY + e.deltaY, modifiers: mods(e) };
    later();
  }

  function focusAddress() {
    addressInput?.focus();
    addressInput?.select();
  }

  function openFind() {
    finding = true;
    queueMicrotask(() => (findInput?.focus(), findInput?.select()));
  }

  function find(back = false) {
    missed = false;
    send({ t: 'find', text: query, back });
  }

  function closeFind() {
    finding = false;
    missed = false;
    send({ t: 'find', text: '' });
    canvas?.focus();
  }

  function cycleTab(step: number) {
    const i = tabs.findIndex((t) => t.id === activeId);
    const next = tabs[(i + step + tabs.length) % tabs.length];
    if (next && next.id !== activeId) send({ t: 'select', id: next.id });
  }

  /** A canvas is not editable, so Chrome fires no paste event on it: read our clipboard on the keystroke. */
  async function pasteClipboard() {
    try {
      const files: { name: string; type: string; data: string }[] = [];
      let text = '';
      for (const item of (await navigator.clipboard.read?.()) ?? []) {
        const image = item.types.find((t) => t.startsWith('image/'));
        if (image)
          files.push(await encode(new File([await item.getType(image)], `image.${image.slice(6)}`, { type: image })));
        else if (item.types.includes('text/plain')) text ||= await (await item.getType('text/plain')).text();
      }
      if (files.length) send({ t: 'files', files });
      else if (text) send({ t: 'text', text });
    } catch {
      const text = await navigator.clipboard?.readText().catch(() => '');
      if (text) send({ t: 'text', text });
    }
  }

  async function encode(f: File) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { name: f.name, type: f.type, data: btoa(bin) };
  }

  const shortcuts: Record<string, () => void> = {
    KeyV: () => void pasteClipboard(),
    KeyF: openFind,
    KeyL: focusAddress,
    KeyT: () => (send({ t: 'new' }), queueMicrotask(focusAddress)),
    KeyW: () => activeId && send({ t: 'close', id: activeId }),
    KeyP: () => send({ t: 'print' }),
    Tab: () => cycleTab(1),
    'Tab+Shift': () => cycleTab(-1),
    PageDown: () => cycleTab(1),
    PageUp: () => cycleTab(-1),
    Equal: () => send({ t: 'zoom', dir: 'in' }),
    'Equal+Shift': () => send({ t: 'zoom', dir: 'in' }),
    NumpadAdd: () => send({ t: 'zoom', dir: 'in' }),
    Minus: () => send({ t: 'zoom', dir: 'out' }),
    NumpadSubtract: () => send({ t: 'zoom', dir: 'out' }),
    Digit0: () => send({ t: 'zoom', dir: 'reset' }),
    Numpad0: () => send({ t: 'zoom', dir: 'reset' }),
  };

  async function drop(e: DragEvent) {
    e.preventDefault();
    const list = [...(e.dataTransfer?.files ?? [])];
    if (!list.length) return;
    const files = await Promise.all(list.map(encode));
    send({ t: 'files', drop: true, ...pos(e), files });
  }

  function context(e: MouseEvent) {
    e.preventDefault();
    menuAt = { x: e.clientX, y: e.clientY };
    send({ t: 'ctx', ...pos(e) });
  }

  const menuItems = (m: Ctx): MenuItem[] => [
    ...(m.href
      ? [
          { id: 'link', label: 'Open link in new tab' },
          { id: 'copy-link', label: 'Copy link address' },
        ]
      : []),
    ...(m.src ? [{ id: 'image', label: 'Open image in new tab' }] : []),
    ...(m.text ? [{ id: 'copy', label: 'Copy', separator: !!(m.href || m.src) }] : []),
    ...(m.editable ? [{ id: 'paste', label: 'Paste', separator: !!(m.href || m.src) && !m.text }] : []),
    { id: 'back', label: 'Back', separator: true },
    { id: 'forward', label: 'Forward' },
    { id: 'reload', label: 'Reload' },
    { id: 'print', label: 'Print to PDF…', separator: true },
  ];

  function pick(id: string) {
    const m = menu;
    menu = null;
    if (!m) return;
    if (id === 'link') send({ t: 'new', url: m.href });
    else if (id === 'image') send({ t: 'new', url: m.src });
    else if (id === 'copy-link') void navigator.clipboard?.writeText(m.href).catch(() => {});
    else if (id === 'copy') void navigator.clipboard?.writeText(m.text).catch(() => {});
    else if (id === 'paste') void pasteClipboard();
    else if (id === 'print') send({ t: 'print' });
    else send({ t: 'history', dir: id });
    canvas?.focus();
  }

  function key(e: KeyboardEvent, type: 'keyDown' | 'keyUp') {
    // Alt combos are shub's own shortcuts.
    if (e.altKey) return;
    // Browser shortcuts. The browser keeps Ctrl+T, Ctrl+W and Ctrl+Tab for itself in a normal tab; they work in the installed app.
    const cmd = (e.ctrlKey || e.metaKey) && !e.altKey ? e.code : '';
    const shortcut = shortcuts[cmd + (e.shiftKey ? '+Shift' : '')];
    if (shortcut) {
      e.preventDefault();
      e.stopPropagation();
      if (type === 'keyDown') shortcut();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    // Ctrl/Cmd+R and F5 reload the page, like a real browser.
    if (((e.ctrlKey || e.metaKey) && e.code === 'KeyR') || e.code === 'F5') {
      if (type === 'keyDown') send({ t: 'history', dir: 'reload' });
      return;
    }
    // Headless Chrome has no clipboard: ask for the selection first (before a cut deletes it), the reply is written to ours.
    if (type === 'keyDown' && (e.ctrlKey || e.metaKey) && (e.code === 'KeyC' || e.code === 'KeyX')) send({ t: 'copy' });
    const text = e.key === 'Enter' ? '\r' : e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : undefined;
    send({
      t: 'key',
      type: type === 'keyDown' && !text ? 'rawKeyDown' : type,
      key: e.key,
      code: e.code,
      text: type === 'keyDown' ? text : undefined,
      vk: e.keyCode,
      modifiers: mods(e),
      selectAll: type === 'keyDown' && (e.ctrlKey || e.metaKey) && e.code === 'KeyA',
    });
  }

  async function chosen() {
    const list = [...(fileInput?.files ?? [])];
    if (fileInput) fileInput.value = '';
    if (list.length) send({ t: 'chosen', files: await Promise.all(list.map(encode)) });
  }

  function pickOption(id: string) {
    send({ t: 'pick', index: Number(id) });
    dropdown = null;
    canvas?.focus();
  }

  function answer(accept: boolean) {
    send({ t: 'dialog', accept, text: popup?.value });
    popup = null;
    canvas?.focus();
  }

  const title = (t: Tab) => t.title || t.url.replace(/^https?:\/\//, '') || 'New tab';
</script>

<section class="chrome" aria-label="Chrome" style:flex-basis={size ? `${size * 100}%` : undefined}>
  <Resizer bind:size key="chrome" ratio />
  <div class="bar">
    <IconButton
      label="Back"
      icon="chevron-left"
      size="xs"
      tone="muted"
      onclick={() => send({ t: 'history', dir: 'back' })}
    />
    <IconButton
      label="Forward"
      icon="chevron-right"
      size="xs"
      tone="muted"
      onclick={() => send({ t: 'history', dir: 'forward' })}
    />
    <IconButton
      label="Reload"
      icon="restart"
      size="xs"
      tone="muted"
      onclick={() => send({ t: 'history', dir: 'reload' })}
    />
    <form class="address" onsubmit={go}>
      <input
        aria-label="Address"
        placeholder="Search or enter a URL"
        spellcheck="false"
        bind:value={address}
        bind:this={addressInput}
        onfocus={() => (editing = true)}
        onblur={() => (editing = false)}
      />
    </form>
    <IconButton label="New tab" icon="plus" size="xs" tone="muted" onclick={() => send({ t: 'new' })} />
    <IconButton label="Hide Chrome (Alt E)" icon="close" size="xs" tone="muted" onclick={onhide} />
  </div>
  {#if tabs.length > 1}
    <div class="tabs" role="tablist">
      {#each tabs as t (t.id)}
        <span class="tab" class:on={t.id === activeId}>
          <button
            role="tab"
            aria-selected={t.id === activeId}
            title={t.url}
            onclick={() => send({ t: 'select', id: t.id })}>{title(t)}</button
          >
          <button class="x" aria-label="Close tab" onclick={() => send({ t: 'close', id: t.id })}>×</button>
        </span>
      {/each}
    </div>
  {/if}
  {#if finding}
    <div class="find" role="search">
      <input
        aria-label="Find in page"
        placeholder="Find in page"
        spellcheck="false"
        class:missed
        bind:value={query}
        bind:this={findInput}
        oninput={() => find()}
        onkeydown={(e) => {
          if (e.key === 'Escape') closeFind();
          else if (e.key === 'Enter') find(e.shiftKey);
        }}
      />
      <IconButton label="Previous match" icon="chevron-up" size="xs" tone="muted" onclick={() => find(true)} />
      <IconButton label="Next match" icon="chevron-down" size="xs" tone="muted" onclick={() => find()} />
      <IconButton label="Close find" icon="close" size="xs" tone="muted" onclick={closeFind} />
    </div>
  {/if}
  <div class="view" bind:this={box}>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <canvas
      bind:this={canvas}
      tabindex="0"
      aria-label="Chrome page"
      onmousedown={(e) => mouse(e, 'mousePressed')}
      onmouseup={(e) => mouse(e, 'mouseReleased')}
      onmousemove={(e) => mouse(e, 'mouseMoved')}
      onwheel={wheel}
      onkeydown={(e) => key(e, 'keyDown')}
      onkeyup={(e) => key(e, 'keyUp')}
      oncontextmenu={context}
      ondragover={(e) => e.preventDefault()}
      ondrop={drop}
    ></canvas>
    {#if status}<p class="note">{status}</p>{/if}
  </div>
</section>

{#if popup}
  <Dialog
    open
    title={popup.kind === 'beforeunload' ? 'Leave this page?' : 'Page says'}
    description={popup.message}
    onclose={() => answer(false)}
  >
    {#if popup.kind === 'prompt'}
      <TextField label="Answer" bind:value={popup.value} />
    {/if}
    {#snippet actions()}
      {#if popup?.kind !== 'alert'}<Button onclick={() => answer(false)}>Cancel</Button>{/if}
      <Button variant="primary" onclick={() => answer(true)}>OK</Button>
    {/snippet}
  </Dialog>
{/if}

<input
  class="files"
  type="file"
  multiple={chooseMany}
  bind:this={fileInput}
  onchange={chosen}
  tabindex="-1"
  aria-hidden="true"
/>

{#if dropdown}
  <Menu
    label="Options"
    items={dropdown.options.map((o) => ({ id: o.id, label: (o.on ? '\u2713 ' : '') + o.label, disabled: o.disabled }))}
    x={dropdown.x}
    y={dropdown.y}
    onselect={pickOption}
    onclose={() => (dropdown = null)}
  />
{/if}

{#if menu}
  <Menu label="Page menu" items={menuItems(menu)} x={menu.x} y={menu.y} onselect={pick} onclose={() => (menu = null)} />
{/if}

<style>
  .chrome {
    position: relative;
    flex: 0 0 min(50%, 800px);
    min-width: 320px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-left: var(--hairline) solid var(--line);
    background: var(--panel);
    font-size: var(--text-md);
  }

  .bar,
  .tabs {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2-5);
    border-bottom: var(--hairline) solid var(--line);
  }

  .address {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
  }

  input {
    flex: 1 1 auto;
    min-width: 0;
    height: var(--size-control-xs);
    padding: 0 var(--space-2);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
  }

  .tabs {
    overflow-x: auto;
  }

  .find {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2-5);
    border-bottom: var(--hairline) solid var(--line);
  }

  .find input.missed {
    border-color: var(--danger);
  }

  .tab {
    display: flex;
    align-items: center;
    max-width: 14rem;
    color: var(--muted);
    font-size: var(--text-xs);
    border-bottom: var(--ring) solid transparent;
  }

  .tab.on {
    color: var(--fg);
    border-bottom-color: var(--primary);
  }

  .tab button {
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: var(--space-1) var(--space-1-5, var(--space-1));
  }

  .files {
    display: none;
  }

  .view {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
  }

  canvas {
    display: block;

    /* The frame is the page at its CSS size: at zoom it is smaller or larger than the pane, so it always fills it. */
    width: 100%;
    height: 100%;
    outline: none;
    background: var(--bg);
  }

  .note {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 0;
    color: var(--muted);
  }
</style>
