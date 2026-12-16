<script lang="ts">
  import { onMount } from 'svelte';
  import type { ServiceContainer } from '../../../../../shared/api.ts';
  import { parsePreviewTarget, previewOrigin } from '../../preview.ts';
  import { storedJson, store } from '../../stored.ts';
  import { api } from '../../stores/api.ts';
  import { watchServices } from '../../stores/services.ts';
  import { tabKeys } from '../../tabKeys.ts';
  import Button from '../Button/Button.svelte';
  import IconButton from '../IconButton/IconButton.svelte';
  import TextField from '../TextField/TextField.svelte';

  let { sessionId, popup = false }: { sessionId: string; popup?: boolean } = $props();

  const SKIP = ['postgres', 'redis', 'rabbitmq', 'celery'];
  type Saved = { extra: number[]; paths: Record<number, string>; active: number | null };

  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const key = $derived(`shub.browser.${sessionId}`);
  const read = (): Saved => {
    const v = storedJson(`shub.browser.${sessionId}`) as Partial<Saved> | null;
    return { extra: v?.extra ?? [], paths: v?.paths ?? {}, active: v?.active ?? null };
  };
  let saved = $state<Saved>(read());
  let services = $state<ServiceContainer[]>([]);
  // Fetched once on mount; a shub restart mints a new one, so the panel needs a reload then.
  let tokens = $state<Record<number, string>>({}); // preview token per port
  let adding = $state(false);
  let addText = $state('');
  let addError = $state('');
  let popupWin = $state<Window | null>(null);
  let channel: BroadcastChannel | undefined;
  // Bumped per tab to reload its iframe.
  let reloads = $state<Record<number, number>>({});
  let draft = $state<Record<number, string>>({});

  $effect(() => watchServices(sessionId, (list) => (services = list)));

  const tabs = $derived.by(() => {
    const out: { port: number; label: string }[] = [];
    for (const c of services) {
      const port = c.ports[0]?.host;
      if (c.state === 'running' && !SKIP.includes(c.kind) && port && !out.some((t) => t.port === port))
        out.push({ port, label: `${c.name} :${port}` });
    }
    for (const port of saved.extra)
      if (!out.some((t) => t.port === port)) out.push({ port, label: `localhost :${port}` });
    return out;
  });
  const active = $derived(tabs.find((t) => t.port === saved.active)?.port ?? tabs[0]?.port ?? null);
  const pathOf = (port: number) => saved.paths[port] ?? '/';

  $effect(() => {
    for (const { port } of tabs)
      if (!(port in tokens)) {
        tokens[port] = '';
        api<{ token: string }>('previewToken', { params: { port: String(port) } }).then(
          (r) => (tokens[port] = r.token),
          () => {},
        );
      }
  });

  function commit(next: Saved) {
    saved = next;
    const json = JSON.stringify(next);
    store(key, json);
    channel?.postMessage(json);
  }

  onMount(() => {
    channel = new BroadcastChannel(`shub.browser.${sessionId}`);
    channel.onmessage = (e) => {
      try {
        saved = JSON.parse(e.data);
      } catch {
        // ignore
      }
    };
    // ponytail: polls window.closed (no close event across windows); fine for one popup.
    const timer = setInterval(() => popupWin?.closed && (popupWin = null), 1000);
    return () => (channel?.close(), clearInterval(timer));
  });

  function setPath(port: number, text: string) {
    commit({ ...saved, paths: { ...saved.paths, [port]: text.startsWith('/') ? text : '/' + text } });
    delete draft[port];
    reloads[port] = (reloads[port] ?? 0) + 1;
  }

  function add(e: SubmitEvent) {
    e.preventDefault();
    const t = parsePreviewTarget(addText);
    if (!t) {
      addError = 'Use localhost:<port>/path, port 1024-65535';
      return;
    }
    commit({
      extra: saved.extra.includes(t.port) ? saved.extra : [...saved.extra, t.port],
      paths: { ...saved.paths, [t.port]: t.path },
      active: t.port,
    });
    adding = false;
    addText = addError = '';
  }

  function popOut() {
    popupWin = window.open(
      `#/browser/${encodeURIComponent(sessionId)}`,
      `shub-browser-${sessionId}`,
      'popup,width=1200,height=800',
    );
  }
