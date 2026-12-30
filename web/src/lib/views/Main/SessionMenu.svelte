<script lang="ts">
  // A session's right-click menu (sidebar row or tab), with its "Add link" and "Wait for…" dialogs.
  import type { ButtonDef, ProjectView, Session, SessionLink } from '../../../../../shared/api.ts';
  import Button from '../../components/Button/Button.svelte';
  import Dialog from '../../components/Dialog/Dialog.svelte';
  import Menu, { type MenuItem } from '../../components/Menu/Menu.svelte';
  import ConfirmDialog, { type Confirm } from './ConfirmDialog.svelte';
  import { canCompact, contextFill } from '../../status.ts';
  import { api } from '../../stores/api.ts';
  import { app, askFreshStart, compact, pinSession, resumeSession, unpinSession } from '../../stores/state.svelte.ts';
  import { toast, toastError } from '../../stores/toasts.svelte.ts';

  interface Props {
    menu: { session: Session; x: number; y: number } | null;
    /** The open project: its buttons show for its own sessions. */
    project: ProjectView | null;
    onrename: (s: Session) => void;
    onclose: (s: Session) => void;
    /** Toggles the tab in the split view; the menu item only shows for the open project's tabs. */
    onsplit?: (s: Session) => void;
    inSplit?: (s: Session) => boolean;
    onclaudehere: (s: Session) => void;
    onrunbutton: (b: ButtonDef) => void;
  }
  let { menu = $bindable(), project, onrename, onclose, onsplit, inSplit, onclaudehere, onrunbutton }: Props = $props();

  let confirm = $state<Confirm | null>(null);
  let linkDraft = $state<{ session: Session; label: string; url: string } | null>(null);
  const WAIT_ON_DONE =
    'A background check says the wait is over: {summary}. Verify that yourself first, then carry on.';
  let waitDraft = $state<{
    session: Session;
    reason: string;
    check: string;
    every: number;
    then: 'notify' | 'send';
    onDone: string;
  } | null>(null);

  function menuItems(s: Session): MenuItem[] {
    const fill = contextFill(s);
    const plugin = app.plugins.flatMap((p) =>
      p.enabled ? p.sessionMenuActions.map((a) => ({ id: `plugin:${p.name}:${a.id}`, label: a.label })) : [],
    );
    // Buttons start sessions in the open project, so a sidebar row of another project leaves them out.
    const buttons = (s.projectId === project?.id ? project.buttons : [])
      .filter((b) => b.confirm)
      .map((b, i) => ({
        id: `button:${b.id}`,
        label: `${b.label}${b.ask !== 'nothing' ? '…' : ''}`,
        separator: i === 0,
      }));
    // Groups, divided by separators: organise the row, steer the session, plugin actions, buttons, close.
    return [
      { id: 'rename', label: 'Rename' },
      ...(s.bot && s.status !== 'paused'
        ? [{ id: 'fresh', label: 'Fresh start', disabled: s.status === 'working' || !!s.pendingPermission }]
        : []),
      ...(onsplit && s.projectId === project?.id
        ? [{ id: 'split', label: inSplit?.(s) ? 'Remove from split view' : 'Split view' }]
        : []),
      { id: 'link', label: 'Add link…', hint: s.links[0]?.label },
      { id: 'copy-id', label: 'Copy session ID', hint: s.id.slice(0, 8) },
      ...(!s.projectId
        ? []
        : [s.position == null ? { id: 'pin', label: 'Pin to top' } : { id: 'unpin', label: 'Unpin' }]),
      ...(s.kind === 'shell'
        ? s.parentId
          ? []
          : [{ id: 'claude-here', label: 'Start Claude here', separator: true }]
        : [
            ...(s.waitingFor
              ? [{ id: 'ready', label: 'Stop waiting', description: s.waitingFor, separator: true }]
              : [
                  {
                    id: 'wait',
                    label: 'Wait for…',
                    description: 'Claude keeps running but stays out of your queue until it happened',
                    separator: true,
                  },
                ]),
            ...(s.waitCheck && s.status === 'waiting'
              ? [{ id: 'recheck', label: 'Check now', description: 'Runs the background check right away' }]
              : []),
          ]),
      ...(fill?.compact
        ? [
            {
              id: 'compact',
              label: 'Compact',
              hint: `${fill.pct} %`,
              disabled: !canCompact(s),
              description: canCompact(s) ? 'Shortens the conversation to free up context' : 'Once it is your turn',
            },
          ]
        : []),
      {
        id: 'pause',
        label: s.status === 'paused' ? 'Resume session' : 'Pause session',
        description:
          s.status === 'paused' ? 'Starts Claude again, conversation kept' : 'Stops Claude, the conversation is kept',
      },
      ...plugin.map((a, i) => ({ ...a, separator: i === 0 })),
      ...buttons,
      { id: 'close', label: 'Close session', separator: true, danger: true },
    ];
  }

  function onMenu(s: Session, id: string) {
    if (id === 'rename') onrename(s);
    else if (id === 'fresh') confirm = askFreshStart(s);
    else if (id === 'copy-id')
      void navigator.clipboard.writeText(s.id).then(() => toast('Session ID copied'), toastError);
    else if (id === 'split') onsplit?.(s);
    else if (id === 'link') linkDraft = { session: s, label: '', url: '' };
    else if (id === 'wait')
      waitDraft = { session: s, reason: '', check: '', every: 30, then: 'notify', onDone: WAIT_ON_DONE };
    else if (id === 'ready')
      void api('sessionUpdate', { params: { id: s.id }, body: { waitingFor: null } }).catch(toastError);
    else if (id === 'recheck')
      void api<Session>('sessionWaitCheck', { params: { id: s.id } })
        .then((r) => toast(r.waitCheck?.last ?? 'Wait is over'))
        .catch(toastError);
    else if (id === 'pause')
      void (s.status === 'paused' ? resumeSession(s) : api('sessionPause', { params: { id: s.id } }).catch(toastError));
    else if (id === 'close') onclose(s);
    else if (id === 'compact') compact(s);
    else if (id === 'claude-here') onclaudehere(s);
    else if (id === 'pin') pinSession(s);
    else if (id === 'unpin') unpinSession(s);
    else if (id.startsWith('button:')) {
      const b = project?.buttons.find((x) => x.id === id.slice(7));
      if (b) onrunbutton(b);
    } else if (id.startsWith('plugin:')) {
      const [, name, actionId] = id.split(':');
      void api('pluginAction', {
        params: { name, actionId },
        body: { sessionId: s.id, projectId: s.projectId ?? undefined },
      }).catch(toastError);
    }
  }

  function saveLink() {
    if (!linkDraft) return;
    const link: SessionLink = { source: 'user', label: linkDraft.label.trim(), url: linkDraft.url.trim() };
    void api('sessionLink', { params: { id: linkDraft.session.id }, body: link }).catch(toastError);
    linkDraft = null;
  }

  function saveWait() {
    if (!waitDraft) return;
    const { session, reason, check, every, then, onDone } = waitDraft;
    const body = {
      waitingFor: reason.trim(),
      waitCheck: check.trim() || undefined,
      waitEveryMinutes: every,
      waitOnDone: then === 'send' ? onDone.trim() || WAIT_ON_DONE : null,
    };
    void api('sessionUpdate', { params: { id: session.id }, body }).catch(toastError);
    waitDraft = null;
  }
