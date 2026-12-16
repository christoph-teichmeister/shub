<script lang="ts">
  // A plugin's sidebar entry with `embed` and a loopback url, shown as a full tab through the preview proxy
  // (same iframe rules as BrowserPanel, but no address bar or tabs).
  import EmptyState from '../components/EmptyState/EmptyState.svelte';
  import { parsePreviewTarget, previewOrigin } from '../preview.ts';
  import { api } from '../stores/api.ts';
  import { app } from '../stores/state.svelte.ts';

  let { plugin, entryId }: { plugin: string; entryId: string } = $props();

  let token = $state('');

  const entry = $derived(
    app.plugins
      .find((p) => p.name === plugin)
      ?.sections.flatMap((s) => s.content?.entries ?? [])
      .find((e) => e.id === entryId),
  );
  // A string, so a plugin pushing a section (which replaces app.plugins) does not rebuild the iframe.
  const url = $derived(entry?.url ?? '');
  const target = $derived(url ? parsePreviewTarget(url) : null);
  $effect(() => {
    token = '';
    if (!target) return;
    api<{ token: string }>('previewToken', { params: { port: String(target.port) } }).then(
      (r) => (token = r.token),
      () => {},
    );
  });
</script>

{#if !entry || !target}
  <EmptyState title="Page not available" body="The plugin is not running, or its page is not a localhost address." />
{:else if token}
  <iframe
    title={entry.title}
    src={previewOrigin(target.port, token) + target.path}
    allow="fullscreen"
    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
    referrerpolicy="no-referrer"
  ></iframe>
{/if}

<style>
  iframe {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
    background: var(--bg);
  }
</style>