</script>

<div class="browser">
  {#if !local}
    <p class="note">Preview works only on the machine running shub.</p>
  {:else if !popup && popupWin}
    <div class="note">
      In separate window
      <Button size="sm" onclick={() => (popupWin?.close(), (popupWin = null))}>Bring back</Button>
    </div>
  {:else}
    <div class="bar">
      <div class="tabs" role="tablist" tabindex="-1" aria-label="Preview tabs" onkeydown={tabKeys}>
        {#each tabs as t (t.port)}
          <button
            type="button"
            role="tab"
            class="tab"
            aria-selected={t.port === active}
            tabindex={t.port === active ? 0 : -1}
            onclick={() => commit({ ...saved, active: t.port })}>{t.label}</button
          >
        {/each}
        <IconButton label="Open another URL" icon="plus" size="xs" tone="muted" onclick={() => (adding = !adding)} />
      </div>
      {#if active}
        <form class="path" onsubmit={(e) => (e.preventDefault(), setPath(active, draft[active] ?? pathOf(active)))}>
          <TextField
            label="Path"
            hideLabel
            mono
            value={draft[active] ?? pathOf(active)}
            oninput={(e) => (draft[active] = e.currentTarget.value)}
          />
        </form>
        <IconButton
          label="Reload"
          icon="restart"
          size="xs"
          tone="muted"
          onclick={() => (reloads[active] = (reloads[active] ?? 0) + 1)}
        />
        <IconButton
          label="Open in Chrome"
          icon="open"
          size="xs"
          tone="muted"
          href="http://localhost:{active}{pathOf(active)}"
          external
        />
      {/if}
      {#if !popup}<IconButton label="Pop out into a window" icon="split" size="xs" tone="muted" onclick={popOut} />{/if}
    </div>
    {#if adding}
      <form class="add" onsubmit={add}>
        <TextField label="URL" hideLabel mono placeholder="localhost:5173/path" bind:value={addText} error={addError} />
        <Button size="sm" type="submit">Add</Button>
      </form>
    {/if}
    <div class="frames">
      {#each tabs.filter((t) => tokens[t.port]) as t (t.port)}
        {#key reloads[t.port] ?? 0}
          <iframe
            class:off={t.port !== active}
            title={t.label}
            src={previewOrigin(t.port, tokens[t.port]!) + pathOf(t.port)}
            allow="fullscreen"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            referrerpolicy="no-referrer"
          ></iframe>
        {/key}
      {:else}
        <p class="note">
          {tabs.length === 0 ? 'No running container with a published port. Add a URL with +.' : 'Loading...'}
        </p>
      {/each}
    </div>
  {/if}
</div>

<style>
  .browser {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--panel);
    color: var(--fg);
  }

  .bar,
  .add {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2-5);
    border-bottom: var(--hairline) solid var(--line);
  }

  .tabs {
    display: flex;
    align-items: center;
    gap: var(--space-0-5);
  }

  .tab {
    height: var(--size-control-xs);
    padding: 0 var(--space-2-5);
    border: 0;
    border-bottom: var(--ring) solid transparent;
    background: transparent;
    color: var(--muted);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .tab[aria-selected='true'] {
    border-bottom-color: var(--primary);
    color: var(--fg);
  }

  .path {
    flex: 1 1 auto;
    min-width: 0;
  }

  .frames {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
  }

  iframe {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    background: var(--bg);
  }

  iframe.off {
    display: none;
  }

  .note {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    margin: 0;
    padding: var(--space-3) var(--space-4);
    color: var(--muted);
    font-size: var(--text-md);
  }
</style>