</script>

{#if menu}
  {@const s = menu.session}
  <Menu
    label="Session menu"
    items={menuItems(s)}
    x={menu.x}
    y={menu.y}
    onselect={(id) => onMenu(s, id)}
    onclose={() => (menu = null)}
  />
{/if}

<ConfirmDialog bind:confirm />

<Dialog open={!!linkDraft} title="Add link" onclose={() => (linkDraft = null)}>
  {#if linkDraft}
    <form
      id="link-form"
      class="form"
      onsubmit={(e) => {
        e.preventDefault();
        saveLink();
      }}
    >
      <label class="field"><span>Label</span><input bind:value={linkDraft.label} required /></label>
      <label class="field"><span>URL</span><input type="url" bind:value={linkDraft.url} required /></label>
    </form>
  {/if}
  {#snippet actions()}
    <Button variant="ghost" onclick={() => (linkDraft = null)}>Cancel</Button>
    <Button variant="primary" type="submit" form="link-form">Add</Button>
  {/snippet}
</Dialog>

<Dialog
  open={!!waitDraft}
  title="Wait for…"
  description="Parks the session as waiting, so it stops asking for your turn. A small Claude model (Haiku) checks in the background whether it happened."
  onclose={() => (waitDraft = null)}
>
  {#if waitDraft}
    <form
      id="wait-form"
      class="form"
      onsubmit={(e) => {
        e.preventDefault();
        saveWait();
      }}
    >
      <label class="field"
        ><span>Waiting for</span><input
          bind:value={waitDraft.reason}
          placeholder="The review on my pull request"
          required
        /></label
      >
      <label class="field"
        ><span>How should shub check it happened?</span><textarea
          bind:value={waitDraft.check}
          rows="3"
          placeholder="Look at the pull request on GitHub. Done once a reviewer has commented or approved it after today 11:00."
        ></textarea></label
      >
      <p class="wait-hint">
        Where to look, whose action, what counts as done. The check is read-only, runs right away and then at the
        interval. Empty = only park.
      </p>
      {#if waitDraft.check.trim()}
        <div class="wait-row">
          <label class="field"
            ><span>Check every</span><select bind:value={waitDraft.every}>
              {#each [15, 30, 60, 120] as m (m)}<option value={m}>{m < 60 ? `${m} minutes` : `${m / 60} h`}</option
                >{/each}
            </select></label
          >
          <label class="field"
            ><span>When it happened</span><select bind:value={waitDraft.then}>
              <option value="notify">Notify me</option>
              <option value="send">Send a prompt</option>
            </select></label
          >
        </div>
        {#if waitDraft.then === 'send'}
          <label class="field"><span>Prompt</span><textarea bind:value={waitDraft.onDone} rows="2"></textarea></label>
          <p class="wait-hint">
            Claude carries on by itself. <code>{'{summary}'}</code> = the checker's answer. It can be wrong: use this for
            clear yes/no waits.
          </p>
        {/if}
      {/if}
    </form>
  {/if}
  {#snippet actions()}
    <Button variant="ghost" onclick={() => (waitDraft = null)}>Cancel</Button>
    <Button variant="primary" type="submit" form="wait-form"
      >{waitDraft?.check.trim() ? 'Wait and check' : 'Wait'}</Button
    >
  {/snippet}
</Dialog>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--text-sm);
    color: var(--fg-2);
  }

  .field textarea {
    padding: var(--space-2) var(--space-2-5);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-md);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: var(--text-base);
    resize: vertical;
  }

  .wait-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
    gap: var(--space-3);
  }

  .wait-hint {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .field select,
  .field input {
    height: var(--size-control-md);
    padding: 0 var(--space-2-5);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-md);
    background: var(--bg);
    color: var(--fg);
    font-size: var(--text-base);
  }

  code {
    font-family: var(--font-mono);
    font-size: var(--text-md);
  }
</style>
