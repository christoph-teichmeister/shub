<script lang="ts">
  import { onMount, untrack, type Component } from 'svelte';
  import BrowserPanel from './lib/components/BrowserPanel/BrowserPanel.svelte';
  import Button from './lib/components/Button/Button.svelte';
  import EmptyState from './lib/components/EmptyState/EmptyState.svelte';
  import Toast from './lib/components/Toast/Toast.svelte';
  import UpdateCurtain from './lib/components/UpdateCurtain/UpdateCurtain.svelte';
  import { api } from './lib/stores/api.ts';
  import { select } from './lib/stores/device.ts';
  import { checkAppUpdate } from './lib/stores/loader.ts';
  import { fleet, loadMachines } from './lib/stores/machines.svelte.ts';
  import { resyncPush } from './lib/stores/push.ts';
  import { viewed } from './lib/stores/viewing.svelte.ts';
  import { toast } from './lib/stores/toasts.svelte.ts';
  import { go, href, router } from './lib/stores/router.svelte.ts';
  import {
    app,
    connectEvents,
    loadAll,
    openBot,
    loadChildren,
    needsYouCount,
    reloadForUpdate,
    ui,
  } from './lib/stores/state.svelte.ts';
  import Login from './lib/views/Login.svelte';
  import Main from './lib/views/Main.svelte';
  import TakeOver from './lib/components/TakeOver/TakeOver.svelte';
  import BreakLock from './lib/views/BreakLock.svelte';
  import Overlays from './lib/views/Overlays.svelte';
  import Phone from './lib/views/Phone.svelte';

  const route = $derived(router.route);
  const signIn = $derived(route.name === 'pair' || route.name === 'login' || app.authRequired);
  const showGame = $derived(
    route.name === 'game' && !ui.phone && !signIn && !(app.ready && !app.unreachable && app.projects.length === 0),
  );
  // Once opened, the game stays mounted (hidden) for good: the iframe is never rebuilt, so it never resets.
  let gameOpened = $state(false);
  $effect(() => {
    if (showGame) gameOpened = true;
  });

  // The game and the overview need room: on a narrow window they fall back to the phone view, say why once per view
  // (not while the first-run or sign-in screens win over the fallback).
  const explained = new Set<string>();
  $effect(() => {
    if (
      ui.phone &&
      (route.name === 'game' || route.name === 'overview') &&
      !signIn &&
      app.ready &&
      app.projects.length > 0 &&
      !explained.has(route.name)
    ) {
      explained.add(route.name);
      untrack(() => toast(`The ${route.name} needs a wider window, so this is the phone view.`));
    }
  });

  onMount(() => {
    if (route.name === 'pair' || route.name === 'login') return;
    // A tapped notification: ?machine=<origin> (from another machine), ?session=<id> and ?bot=<slug>.
    const params = new URLSearchParams(location.search);
    const machine = params.get('machine');
    const session = params.get('session');
    const bot = params.get('bot');
    if (machine) select(machine);
    if (machine || session || bot) history.replaceState(null, '', location.pathname + location.hash);
    // The loader looks at every machine for a newer app; a new one reloads the page behind the update curtain.
    const checkApp = () =>
      checkAppUpdate(fleet.list.map((m) => m.origin)).then((r) => r.updated && r.version && reloadForUpdate(r.version));
    // The loader also announces an install it made on its own (another tab's check, a page navigation).
    const onLoader = (e: MessageEvent) => {
      if (e.data?.type === 'push-changed') void resyncPush().catch(() => {});
      if (e.data?.type === 'app-updated' && e.data.version) reloadForUpdate(e.data.version);
    };
    navigator.serviceWorker?.addEventListener('message', onLoader);
    // The push subscription is handed in again at start and, hourly at most, when the app comes back.
    let synced = 0;
    const syncPush = () => {
      if (document.hidden || Date.now() - synced < 60 * 60_000) return;
      synced = Date.now();
      void resyncPush().catch(() => (synced = 0));
    };
    document.addEventListener('visibilitychange', syncPush);
    void loadMachines().then(() => (syncPush(), checkApp()));
    const appTimer = setInterval(() => void checkApp(), 30 * 60_000);
    // Child worktrees: busy ends when a headless run goes quiet, merged needs a fetch now and then.
    // Skipped while the tab is hidden or no child exists; coming back to the tab ticks at once.
    let ticks = 0;
    const tickChildren = () => app.children.length && void loadChildren(++ticks % 20 === 0);
    const childTimer = setInterval(() => document.hidden || tickChildren(), 30_000);
    const onShown = () => document.hidden || tickChildren();
    document.addEventListener('visibilitychange', onShown);
    void loadAll().then(() => {
      const s = session ? app.sessions.find((x) => x.id === session) : undefined;
      if (s) go(...(s.projectId ? ['p', s.projectId, s.id] : ['g']));
      const found = app.bots.find((b) => b.slug === bot);
      if (found) go('bot', found.slug);
      // Arrived by switching machines with a bot open that this one lacks: the bot list instead.
      const open = router.route;
      // Asks again: app.bots is also empty when loading it failed, and that must not drop the open bot.
      if (history.state?.switched && open.name === 'bot')
        void api<{ slug: string }[]>('bots').then(
          (bots) =>
            router.route !== open || bots.some((b) => b.slug === open.slug) || location.replace(href('bots', 'list')),
          () => {},
        );
    });
    const stopEvents = connectEvents();
    // The desktop UI tells the server it is in use (window focused, input in the last 5 min): the phone gets no push then.
    let lastInput = Date.now();
    const onInput = () => (lastInput = Date.now());
    const events = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart', 'touchmove'] as const;
    for (const e of events) addEventListener(e, onInput, { passive: true });
    // The phone reports too (visible app, touched in the last 5 min), but only for the break lock: ?phone=1.
    const beat = () =>
      (ui.phone ? document.visibilityState === 'visible' : document.hasFocus()) &&
      Date.now() - lastInput < 5 * 60_000 &&
      void api('presence', ui.phone ? { query: { phone: '1' } } : undefined).catch(() => {});
    const beatTimer = setInterval(beat, 30_000);
    beat();
    // Which chats are on this screen: their replies push nowhere. A desktop counts only while it is in use.
    const tab = Math.random().toString(36).slice(2);
    let told = '';
    const look = () => {
      const here =
        document.visibilityState === 'visible' &&
        (ui.phone || (document.hasFocus() && Date.now() - lastInput < 5 * 60_000));
      const chats = here ? viewed.join(',') : '';
      if (chats || told) void api('pushViewing', { query: { tab, chats } }).catch(() => {});
      told = chats;
    };
    const lookEvents = ['visibilitychange', 'focus', 'blur'] as const;
    for (const e of lookEvents) addEventListener(e, look, { capture: e === 'visibilitychange' });
    const lookTimer = setInterval(look, 30_000);
    const stopLooking = $effect.root(() => {
      $effect(() => {
        void viewed.join(',');
        untrack(look);
      });
    });
    return () => (
      clearInterval(beatTimer),
      clearInterval(lookTimer),
      stopLooking(),
      lookEvents.forEach((e) => removeEventListener(e, look, { capture: e === 'visibilitychange' })),
      document.removeEventListener('visibilitychange', syncPush),
      events.forEach((e) => removeEventListener(e, onInput)),
      clearInterval(appTimer),
      clearInterval(childTimer),
      document.removeEventListener('visibilitychange', onShown),
      stopEvents(),
      navigator.serviceWorker?.removeEventListener('message', onLoader)
    );
  });

  $effect(() => {
    const n = needsYouCount();
    const base = route.name === 'overview' ? 'Overview – shub' : 'shub';
    document.title = n ? `(${n}) ${base}` : base;
  });
