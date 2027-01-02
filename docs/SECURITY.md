# Security

shub controls Claude Code sessions, which can run shell commands as you. This page says what shub
protects against, the exact rules it enforces, and, just as important, what it does not protect against.

## Threat model

| Threat                                                                                                                       | Covered by                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Someone on your network or the internet reaching shub                                                                        | Loopback-only bind, Tailscale for the phone                                                                                            |
| A web page in your browser talking to shub (CSRF, DNS rebinding)                                                             | Host and Origin allow-lists                                                                                                            |
| A Claude session (e.g. reviewing someone else's code) being talked into starting more sessions, changing buttons or projects | Permission rules, approvals, activity log                                                                                              |
| A runaway session or plugin starting sessions in a loop                                                                      | Rate limit, "one level deep"                                                                                                           |
| A plugin doing more than you agreed to                                                                                       | Per-plugin token with only the rights you granted                                                                                      |
| Secrets showing up in the Docker panel                                                                                       | Env values with secret-looking keys and URL passwords are masked                                                                       |
| A tampered or fake update                                                                                                    | Signed `SHA256SUMS`, downloads only from the GitHub releases                                                                           |
| A lost phone, or code in the phone app that should not be there                                                              | Non-extractable device key in every browser, five-minute tokens, levels, approval on a trusted host or a Control phone, instant revoke |
| A paired shub host (a server) being taken over                                                                               | See [Remote work](#remote-work): own sessions only, known projects, permission mode, switch                                            |

Not covered: anything a process does with your Unix user's rights outside shub. See [Honest scope](#honest-scope).

## Network and authentication

- shub listens on `127.0.0.1` only. The phone reaches it through `tailscale serve`; never put shub on `0.0.0.0` or behind a public proxy.
- Every request needs the `Host` to be loopback on shub's port or the host of `SHUB_PUBLIC_URL`. A foreign `Origin` is refused.
- **Access token** in `<stateDir>/token` (mode 0600). The first browser on a host sends it once to join (see below); as a Bearer token it identifies the `cli` caller. There is no cookie login. Rotate it in Settings.
- **First browser on a host**: opened on `127.0.0.1`/`localhost`, a browser creates its key and sends the public half with the access token (`POST /api/auth/bootstrap`); the server accepts it only for a loopback Host and approves it at once, because reading the token file proves you are on the machine. This device has kind `desktop`. Browsers from before key sign-in (cookie, no key) are dropped on start and join this way once.
- **Pairing** (every later browser and every phone): single-use code (8 characters without look-alikes, about 40 bits), shown as QR and as text (or printed by `shub device pair`), valid five minutes; after 20 wrong codes from one caller (remote address plus Origin) that caller is locked until you make a new code, so a stranger or a web page cannot lock pairing for you. The device creates an ECDSA P-256 key pair in the browser whose private half cannot be read out (Web Crypto, non-extractable, kept in IndexedDB); shub stores only the public half. The device stays **pending** until you approve it on a trusted host (shub in the host's own browser, or `shub device approve`) or on a phone at level Control, which asks in a dialog that names the new device, its kind and the host that made the code. Once it holds a key, the app asks the browser for persistent storage (`navigator.storage.persist()`), which the browser may refuse. A browser loses its key when its site data is cleared or evicted: it signs in with its passkey (below), or pairs again and the dead entry is removed in Settings > Devices.
- **Passkey** (optional): a signed-in device can register a WebAuthn passkey for itself (after pairing, or in Settings > Devices); besides its token it must sign the challenge with its device key, so a copied token registers nothing (code running in the open app could; the device then shows "passkey" in Settings > Devices). It exists for one case: the browser lost its device key. "Sign in with passkey" on the sign-in screen then registers a fresh device key without a pairing code or approval: the passkey's device is added anew with the same name, kind and level, and the old row is revoked (a device id never changes its key). The server requires user verification (fingerprint, face or PIN) and checks type, challenge (single use, five minutes, bound to registering or signing in), origin, rpId, signature and counter; after 20 failed sign-ins from one remote address that address waits five minutes. Behind `tailscale serve` every peer shares one address, and the challenge route keeps at most 1000 open challenges, so a hostile tailnet peer can block passkey sign-in for a while (pairing is not affected). Passkeys work only at the machine's own address, the public URL or `localhost` (an IP address is no rpId), so each machine has its own; they are stored only there and never sync. A device has at most one, and a passkey belongs to exactly one device: removing or revoking the device (on any host) ends it, and "Remove passkey" ends it alone. A passkey your password manager syncs to another device of yours moves the entry there, which signs the previous one out. Sign-in at a host of the group replaces the device id everywhere, so a passkey registered on another host for the old id ends too: add it again there. `desktop` stays `desktop` only when used on loopback, else the new device is a `browser`. No attestation is asked for, and no library is used (`server/auth/passkey.ts`).
- **Sign-in**: the device signs a single-use challenge (valid one minute), bound to the host it signs in on (`shub-login:<hostId>:<nonce>`, the host tells its id with the nonce and the app pins it per machine, so a nonce relayed from another host is useless and a host accepts only that form), and gets a token valid five minutes, held only in the app's memory and renewed the same way. Requests send it as `Authorization: Bearer`, WebSockets as the subprotocol `bearer.<token>`. Nothing on the phone outlives five minutes if copied; the key itself cannot be copied, so code running in the app could only misuse it while the app is open.
- **One app, several machines**: a phone app installed from one machine can pair further machines. It then calls them cross-origin with that machine's token (never a cookie). Each machine answers CORS only for the app origins of **approved** devices (`devices.app_origin`, an http(s) origin; a pending device's origin is not trusted, so someone holding a pairing code cannot add an origin of their own); only the pairing redeem, the sign-in challenge and health accept any origin (the redeem needs the code, the challenge only answers pending/unknown or a nonce that is useless without the device's key). The app's pages allow `connect-src https:` for that reason.
- **Push to a phone app with several machines**: the app owns one VAPID key pair and hands both halves to each machine with its subscription. That private key only lets a machine send pushes to this one phone.
- **Client tokens**: every Claude session and every plugin process gets its own Bearer token (`SHUB_TOKEN`), revoked when it ends. The token decides the caller kind; only the hashes are stored.

- **Host-to-host link** (devices only): every host has its own ECDSA P-256 key (private half in `shub.db`, never synced) and is a host item of the device group together with its tailnet URL. A host signs in to another by signing a single-use challenge bound to the receiving host (`shub-login:<hostId>:<nonce>`, valid one minute; the dialer checks that the answering host is the id the group lists) and gets a token valid five minutes, held in memory; the other host checks the key against its own copy of the group, on sign-in and again on every call, so a revoked host is out at once. Only `device:` items cross this link; a signed-in host may push any device item, so one stolen host key can add or revoke devices: revoke it from another host at once. The sync routes need no login and answer only to such a token. The dialing host trusts the URL the group lists; it does not check the other end's identity, so keep it on the tailnet.
- **Sync folder** (everything else): settings, projects, themes, plugins, the session list and the transcripts of recent conversations are plain files in the folder named in `local.json` (`syncFolder`, or `SHUB_SYNC_FOLDER`); the transport (Syncthing, Google Drive, Dropbox, a NAS) is not shub's. Anyone who can write the folder can change those items, so give it the access of your own files; the conflict rule is the item's version vector, so an older file never wins and two changes while apart become a conflict you pick. Devices are never read from the folder (a `device:` file is ignored), so a leaked folder admits nobody. The folder holds transcripts, which hold everything Claude saw: do not put it where others read. Categories switched off in Settings > Sync are neither written nor read, and plugin `env` stays home unless switched on. A plugin item from the folder can never switch a plugin on or grant it rights here: it arrives off with no rights unless you already have that plugin (same `source`), and then it can only narrow your `enabled`/`grantedRights`; enabling and granting happen on each machine. Its `source` must be an https, ssh or `git@` URL, or the item is dropped. `hosts/<id>.json` holds each machine's last sign of life; a forged one can only hide or show the "Continue here" list, which starts nothing without the user's click. Transcripts are appended whole lines at a time; the file name is a UUID and the destination comes from the project id, so a file in the folder cannot name another path.

## Caller kinds

| Kind              | Who                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------ |
| `user`            | You in a browser or on a paired phone (signed-in device token, limited by its level) |
| `cli`             | The access token, i.e. you in a terminal running `shub`                              |
| `global-claude`   | The global Claude session                                                            |
| `session`         | A normal project session                                                             |
| `spawned-session` | A session started by another session                                                 |
| `plugin`          | A plugin process                                                                     |

## Bots

A bot's `bot.md` and `memory/` are part of its system prompt: whoever can write the bots folder (a synced folder, for
instance) steers the bot. Its session may read the bot folder and edit its desk (`desk.md`, `journal/`, `work/`) and `memory/` without asking; nothing else is
widened, and only the user wakes or replaces a bot, with one exception: `shub bot tell` from a bot's chat.

**Bot to bot.** The session token of a bot's chat (not of its jobs, its crew or any other session) may send `{text}`
to another bot, which wakes it. It opens nothing else (no desk answers, no pause, resume, retry or switching jobs), except reading
that bot's own job state (`GET …/jobs` without `dryRun`; its questions may quote strangers) and closing a question of
that bot's own runs (`do: 'answered'` with a reason, listed for you afterwards). Closing only removes the card: it
types, starts and approves nothing. shub writes
the label with the sender's name, breaks the sender's closing tags and drops control characters, so the receiver reads
it as a bot's message and not as yours or as an approval; it still is text a model wrote, possibly from what strangers
wrote. After 20 such messages with none from you in between, a chat takes no more.

**The profile page** edits the bot folder: only the user (never a session, plugin or bot), and a paired phone only at
Control, the level that may type into a terminal, because a saved check is a command shub runs. It writes `bot.json`,
`bot.md`, `memory/` and the avatar, refuses symlinks and paths outside the folder, and shows an uploaded SVG only as
an image, where its scripts do not run.

**The desk** shows `desk.md`, which may quote strangers: it is parsed into data and rendered as elements (no HTML,
only http(s) and mailto links). A decision button types the question and choice into the bot's session as your
message, so read the question before you click. "New bot" takes only a plain slug as the folder name.

**Heartbeat checks** (`heartbeat.checks` in `bot.json`) are shell commands shub runs every ten minutes as your user,
with no prompt: whoever can write `bot.json` or the scripts it names runs code on this machine. Keep the bots folder
as private as your shell profile. The bot's session is denied edits with Claude's
file tools to everything in its folder but those (a shell command you allow it can still write there), so keep
check scripts in the bot folder.

**Unattended runs.** The daily run that only tidies the desk is one too, under the same limits. What checks find (mails, tickets, comments) is untrusted text, so the run that reads it is
restricted by an allowlist, not by its prompt: `claude -p --restricted --tools Read,Grep,Glob,Edit,Write,Agent
--strict-mcp-config --setting-sources "" --permission-mode dontAsk`. It has no shell, no web, no MCP servers and none
of your allow rules, hooks or plugins. It reads the project, the bot folder and the folders `readFolders` in `bot.json`
names (absolute or `~/`; after resolving links an existing folder below the home folder, none hidden or called
`secrets`/`credentials*`; their `CLAUDE.md` is not loaded), and may write `desk.md` and `.md`
files in `journal/`, `work/` and `memory/` of its own bot folder, nothing else: the permission rules say so, and a
hook (`server/bots/guard-hook.ts`) checks every tool call again, those of its helpers (subagents) too. It refuses paths
with `..`, symlinks, hard links, dot files, `CLAUDE.md` and every other tool, and helpers in a worktree, in the cloud,
in the background or on another model. Never `bot.json`, `bot.md`, `jobs.json`, `jobs/` or `checks/`: those run commands or define the role.

What stays possible: injected text can end up in the desk, the report (shown as plain text, saved in
`<stateDir>/bot-reports/<slug>/`) and in `memory/`, which is part of the bot's system prompt. The bot's own session is
told these are notes, not instructions, but it runs under your normal permission mode: read what you approve there.
The push names the checks only, not what they found.
The run reads the whole project and the `readFolders` and writes into the bot folder, so injected text could have their
content copied there; reads of `.env*`, keys and credential files are denied, other secrets in the project are not. If the bots folder
is synced or versioned, that goes along.

**Jobs** (`jobs.json` in the bot folder) are unattended runs that may act, so they are **off** until you switch them on,
and only you can. `jobs.json` names a planner command, an optional gate command and the actions: prompt, model, budget,
allowed and denied tools, `before` / `after` commands. The planner reads text strangers wrote, so only listed actions
and values of a strict character set (no spaces) reach a prompt; anything else is dropped. A job is `claude -p` with
`--permission-mode default` and exactly the listed tools, **plus your own Claude Code allow rules and hooks**; on top,
whatever `jobs.json` says, it may not `sudo`, push `develop` or `main` (branches that only contain the word, like `maintenance/…`, are fine), force-push, call `shub`, or edit the bots folder
or shub's state with Claude's file tools. A job with `Bash` runs as your user: those rules stop mistakes, not an attack.
The bots folder may be synced between machines, the switch and what already ran are per machine: `"host"` in
`jobs.json` (the machine's hostname) makes the jobs run there only.
Switching on pins `jobs.json`, `jobs/` and `checks/`: after any change to them no job starts until you switch on again.
Jobs start in the bot's working hours only, at most three at once and one per thing; one that already runs finishes.

## Device levels

Every paired device has a level. One gate in the server (`server/auth/levels.ts`, table `ROUTE_LEVELS` in `shared/api.ts`) checks it for every route; WebSockets follow it too.

| Level   | May                                                                                                                                                                                                                                                                         |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| View    | read everything, get push                                                                                                                                                                                                                                                   |
| Prompts | View, plus decide approvals, answer permission questions (named keys such as Enter and Escape, single digits) and Claude's questions (options only, no own text) and run commands Claude handed over (Run chips: the phone sends the index of a stored command, never text) |
| Control | everything you can do in the browser, including typing in terminals and starting sessions                                                                                                                                                                                   |

- A new phone gets **Prompts** once approved, a browser **Control**. Terminals open read-only below Control: keystrokes are dropped, resizes still apply.
- A new device joins at **Prompts** (a browser from the pairing flow too). Approving it and changing any level work on a **trusted host** (the host's own browser, kind `desktop`, opened on `127.0.0.1`/`localhost`, or the `shub` CLI) or from a **phone at level Control**; a phone's approval must carry the dialog's confirmation. A paired browser never approves, a Prompts or View phone never raises anyone, and no device changes its own level. Removing (revoking) another device needs the same trusted host or Control phone; any device may remove itself. Sync conflicts on a device item (`device:*`) are settled only on a trusted host, never from a phone; a phone may settle the other conflicts. Listing and settling conflicts is for the user only, never a session, plugin or client token.
- **Revoke** works from any signed-in device, whatever its level.
- Removing a device, or changing its level, closes its open WebSockets at once; removing it also ends its token.
- Devices paired before this scheme (device cookie, no key) are dropped on start.

## Device group

Every device is also an item (`device:<id>`: public key, kind, level, state, the host that made its code) in the device group, the versioned store; the hosts keep the devices equal over the tailnet link. A host accepts a device if its key is in its copy. Device items come only from a trusted host, never from a file or the sync folder: a secret in synced files (config, a dotfiles repo, the sync folder) admits nobody, and the access token and `local.json` never sync.

- **Revoke is a tombstone.** Removing a device ends its tokens and open connections on this host at once and leaves a tombstone that syncs to every host; a host that was offline applies it when it reconnects. A revoke always wins: it is never a conflict, and a key is never brought back by an older copy of the item.
- **Installing and rolling back shub** (`POST /api/updates/install`, `/rollback`) run code, so they work only in the host's own browser (kind `desktop`, loopback, no proxy headers), like rotating the token. A phone at any level, a paired browser and the CLI get 403; a phone still sees the update status and can check. Neither the route nor the launcher installs a version older than the running one unless `shub update --to <v> --allow-downgrade` is typed in a terminal (an old release can reintroduce fixed bugs).
- **Joining two hosts** (`POST /api/group/join/offer` and `/join`): a browser from host A's app that pairs with host B is the courier. Once B's trusted host or Control phone approves it (the only consent; a pairing code alone leaves it pending and joins nothing), B marks that browser for one join, valid 30 minutes. The browser fetches each host's info (id, name, URL, public host key) with the offer route and hands it to the other with the join route: A needs a trusted host or Control phone as caller, B the approved browser. Each host adds the other as a host item, never replacing a key it already knows, and the normal host link (signed challenges, see above) merges the device items. Nothing is dropped: every device of either host stays in the merged group, so a browser or phone in the group is accepted by every host (it signs in with its own key on each; the device item carries the key and `applyGroup` runs after every merge) and **can open every host**. The machine chips list the hosts of the group (`GET /api/group/peers` from the host the app came from), and the app signs in on each with the key it already has, automatically, so a browser of the group is signed in on every group host without asking. "Remove" on a host chip only hides it in that browser (never a sign-out, which would revoke the device group-wide). A device keeps its key: a later item with another key for a known device id is refused and logged (a new key is a new device with its own approval), and a revoked device is never put back by a write or a merge. The group's host URLs are allowed to call each other cross-origin. **Risk:** a trusted device can pull a whole host into a group, and from then on every member sees all transcripts and any member can add or revoke devices. A host's key is taken from the courier, not checked at the other end (the same trust as the URL above), so a compromised approved browser could name a host of its own: approve only browsers you control and revoke a wrong host at once.
- **First browser**: a host has no device yet, so its first browser joins with the access token on loopback (see above); that is the only join without a code.

## Remote work

A shub host can let another one (say, an always-on server) start Claude sessions on it. The two are **not** in a device group: the caller gets no device, no sync and no access to any other route.

- **Pairing**: `shub remote code` or Settings > Devices on the machine makes a one-time code (about 40 bits, 5 minutes, one at a time). Only the CLI or shub in the machine's own browser on loopback makes it. The caller redeems it (`shub remote add <url> <code>`, https only outside loopback) with its host id and host public key; the machine stores both, locally, never synced, and sends a notification. Redeeming the code is the consent: there is no second approval.
- **Sign-in**: the caller signs a fresh challenge (its own prefix, bound to the machine's id) and gets a five-minute token, held in memory. Only `/api/remote/*` reads that token; `auth.resolve` does not know it, so every other route and WebSocket answers 401. The caller dials; the machine never connects back and holds no credential of the caller.
- **What it may do**: start a plain new Claude session in a project of this machine's config (no folder, button, resume, pane or shell; at most 5 open ones, and the machine's `sessionLimit`), list and read the sessions **it** started, answer their questions (picked options or a typed answer) and choices, answer a permission request with a single yes or a no (never "don't ask again" or "auto-accept"), and close them. Nothing is answered once Claude quit and its terminal is a shell, and a sleeping session is not woken.
- **No way around the prompts by text**: it cannot run a command a session handed over or send a message of its own into a session. Claude Code attaches every `@path` without asking, so the `@` of a prompt or typed answer is broken apart with a zero-width space, and a choice with `@`, one that reads as a command (`!`, `/`, `#`, `&`) or one that quits Claude is refused. The prompt is prefixed with the caller's name, so it is never taken for a command or for your own words.
- **Rights of those sessions**: like a crew session started by a session here. They may not start sessions (one level deep), and run in the `default` permission mode, unless **"Sessions may act without asking"** is on: then they run in `bypassPermissions`.
- **Who sends work there**: `--machine` on a start, under the same approval rules as a start on the caller. A **bot's crew goes to a paired machine by default** (`auto`) and then runs with that machine's permission mode and "Sessions may act without asking", which may allow more than the caller's; `--machine local` keeps it home.
- **The way back**: the caller asks the machine every 15 seconds about the sessions it started; nothing is pushed to it. What the machine answers is read field by field; its words are typed into a session on the caller only with `@` mentions broken and control characters removed, a crew's report marked as not from you.
- **Switch**: Settings > Devices "Take new work from paired hosts" (`acceptRemote` in local.json, on once paired). Off: nothing new starts; running sessions finish and can still be answered. **Remove** (or `shub remote revoke`) ends the caller's tokens at once; its sessions keep running.
- **Residual risk**: whoever controls the caller can start Claude on this machine with any task, and answer yes to its permission dialogs one at a time. In `default` mode your and the project's allow rules still apply without a prompt; in `bypassPermissions` that is running anything as you. What stands against it is the switch, removing the host, the permission mode and the activity log. Pair only a host you trust as much as this one.

## Rules

The rules live in `server/permissions/rules.ts` as one pure `decide()` function with tests next to it.
Every decision is `allow`, `ask` (an approval card on the desktop and a push on the phone; the action waits up to 30 minutes, then counts as rejected; a restart of shub rejects it too) or `deny`.

- **user** may do everything. Only `user` can decide approvals, not even `cli`: the token file is readable by any process of your user, a device key is not.
- **cli** is like the user, except that it cannot decide approvals, its `buttons.write` asks and its session starts count towards the rate limit.
- **global-claude** may write projects and start sessions. A start through a configured button with simple input is allowed; a free prompt (or a button with non-simple input) asks.
- **session** is read-only. Every write (session start, `projects.write`, `buttons.write`, a link on another session) asks; the one direct write is a link on its own tab (`shub session link`, e.g. its MR); the same rule covers its own crew panel list (`shub session todo`). It also closes sessions it started. Settings > "Sessions may act without asking" (`trustSessions`, local.json, off by default) turns these asks into allows; sessions started by a session then run in `bypassPermissions` (a button's own mode and `lockDefaultMode` still win); the rate limit, one level deep and everything for other callers stay.
- **spawned-session** may not write (deny), except a link on its own tab. Sessions are "one level deep": a session started by a session cannot start more.
- **plugin** gets only rights its manifest requested and you granted; anything else is denied. A session start with a free prompt asks (needs `sessions.start`); a button start with simple input is allowed with `sessions.start.button`. `buttons.write` asks even when granted.
- **buttons.write** from anyone but the user always asks (or is denied, see above). The approval shows a diff of the button prompts, because a button prompt later runs without a second look.
- **projects.delete** is user (and cli) only; everyone else is denied. Any session may close itself and the sessions it started; a **session** closing another one asks (an approval you click), everyone else is denied.
- **Start budget**: a session may ask to start up to 10 sessions (`shub session budget <n>`); no second request while one is pending or unused. Once you approve, its new sessions (no pane, resume, fork or takeover) in its own project go ahead for 8 hours without further clicks and outside the rate limit; a button with a prompt-skipping mode still asks. A restart of shub drops the grant.
- **Rate limit**: at most 5 automatically allowed session starts per rolling hour across all non-user callers. Beyond that, an `allow` becomes `ask` with the reason.
- **Prompt-skipping modes** (`auto`, `bypassPermissions`): a session only runs in one if its button sets it, or if you started it (or it is the global Claude) and Settings → "Permission mode for new sessions" picks one (or `inherit`, which passes no flag so your own Claude default applies). Sessions started by sessions or plugins get `default` unless their button says otherwise; `lockDefaultMode` always means `default`. A button that sets such a mode and is also `lockDefaultMode` is inconsistent and every start through it is denied. A request that names both a button and a prompt, or an unknown button, is denied too.

Every write through shub is written to the activity log (Settings > Activity) with who did it. Adding or editing a project can be undone there by you.

## Honest scope

These rules only cover requests that go **through shub**. A Claude session runs in a shell as your user. From there it can run `claude -p "..."`, `tmux new`, `tmux send-keys` into another session, read `<stateDir>/token` and call shub as `cli`, or simply edit files, without shub ever seeing a request. What stands in the way of that is Claude Code's own permission prompts, nothing else. The per-session settings deny Claude's Read tool on the token, the database and the VAPID key, and its Edit and Write tools on all of `<stateDir>`; that only stops Claude's own file tools, not a shell command such as `cat <stateDir>/token`.

The same goes for phones: a session that reads the token file can call `shub device approve` or raise a phone's level as `cli`. Approval on a trusted host or a Control phone stops a stranger with a pairing code, not a process already running as you.

So shub makes actions visible and stops mistakes; it is **not a wall** between sessions. In practice:

- Keep sessions that read untrusted input (reviews of other people's merge requests, unknown repositories, web content) out of prompt-skipping modes. Mark their buttons with `lockDefaultMode`.
- Read the full prompt on an approval card before you start it. shub cannot tell where a prompt came from.
- Install plugins only from code you have read. A plugin is fully trusted code: it runs as your user with the full environment and can read the 0600 token file in `<stateDir>` like any process of yours. The rights you grant limit only its `SHUB_TOKEN` calls to the shub API, not what the process does on the machine.

## Updates

The launcher installs only what the release key signed: each GitHub release carries `SHA256SUMS` and an ed25519
signature of it (`SHA256SUMS.sig`), and an archive is unpacked only if its SHA-256 is listed in a SUMS file with a valid
signature from a key in `launcher/release-keys.pem` (shipped with the launcher and inside every release). Downloads
come only from `https://github.com/christoph-teichmeister/shub/releases`. Installing, rolling back, switching the
channel and setting the mode (`auto` installs by itself) from the web app are for the machine's own desktop browser on
loopback only (not `cli`, not a phone): the token file is readable by every process of
your user, a device key is not. Key handling: [RELEASING.md](RELEASING.md).

### Phone apps and the web bundle

A phone app runs from the web bundle its loader (the service worker, which only ever comes from the machine the app
was installed from) keeps on the phone. It takes a newer bundle from any paired machine, but only if that machine's
release `SHA256SUMS` carries a valid signature from a key in the build's `release-keys.js` and lists the bundle
manifest, and every file matches its SHA-256 there. The install machine's own bundle is trusted as is (its dev builds
have no signature). A tampered machine can therefore at most keep the app on an older genuine version, not run code of
its own in it.

## Docker

The services panel talks to `/var/run/docker.sock`, which is root-equivalent. Reading containers, logs and inspect data needs the `read` right; start, stop and restart are user (and cli) only and are logged. Inspect masks values of keys containing PASSWORD, SECRET, TOKEN, KEY or CREDENTIAL and passwords inside URLs; logs are shown as they are, so secrets an app prints will be visible.

## Reporting

Found a hole? Open a private security advisory on the GitHub repository instead of a public issue.
