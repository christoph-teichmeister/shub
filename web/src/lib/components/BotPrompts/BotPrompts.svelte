<script lang="ts">
  // What a bot and its crew wait on, shown in the bot's chat and answered from here.
  import { botAsking } from '../../bots.ts';
  import { app, sessionHref, startSession, ui } from '../../stores/state.svelte.ts';
  import CommandChip from '../CommandChip/CommandChip.svelte';
  import PermissionCard from '../PermissionCard/PermissionCard.svelte';
  import QuestionForm from '../QuestionForm/QuestionForm.svelte';

  let { slug, skip }: { slug: string; /** A session whose dialog is on screen already. */ skip?: string } = $props();

  const asking = $derived(
    botAsking(slug, app.bots.find((b) => b.slug === slug)?.sessionIds ?? [], app.sessions).filter((s) => s.id !== skip),
  );
</script>

{#if asking.length}
  <div class="prompts">
    {#each asking as s (s.id)}
      <PermissionCard session={s} href={sessionHref(s)}>
        {#if s.pendingPermission?.questions}
          <QuestionForm session={s} questions={s.pendingPermission.questions} quoted={s.bot === slug} />
        {:else if s.pendingCommands?.length}
          <CommandChip
            session={s}
            phone={ui.phone}
            onterminal={async (cwd) => {
              const parentId = s.parentId ?? s.id;
              const shell = await startSession({ projectId: s.projectId, kind: 'shell', parentId, cwd });
              if (shell) location.hash = sessionHref(shell);
              return shell?.id;
            }}
          />
        {/if}
      </PermissionCard>
    {/each}
  </div>
{/if}

<style>
  /* Takes the height it needs, the chat above gives way; scrolls only when the screen is too small. */
  .prompts {
    flex: 0 1 auto;
    min-height: 0;
    overflow-y: auto;
  }
</style>