</script>

<!-- Views off the everyday path load on demand: own chunks, which the loader bundle carries offline too. -->
{#snippet lazy(view: Promise<{ default: Component<any> }>, props: Record<string, unknown> = {})}
  {#await view then { default: View }}<View {...props} />{:catch}
    <!-- A chunk that did not arrive (offline without the bundle, or gone after an update). -->
    <EmptyState title="This view did not load" body="Reload to try again.">
      <Button variant="primary" onclick={() => location.reload()}>Reload</Button>
    </EmptyState>
  {/await}
{/snippet}

{#snippet settings()}
  {#if route.name !== 'settings'}{:else if route.rest[0] === 'project' && route.rest[1]}
    {#key route.rest[1]}{@render lazy(import('./lib/views/ProjectSettings.svelte'), { id: route.rest[1] })}{/key}
  {:else if route.rest[0] === 'theme'}
    {#key route.rest[1]}{@render lazy(import('./lib/views/ThemeEditor.svelte'), { id: route.rest[1] ?? 'new' })}{/key}
  {:else if route.rest[0] === 'import'}
    {@render lazy(import('./lib/views/FirstRun.svelte'))}
  {:else}
    {@render lazy(import('./lib/views/AppSettings.svelte'))}
  {/if}
{/snippet}

{#snippet pluginPage()}
  {#if route.name === 'plugin'}
    {#key route.plugin + route.entryId}{@render lazy(import('./lib/views/PluginPage.svelte'), {
        plugin: route.plugin,
        entryId: route.entryId,
      })}{/key}
  {/if}
{/snippet}

{#snippet botPage()}
  {#if route.name === 'bots'}
    {@render lazy(import('./lib/views/Bots.svelte'))}
  {:else if route.name === 'bot'}
    {#if route.profile}
      {#key route.slug}{@render lazy(import('./lib/views/BotProfile.svelte'), { slug: route.slug })}{/key}
    {:else}
      <!-- Stays for the next bot: a new page would be blank for a frame and lose its columns. -->
      {@render lazy(import('./lib/views/BotPage.svelte'), { slug: route.slug })}
    {/if}
  {/if}
{/snippet}

{#if import.meta.env.DEV && route.name === 'styleguide'}
  <!-- Dev only: the DEV constant lets the build drop the demo chunk. -->
  {@render lazy(import('./lib/views/Styleguide.svelte'))}
{:else if route.name === 'browser' && !signIn}
  <!-- Pop-out window of a session's preview: no sidebar. -->
  <div class="popout">
    {#key route.sessionId}<BrowserPanel sessionId={route.sessionId} popup />{/key}
  </div>
{:else if signIn}
  <Login pairCode={route.name === 'pair' ? route.code : undefined} />
{:else if route.name === 'settings' && (ui.phone || (app.ready && !app.unreachable && app.projects.length === 0))}
  {@render settings()}
{:else if route.name !== 'settings' && app.ready && !app.unreachable && app.projects.length === 0}
  {@render lazy(import('./lib/views/FirstRun.svelte'), { firstRun: true })}
{:else if showGame}
  <!-- The game itself is mounted below, outside this chain, so leaving the route does not rebuild it. -->
{:else if route.name === 'stats'}
  {@render lazy(import('./lib/views/Stats.svelte'))}
{:else if route.name === 'overview' && !ui.phone}
  {@render lazy(import('./lib/views/Overview/Overview.svelte'))}
{:else if ui.phone && (route.name === 'bot' || route.name === 'bots')}
  {@render botPage()}
{:else if ui.phone}
  <Phone />
{:else}
  <!-- One Main for both, so switching between settings and a project keeps the sidebar mounted. -->
  <Main
    children={route.name === 'settings'
      ? settings
      : route.name === 'plugin'
        ? pluginPage
        : route.name === 'bot' || route.name === 'bots'
          ? botPage
          : undefined}
  />
{/if}
{#if gameOpened}{#await import('./lib/views/Game.svelte') then { default: Game }}<Game active={showGame} />{/await}{/if}
{#if !signIn && route.name !== 'styleguide' && route.name !== 'browser'}<Overlays /><BreakLock /><TakeOver />{/if}
<Toast />
<UpdateCurtain version={app.reloadingTo} />

<style>
  .popout {
    display: flex;
    height: 100vh;
    background: var(--bg);
  }
</style>
