<script lang="ts">
  import { onMount } from 'svelte';
  import { storedJson, store } from '../../stored.ts';
  import { wsTarget } from '../../stores/api.ts';
  import IconButton from '../IconButton/IconButton.svelte';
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
  let ws: WebSocket | undefined;

  const send = (o: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
  const urlKey = $derived(`shub.chrome.${sessionId}`);

  /** "gitlab.com/x" -> https, "localhost:8000" -> http. */
  function normalize(text: string): string {
    const t = text.trim();
    if (/^https?:\/\//i.test(t)) return t;
    return (/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(t) ? 'http://' : 'https://') + t;
  }

  function go(e: SubmitEvent) {
    e.preventDefault();
    if (address.trim()) send({ t: 'nav', url: normalize(address) });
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
    const ctx = () => canvas?.getContext('2d');
    let restored = false;

    const connect = async () => {
      let target: Awaited<ReturnType<typeof wsTarget>>;
      try {
        target = await wsTarget(`/api/chrome?session=${encodeURIComponent(sessionId)}`);
      } catch {
        if (!closed) retry = setTimeout(connect, 2000);
        return;
      }
      if (closed) return;
      const sock = new WebSocket(target.url, target.protocols);
      ws = sock;
      sock.binaryType = 'blob';
      sock.onopen = () => {
        status = '';
        fit();
      };
      sock.onmessage = async (m) => {
        if (typeof m.data === 'string') {
          const msg = JSON.parse(m.data);
          if (msg.t === 'cursor' && canvas) canvas.style.cursor = msg.cursor;
          if (msg.t === 'copy') void navigator.clipboard?.writeText(msg.text).catch(() => {});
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
        const bmp = await createImageBitmap(m.data);
        if (canvas) {
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          ctx()?.drawImage(bmp, 0, 0);
        }
        bmp.close();
      };
      sock.onclose = () => {
        if (ws === sock) ws = undefined;
        if (closed) return;
        status = 'Chrome not reachable (desktop only). Retrying...';
        retry = setTimeout(connect, 2000);
      };
    };
    void connect();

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
      clearTimeout(retry);
      clearTimeout(timer);
      ro.disconnect();
      ws?.close();
    };
  });

  const mods = (e: MouseEvent | KeyboardEvent) =>
    (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  const BUTTONS = ['left', 'middle', 'right'] as const;
  const pos = (e: MouseEvent) => {
    const r = canvas!.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * canvas!.width) / r.width,
      y: ((e.clientY - r.top) * canvas!.height) / r.height,
    };
  };

  function mouse(e: MouseEvent, type: 'mousePressed' | 'mouseReleased' | 'mouseMoved') {
    if (type === 'mousePressed') canvas?.focus();
    send({
      t: 'mouse',
      type,
      ...pos(e),
      button: type === 'mouseMoved' && !e.buttons ? 'none' : (BUTTONS[e.button] ?? 'left'),
      buttons: e.buttons,
      clickCount: type === 'mouseMoved' ? 0 : e.detail || 1,
      modifiers: mods(e),
    });
  }

  function wheel(e: WheelEvent) {
    e.preventDefault();
    send({ t: 'mouse', type: 'mouseWheel', ...pos(e), deltaX: e.deltaX, deltaY: e.deltaY, modifiers: mods(e) });
  }

  function key(e: KeyboardEvent, type: 'keyDown' | 'keyUp') {
    // Alt combos are shub's own shortcuts.
    if (e.altKey) return;
    // A canvas is not editable, so Chrome fires no paste event on it: read our clipboard on the keystroke and insert it.
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') {
      e.preventDefault();
      e.stopPropagation();
      if (type === 'keyDown')
        void navigator.clipboard
          ?.readText()
          .then((text) => text && send({ t: 'text', text }))
          .catch(() => {});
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
      oncontextmenu={(e) => e.preventDefault()}
    ></canvas>
    {#if status}<p class="note">{status}</p>{/if}
  </div>
</section>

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

  .view {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
  }

  canvas {
    display: block;
    max-width: 100%;
    max-height: 100%;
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
