# ChatView

The phone's native view of a Claude session, instead of the live terminal: the tail of Claude's transcript (`GET /api/sessions/:id/messages`, parsed in `server/sessions/chat.ts`) as bubbles. No terminal is mounted, so this device opens no PTY and never resizes the shared tmux window.

- Your prompts as bubbles, Claude's replies as Markdown (`NotesPanel/Preview`, `lib/draft.ts` parser), tool calls as one-line cards (name, short summary, running / done / failed; tap to expand the result). Thinking, subagent lines and command wrappers are hidden.
- Fetches only the new lines (`?after=<byte offset>`, merged by id; a full load on the first call, `/clear` or a truncated file) when the server sends `session.messages` (after a prompt, a tool call or the end of a turn) and when `/clear` changes `claudeSessionId`. Follows the bottom (also when a picture loads late) until you scroll up; clicking the open chat again (sidebar row, pane link, tab) goes back to the end.
- Native multiline `textarea`; Send pastes the text (newlines stay) and presses Enter, through `sessionPaste` and `sessionKeys`. Needs Control; a Prompts phone sees no input. The message shows as a bubble and the input clears at once; the transcript's copy takes its place (matched by text), a failed send puts the text back. The unsent draft is kept per session in `localStorage` (`shub.chatDraft.<id>`).
- Pictures: the attach button, paste or drop into the chat go through the terminal's paste route (path typed into the prompt at once, thumbnail above the input until sent). Sent pictures show in the bubble, loaded through `GET /api/image` from the path in the transcript's `[Image: source: …]` line; they disappear with the paste file (pruned after 7 days). A picture sent while Claude works has no source line and reads `[Image #1]`.
- Reply: every message has a reply button on hover (keyboard focus too); a swipe to the right does it on a phone (a long press opens the message's menu). The composer shows the quote with a cancel button, kept with the draft. Replying again adds another quote: the one before moves up with its own answer field, and each can be removed (the answer stays). Each goes into the prompt as one line, `> quote`, a blank line, then its answer (`lib/reply.ts`), so Claude reads it and the bubble draws every `> ` line outside code fences, typed by hand too, back as a quote block. A bot reply with several `[reply to "…"]` lines shows each as a quote where it stands. A tap on a quote scrolls to the original and outlines it (not when it is older than the loaded messages). Commands (`/…`, `!…`) and picture-only sends go without it.
- Time: each message shows when it was said (date too when not today) beside the bubble on hover. On a phone a long press shows it in the message's menu with Copy message (code blocks stay selectable); a bot chat's menu has the reactions too.
- Never scrolls sideways: long words, code and table cells wrap; on a phone a table of four or more columns shows each row as a block.
- With `bot` (a bot's chat) it looks like a messenger: the bot's avatar beside its replies, bubbles on both sides, new messages fly in (not under `prefers-reduced-motion`), typing dots while it works (after you send, only once it has had time to read, 1 to 4 s), tool calls hidden (the server leaves them out, before the 80-message limit). The reply appears as Claude writes it (`session.stream` events, from the `MessageDisplay` hook: whole lines) and gives way to the transcript's message. Both type themselves in word by word (`Typed.svelte`, at most about 3 s, not under `prefers-reduced-motion`); history is shown at once.
- `children` is rendered between the messages and the input (Phone puts the command chips and the permission question there).

| Prop       | Type                | Default |
| ---------- | ------------------- | ------- |
| `session`  | `Session`           |         |
| `children` | `Snippet`           |         |
| `bot`      | `{ name, avatar? }` |         |

Limits: the last 80 messages only, no pictures or attachments, tool results are cut at 2000 characters, outside bot chats a reply appears when Claude's turn step ends.
