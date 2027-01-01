<script lang="ts">
  // A bot's menu: right click in the chat list (sidebar, and the Bots page on the phone), "…" on its page.
  import type { Bot } from '../../../../shared/api.ts';
  import Menu, { type MenuItem } from '../components/Menu/Menu.svelte';
  import { api } from '../stores/api.ts';
  import { go } from '../stores/router.svelte.ts';
  import { app, askFreshStart, markUnread, openBot, openedChat } from '../stores/state.svelte.ts';
  import { toastError } from '../stores/toasts.svelte.ts';
  import ConfirmDialog, { type Confirm } from './Main/ConfirmDialog.svelte';

  interface Props {
    menu: { bot: Bot; x: number; y: number } | null;
  }
  let { menu = $bindable() }: Props = $props();
  let confirm = $state<Confirm | null>(null);

  // The list may have reloaded since the click.
  const bot = $derived(menu && (app.bots.find((b) => b.slug === menu!.bot.slug) ?? menu.bot));
  const session = $derived(
    app.sessions.filter((s) => s.bot === bot?.slug && !s.parentId && s.status !== 'exited').at(-1),
  );
  const awake = $derived(!!session && session.status !== 'paused');

  const items = $derived<MenuItem[]>(
    bot
      ? [
          bot.unread || bot.marked ? { id: 'read', label: 'Mark as read' } : { id: 'unread', label: 'Mark as unread' },
          awake
            ? { id: 'sleep', label: 'Put to sleep' }
            : {
                id: 'wake',
                label: 'Wake',
                disabled: !!bot.runsOn || !app.projects.some((p) => p.id === bot.projectId),
              },
          { id: 'profile', label: 'Open profile', separator: true },
          ...(awake && !bot.runsOn
            ? [
                {
                  id: 'fresh',
                  label: 'Fresh start',
                  separator: true,
                  disabled: session!.status === 'working' || !!session!.pendingPermission,
                },
              ]
            : []),
        ]
      : [],
  );

  function select(id: string) {
    if (!bot) return;
    if (id === 'wake') void openBot(bot);
    else if (id === 'sleep') void api('sessionPause', { params: { id: session!.id } }).catch(toastError);
    else if (id === 'fresh') confirm = askFreshStart(session!);
    else if (id === 'profile') go('bot', bot.slug, 'profile');
    else if (id === 'read') void openedChat(bot.slug, bot.unread, bot.marked);
    else if (id === 'unread') void markUnread(bot.slug);
  }
</script>

{#if menu && bot}
  <Menu label="{bot.name} menu" {items} x={menu.x} y={menu.y} onselect={select} onclose={() => (menu = null)} />
{/if}

<ConfirmDialog bind:confirm />
