<script lang="ts">
  // A plugin's sidebar entry with `embed` and a loopback url, shown as a full tab through the preview proxy
  // (same iframe rules as BrowserPanel, but no address bar or tabs).
  import { onMount } from 'svelte';
  import EmptyState from '../components/EmptyState/EmptyState.svelte';
  import { parsePreviewTarget, previewOrigin } from '../preview.ts';
  import { api } from '../stores/api.ts';
  import { app } from '../stores/state.svelte.ts';

  let { plugin, entryId }: { plugin: string; entryId: string } = $props();

  let token = $state('');
  onMount(() => {
    api<{ token: string }>('previewToken').then(
      (r) => (token = r.token),
      () => {},
    );
  });

  const entry = $derived(
    app.plugins
      .find((p) => p.name === plugin)
      ?.sections.flatMap((s) => s.content?.entries ?? [])
      .find((e) => e.id === entryId),
  );
  const target = $derived(entry?.url ? parsePreviewTarget(entry.url) : null);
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
