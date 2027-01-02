<p align="center"><img src="docs/banner.png" alt="shub_ — your session hub" width="720"></p>

# shub — your session hub

All your Claude Code sessions in one window, grouped by project. shub runs the real Claude Code CLI in tmux on your
machine and shows it in the browser: one sidebar row per session, a control center for its panes, a badge when a session needs you, the Docker services of the
session's worktree next to it, and a phone view to answer permission questions on the go.

> Status: early. Version scheme: CalVer `YYYY.M.MICRO`.

Website: <https://christoph-teichmeister.github.io/shub/>

<p align="center"><img src="docs/screenshots/desktop.png" alt="shub on the desktop: sessions grouped by project in the sidebar, Claude Code in the control center" width="900"></p>

<p align="center"><img src="docs/screenshots/phone.png" alt="shub on a phone: sessions sorted by who is waiting, a permission question with Yes and No" width="280"></p>

## Requirements

Linux or macOS on Apple silicon, Node 24+, tmux 3.3+, Claude Code, optionally Docker and Tailscale. Windows only inside
WSL2: install and run shub there.

## Quickstart (5 min)

1. Run `claude` once in a terminal and log in. shub starts the real Claude Code, so it must already work.
2. Install and set up: `npm i -g @christoph-teichmeister/shub && shub install --advanced` (there is no stable release
   yet: answer `beta` for the channel; the guided setup checks Node, tmux and Claude Code and says how to install what
   is missing).
3. Open <http://127.0.0.1:4780> (`shub open`) and paste the token from `shub token`.
4. Add a project: use the app's "Add a project" page (it has a folder picker) or `shub project add ~/code/my-repo`.
5. Press **New session** on a project. Claude starts in a terminal in the browser; the sidebar row shows when it needs you.

Something wrong? Run `shub doctor` and see [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Words you will see

- **Project**: a folder (usually a git repo) you work in. **Group**: a heading in the sidebar that holds projects.
- **Session**: one running Claude Code (or a plain terminal) in a project, kept alive in tmux.
- **Pane**: one terminal inside a session, its Claude or an extra Claude or shell. Panes sit in tabs or splits.
- **Control center**: the right side of the app, where the open session's panes live.
- **Button** (skill button): a one-click shortcut that runs a Claude skill in a new session. Tick skills in
  Project settings (the gear next to a project) > Buttons from skills.
- **Worktree**: a second checkout of the same repo on its own branch; the Worktrees button lists and opens them.
- **Waiting**: a session you parked until something outside happens (a build, a review).

All features: [docs/FEATURES.md](docs/FEATURES.md).

## Install

```sh
npm i -g @christoph-teichmeister/shub && shub install --advanced
```

There is no stable release yet: answer `beta` when asked for the channel.

The npm package is only the launcher (`shub`). In a terminal, `shub install` walks you through the setup: it checks
Node, tmux and Claude Code (and says how to install what is missing), downloads the latest signed release from GitHub,
runs it as a systemd user unit (Linux) or a launchd agent (macOS) at http://127.0.0.1:4780 and prints the access token
you log in with (`shub token` prints it again). Run again over an installed service, it keeps that service's port and
phone address. `shub install --advanced` also asks for the update channel, port and phone address. For scripts,
`shub install --yes [--channel beta]` only installs the release, and `shub service install` adds the service.
`shub doctor` says what is missing (help: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)). Versions live side by
side in `~/.local/share/shub/versions/` (`SHUB_HOME`). Settings > Updates checks as soon as a release is published (a
push via ntfy.sh) and every 6 hours, shows new versions with their notes and installs one when you click (or by itself
with "Install automatically"; "off" skips the check). `shub update` and `shub rollback` do the same in a terminal. If a
new version does not come up within 30 seconds, the launcher switches back. Sessions keep running in tmux through
updates. Every other command (`shub status`, `shub session start`, ...) goes to the installed version. Releases:
[docs/RELEASING.md](docs/RELEASING.md).

## Run from a git checkout

```sh
npm install
npm run build
npm start            # http://127.0.0.1:4780
```

Started like this, shub's updates are managed by git (Settings > Updates is read-only).

On first start shub creates an access token and prints the file it lives in. Open the URL, paste the token, done.
shub only ever listens on `127.0.0.1`. For your phone, Settings > Devices > Phone access walks you through it: it checks Tailscale, runs
`tailscale serve` for shub (tailnet only, never Funnel), stores the address as `publicUrl` in `local.json` and shows the
pairing QR code. `SHUB_PUBLIC_URL` still works and wins over `publicUrl`. A systemd user unit example is in [deploy/shub.service](deploy/shub.service).

## Bots

A bot looks after one project: a folder with its role and memory, and a disposable Claude session. The two buttons
under the logo switch between "Sessions" and "Bots". In the bot view the sidebar lists only the bots, with project,
status, unread messages and open decisions, and has "New bot", which writes the folder for you (the phone overview has
the same list behind "Bots"). One folder per bot, in `~/.config/shub/bots/` or the folder `botsDir` in `local.json` names:

```
<botsDir>/ada/
  bot.json   {"name": "Ada", "project": "<project id, name or folder name>", "avatar": "ada.svg"}
  bot.md     who the bot is and what it may do
  memory/    Markdown files the bot writes and reads
  desk.md    what the bot has for you: decisions, to-dos, drafts, topics (with journal/ and work/ beside it)
  checks/    scripts the heartbeat runs (optional)
```

`bot.md` and `memory/` are appended to the system prompt, with one chat style for every bot (short, casual, no report
formats) that overrides style rules from your own Claude setup. The bot writes its desk and memory without asking and cannot edit
`bot.json`, `bot.md` or its avatar; everything else
follows your permission mode. A bot's context takes care of itself: from 150k tokens on (70 % of a smaller window)
shub types `/compact` once the bot has been idle for two minutes. "Fresh start" (in the bot's menu, asks first) opens a new session at once; the old one writes `memory/handoff.md` out of sight, the new one gets it with
your next message, and the old one is closed. Without a handoff (interrupted, a permission question, five minutes) the
old chat is kept as a session of the project. Code work it hands to crew sessions.
When one of them needs you, you get that session's notification in the bot's name. It opens the bot's chat, where the
wait shows as a card: a permission dialog with its own choices (and the time left where Claude Code would decline it by
itself), a question with its options, handed-over commands, or else what the session last said with a reply field. The
bot never answers for you.
After a shub update or an edit of `bot.json` or `bot.md`, a running bot restarts on the same conversation once it is
idle, so it picks the change up by itself.

A bot's chat looks like a messenger: its avatar, messages flying in, typing dots while it works, and the reply
appearing while Claude writes it (Claude Code's `MessageDisplay` hook, so line by line, not token by token; older
Claude Code versions show each reply when it is complete).
Turns you do not see (messages and reports from its crews, harness notices) are internal: the bot is told to answer
them with nothing when there is no news (a lone ".", which shows nothing and notifies nobody), and otherwise with a
reply that stands on its own.

**One machine.** With `"host": "<hostname>"` in `bot.json` the bot's heartbeat, chat and jobs run only on the
machine of that name (what `hostname` prints there, the same rule as `host` in `jobs.json`). Every other machine that
has the folder shows "runs on <hostname>" and starts nothing; the desk stays readable. Without `host` every machine
runs the bot, as before. Update all machines first: an older shub ignores the setting.

**The bot page** has two columns, the chat and the desk; the header (picture and name) opens the bot's profile page. On
a phone or in a narrow window the chat stands alone and "Desk" opens on demand. The terminal button in the header
(Alt T) shows or hides a shell in the bot's folder inside the chat, as does "Open in terminal" on a command Claude hands
over; hiding it leaves it running, `exit` ends it. The bot's own terminal is not
there: in the sessions view a bot's session is listed in its project like any other, marked with the bot's avatar, with
terminal and tabs. "Open session" on the profile
page leads there. A bot that is asleep shows its last chat; sending a message (or the Wake button) wakes it, and the
bot list keeps the sleeping ones at its end, under "Asleep". It wakes into a new chat, however it was woken: it has its memory and desk, reads how the old chat ended
with your first message, and the sessions it started still report to it. The old conversation stays on disk.

A new bot starts with a pixel portrait picked by its id (32 cells: keep your own on that grid, or show it at any size if it is smooth art).
An SVG avatar may move: its own CSS animations run (switch them off under `prefers-reduced-motion`), and while the bot
works it can show that with an empty `<g id="working"/>` before the drawing and `#working:target ~ …` rules.
While it sleeps, shub draws one of three looks into the picture (closed eyes, rising z's; nodding off; nightcap), a
new pick each sleep; they use the classes `breathe`, `head` and `lids` on a 64x64 canvas.

**Desk.** The right column, rendered from `desk.md`: `## Für dich` (at most three
`- <question>? (<choice> / <choice>)` with a recommendation indented below, shown with buttons), `## In Arbeit`,
`## Vorbereitet`, with a `Stand:` line from under the title. "Crew" lists the sessions the bot started,
each a link to that session. A button types your answer into the bot's session, starting or
resuming it; a question also takes an answer in your own words. "Explain" on a card asks the bot in the chat to explain it in plain words; the card stays. The desk's Markdown is rendered as text and http(s)/mailto links, never as HTML.

**Profile.** Its own page: picture and name on a stage in the colour of the picture, then one tab each for the role,
the memory files, working hours, heartbeat checks with their last
output, and recent reports. All but the reports are edited in place, and save
themselves (check commands once you leave the field); a file the bot changed meanwhile is not overwritten unasked. A new name shows on the session after "Fresh start".

![A bot's chat: avatar, bubbles and typing dots](docs/screenshots/bot-chat-typing.png)

![A bot's heartbeat report above its chat](docs/screenshots/bots-heartbeat.png)

**Heartbeat.** A bot can watch things for you. Add check commands to its `bot.json`:

```json
"heartbeat": {
  "checks": [{ "name": "reviews", "command": "sh checks/reviews.sh" }],
  "wakesPerDay": 6
},
"hours": { "days": ["mon", "tue", "wed", "thu", "fri"], "from": "07:00", "to": "17:00" }
```

Every ten minutes shub runs each command in the bot folder (no tokens spent). A line it did not print the time before
is news; the first run is the baseline, a non-zero exit is a failed check. Print one stable line per item (an id and
its title, not "3 minutes ago"). Where a line also carries text that changes without being news, print
`<key><TAB><text>`: it is news only when the key is. Only on news does Claude run, unattended: it triages, keeps the bot's `desk.md`,
`journal/`, `work/` and `memory/` (it can write nothing else and run nothing; helpers likewise, see
[SECURITY.md](docs/SECURITY.md)) and reports above the bot's chat; you get a notification. `wakesPerDay` is optional
(default 6); once they are used up and news still waits, you hear that once.

The unattended run reads the project and the bot folder. `readFolders` in `bot.json` names more folders it may read,
never write (say a task board or project notes): `"readFolders": ["~/notes/tasks"]`. Each is absolute or starts with
`~/` and must be an existing folder below your home folder with no hidden or `secrets`/`credentials*` folder on the way,
links resolved; anything else is left out and logged.

Every bot, with checks or without, also gets one such run per working day while something stands on its desk, to
remove what is finished or outdated; it stays silent unless something needs you. It runs beside the chat and never
wakes it.

`hours` (default above, local time) are the bot's working hours. Outside them the checks still run but their news only
queues up: no run, no push. The first run of the next shift briefs you. Your own messages to the bot are always
answered.

## Configuration

Projects, groups, buttons, themes and settings live as versioned items in the group store (the `shub.db` file in
`~/.local/state/shub/`), no secrets. An existing `~/.config/shub/config.json` is imported once on first start and then
ignored. To share them between your machines, set a sync folder (Settings > Sync, or `syncFolder` in `local.json`) and
let Syncthing, Google Drive, Dropbox or similar sync that folder: shub writes one file per item and the transcripts of
your recent conversations there and reads what the other machines left, so no machine has to be on when another one
is. A machine that is shut down hands its open sessions over, and another machine resumes them on its own. A machine
that just disappears (suspend, crash, no power) cannot: each machine leaves a sign of life in the folder, and once one
is five minutes old the other machines list its open sessions with "Continue here". When it comes back it pauses its
copy, which then says where the conversation moved and offers to take it over again or to fork it. A bot keeps one chat
across your machines: the one with the newest message, which its page offers to take over. Without a folder
nothing is shared.

- Project paths under your home are stored as `~/...`. A project whose folder is missing on a machine shows dimmed
  there and is never removed.
- `~/.config/shub/local.json` (keep it out of your dotfiles) holds what stays on one machine; its keys win over the
  store. The update channel and the Settings > Sync switches always go there; put any other key there (e.g.
  `"defaultPermissionMode"`) to make it machine-only. If it cannot be read, shub keeps running on the last good config
  (a copy in `~/.local/state/shub/`, also used at startup), warns in the app and refuses changes until you fix it.
- `"sessionLimit": 2` in `local.json` caps how many crew sessions (started by another session) plus bot jobs run at
  once on that machine. A session's start over it is refused with a message, a job waits for a later plan. Your own
  starts and bot chats are never limited, nor is resuming or restoring a session. A crew session counts until it is
  closed or paused, also when it only waits. Without the key there is no limit.
- The systemd unit written by `shub service install` is machine-specific (absolute paths); keep it out of your dotfiles.

Secrets and runtime state live in `~/.local/state/shub/`.

## Security

shub is a full shell in a browser tab. Read [docs/SECURITY.md](docs/SECURITY.md) before exposing it to your phone. In
short: loopback only, Tailscale for remote access, a login on every request, and a permission model for Claude
sessions that use the `shub` command. Those rules only cover requests through shub; a session can still run commands
from its own shell, which only Claude Code's own permission prompts guard.

## Develop

```sh
npm run dev          # server with --watch
npm run web:dev      # Vite dev server, proxies /api to :4780
npm test             # node:test, including launcher/ and scripts/release/
npm run test:smoke   # Playwright
npm run screenshots  # redo docs/screenshots/*.png from demo data (after npm run build)
npm run release:dry-run   # pack, sign and install a release locally (after npm run build)
npm run typecheck && npm run lint
prek install --install-hooks   # pre-commit hooks (prek or pre-commit), tests on push
```

Architecture, the API contract and the style guide: [shared/api.ts](shared/api.ts), [docs/API.md](docs/API.md),
[docs/STYLEGUIDE.md](docs/STYLEGUIDE.md).

## License

MIT
