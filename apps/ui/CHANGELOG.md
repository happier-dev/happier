# Changelog

## Release 2027-01-01.1 - 2027-01-01

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Claude stays in Auto after you allow all edits, and its questions show their choices in the app again. Navigate opens at the newest turn, Go to project takes you from a session to its project, and messages with files have the right size. Sessions recover better when an account in a pool is full. Update the CLI on your computers for the changes to agents and accounts." }
}
-->

Claude keeps the permission mode you chose, more of its questions can be answered in the app, and sessions in account pools pick up their work again more reliably. Cursor can now work in the background, and finding your way through sessions and long transcripts is easier.

### Sessions and messages

- **Go to project:** a session's menu in the list can take you to its project heading, for example from a pinned session.
- **Navigate starts at the newest turn.** Choose **Load earlier turns** at the bottom of **All** to go further back. In the browser, new turns no longer move the one you are reading.
- **Send now (interrupt)** tells you when the message was already on its way to the agent, and offers to stop the agent. Before, it showed a general error.
- **Messages with files** no longer get a bubble that is far too tall and covers other messages.
- **Earlier messages on phones** load again when the visible part of a conversation is shorter than the screen.
- **Files without the background service:** uploads, downloads and previews also work in a running session when the background service on that computer is not running.
- **Links to files an agent made**, such as `sandbox:/mnt/data/report.pdf`, open in the app when the file is on the session's computer.
- **Working agents come first** in the list of a run with many agents.
- **Direct sessions:** the list no longer shows the same session twice, and you can load more after changing your search.

### Claude

- **Auto stays Auto** when you answer a request with "allow all edits". When you approve a plan, Claude uses the mode you chose there.
- **Questions from Claude Code 2.1.358** show their choices in the app again, also in Herdr terminals. When Claude needs you to decide something before it can go on, it is now told to use a question card.
- **Messages that wait too long:** if Claude has not confirmed a message after two minutes, the session tells you to check the terminal. A reply that only quotes one of Claude's dialogs no longer holds up your next message.
- **Opus 5.6** is in the model list, with its 1M context window and the right price. The context display uses what Claude itself reports.
- **Resumed conversations keep their name** when you start a new session from them, unless you choose another title.
- **Taking over a Claude session** works when its conversation is stored under a different folder than the one it started in.
- **Memory edits** no longer need your approval every time just because the session uses a connected account.
- **Subagents** no longer cause false "A transcript entry could not be saved" notices.

### Other agents

- **Cursor** can do reviews, plans and delegated work in the background. Turn on **Subagents** in **Settings → Features**.
- **Codex** keeps the thinking level from your Codex configuration unless you choose another one.
- **OpenCode** uses the model and thinking level you chose for background work. On Windows, its server now stops properly, so the model list is no longer lost.
- **Antigravity** installed with Homebrew is recognized, and its background work is more reliable. Read-only and planning work in the background needs Antigravity CLI 1.5.30 or newer.
- **Custom agents:** when you switch a running session to one, it now starts. Their questions appear as question cards, and images they send are saved and shown in the session.
- **Pi:** the output of a long command updates while it runs and stays visible afterwards.
- **Gemini** no longer leaves a first message waiting when you send it very early.
- **Faster start in the terminal:** agents such as Pi no longer wait for a background service that is not running.

### Connected accounts

- **Account pools:** an interrupted session stays ready to continue until its work really resumes. After it moves to another account, it no longer waits for the old account's reset.
- **Renewed sign-ins are kept** when the server does not answer at that moment. The background service saves them again, so you do not have to sign in again. They also reach your other sessions when a pool on the same computer is stuck.
- **Usage checks** wait before trying again when a provider keeps refusing them, instead of renewing the sign-in over and over.

### App and sharing

- **Linking a device:** the app now asks before it links a new device to your account.
- **People with Can edit** can answer an agent's questions in a shared session. Approving tools still needs separate permission. This needs the new app, CLI and server.
- **System Status** tells you whether a computer did not answer in time, is unavailable or sent something unreadable.
- **Missing icons** are back on AI profiles, GitHub accounts and the status of installed agents.

### Self-hosting

- **PostgreSQL:** message drafts are saved while other sessions of the same account are busy.
- **MySQL:** searching for people works.

### Updating and known problems

- **Versions:** app 0.2.32, CLI 0.2.30, Stack 0.2.31, server and server runner 0.2.31.
- **Update the app and the CLI:** the changes under Claude, Other agents and Connected accounts need the new CLI on each computer. Reload the web app or install the updated desktop build. Phones on the 0.2.29, 0.2.30 or 0.2.31 app receive this update over the air.
- **Self-hosted servers:** this update does not change the database.
- **Known problem:** a running Codex session can still stop for good when its sign-in fails or its account is full. Two causes in account pools are fixed in this release.
- **Claude profiles with their own address:** other cloud settings are switched off for these starts. A cloud setting that a future Claude version adds only in a settings file is not covered. This was not checked in the app's own screens or on Windows.

Thank you to [@4gt-104](https://github.com/4gt-104), [@diggerdu](https://github.com/diggerdu), [@wufei-png](https://github.com/wufei-png), [@Chrisa142857](https://github.com/Chrisa142857), [@danljungstrom](https://github.com/danljungstrom), [@daxliniere](https://github.com/daxliniere), [@NotAFlightRisk](https://github.com/NotAFlightRisk), [@nyorf](https://github.com/nyorf), [@fahadysf](https://github.com/fahadysf), [@art-e-fish](https://github.com/art-e-fish), [@clemenssautter-ai](https://github.com/clemenssautter-ai), [@hellosyed](https://github.com/hellosyed), [@Interfish](https://github.com/Interfish), [@AndresCanella](https://github.com/AndresCanella), [@socaseinpoint](https://github.com/socaseinpoint), [@karolzlot](https://github.com/karolzlot), [@viktorhorou](https://github.com/viktorhorou), [@saviour2048](https://github.com/saviour2048), [@ed1pl1](https://github.com/ed1pl1) and [@Brikas](https://github.com/Brikas) for the features and fixes they contributed to this release.

## Release 2026-12-28.1 - 2026-12-28

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Send one waiting message right away or steer the running turn without touching your other messages. Sessions recover better from usage limits and sign-in problems, reopened sessions answer again, and Mermaid diagrams open large with zoom. Update the CLI on your computers for the changes to agents, permissions and accounts." }
}
-->

Messages reach your agent when you want them to, answers survive a lost connection, and permission modes do what they say in more agents. Sessions also recover better from usage limits and sign-in problems.

### Sessions and messages

- **Send now and Steer now:** send one waiting message right away, or steer the turn that is running, without touching your other waiting messages. Interrupting is its own choice: **Send now (interrupt)**.
- **Steering in more agents:** you can now steer OpenCode 2 while it works. For a custom agent you can switch steering on in its settings. With Codex over ACP, a steered message arrives during the turn instead of after it.
- **No lost answers:** if a Codex session or a run ends while the server is unreachable, the text of its answer is kept and appears when the session is opened again.
- **Reopened sessions answer again:** a session whose process ended while its server was unreachable answers messages again after you reopen it.
- **Accented text:** messages with accents copied from some apps or Mac file names are now sent in Claude terminal sessions, and no longer hold up the messages behind them.
- **Models that are gone:** a session opens again when its provider no longer offers the chosen model, and tells you which model it uses now. This works for agents connected over ACP.
- **Clearer status:** a session that keeps working after a failed turn shows as working and still names the failure. A session whose process has crashed is noticed and started again.

### Permissions

- **Factory Droid:** Ask for approval, Plan and YOLO now apply. Default stays as it was: Droid works without asking. Droid's own autonomy setting is no longer offered separately.
- **OpenCode 2 over ACP:** your permission mode now applies. Read only and Plan no longer change files, and Default asks before edits, as in other OpenCode sessions.
- **First message in OpenCode:** it uses the permission mode you chose just before sending it.
- **Claude Code 2.1.353:** its permission questions show their choices in the app again.

### Connected accounts and usage limits

- **Sessions go on after a limit**, also when messages are waiting for background work to finish.
- **Pools are steadier:** one refused sign-in is renewed once and shared, a busy session no longer holds up the checks of other accounts, and a loop that could stop the background service is gone.
- **Account pools:** sessions continue as soon as another account in the pool has quota, and accounts no longer stay blocked after their quota is back.
- **Remove an account** also when it needs a new sign-in. In the CLI: `happier connect disconnect <target> --profile <id>`.
- **Usage resets** are applied through any of your online computers.
- **Claude profiles with their own address** now always use that profile's key, in the app, in the terminal, in runs and when you continue a session. A built-in provider profile without its key tells you which key is missing.

### Agents

- **Goose** is available as an experimental agent.
- **Gemini** keeps its conversation history and MCP sign-ins between sessions, and shows token counts.
- **Claude and Codex subagents** show the model they really use.
- **Claude transcripts** keep their order when the connection is slow.

### App and desktop

- **Voice can use the microphone** in the macOS and Windows desktop apps.
- **Diagrams:** open a Mermaid diagram large, with zoom and pan.
- **Browser notifications** arrive for hidden tabs and background sessions.
- **Linux desktop:** pasting an image works again.
- **The terminal stays open** when you move it to the sidebar.
- **Sharing** explains that people with edit access work through your agent, on your computer and with your access.

### Self-hosting

- **Google sign-in** can be renewed without signing in again.
- **People removed at your sign-in provider** stay signed out until the provider allows them again.
- **PostgreSQL:** simultaneous writes to a session wait for each other instead of failing.

### Updating and known problems

- **Versions:** app 0.2.31, CLI 0.2.29, Stack 0.2.30, server and server runner 0.2.30.
- **Update the app and the CLI:** the changes to agents, permissions and accounts need the new CLI on each computer. Reload the web app or install the updated desktop build. Phones on the 0.2.29 or 0.2.30 app receive this update over the air.
- **Self-hosted servers:** this update does not change the database.
- **Known problem:** a running Codex session can stop for good when its sign-in fails or its account is full.
- **Claude profiles:** other cloud settings are switched off for these starts. A cloud setting that a future Claude version adds only in a settings file is not covered. This was not checked in the app's own screens or on Windows.
- `hstack tui` now opens the running stack and leaves it running when you close it.

Thank you to [@Chrisa142857](https://github.com/Chrisa142857), [@Interfish](https://github.com/Interfish), [@danljungstrom](https://github.com/danljungstrom), [@agenturix](https://github.com/agenturix), [@sergedc](https://github.com/sergedc), [@AlseinX](https://github.com/AlseinX), [@TANGandXUE](https://github.com/TANGandXUE), [@windschi3f](https://github.com/windschi3f), [@tengchuen-creator](https://github.com/tengchuen-creator), [@clemenssautter-ai](https://github.com/clemenssautter-ai), [@hufaei](https://github.com/hufaei), [@4gt-104](https://github.com/4gt-104), [@daxliniere](https://github.com/daxliniere) and [@thenthenthen12](https://github.com/thenthenthen12) for the features and fixes they contributed to this release.

## Release 2026-12-23.1 - 2026-12-23

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Happier no longer signs you out when your server has a temporary problem or something in between gives a misleading answer. Your saved sign-in stays on the device unless the server itself says it is no longer valid." }
}
-->

Two fixes: the app keeps you signed in through a temporary server problem, and `hstack` starts its daemon with the right settings.

### Fixes

- **Your sign-in survives a temporary problem:** the app removed your saved sign-in, including its encryption key, whenever a request came back as unauthorized. A server can answer that way for a moment when something inside it fails, and so can a proxy in front of it. The app now keeps your sign-in in those cases. It still signs you out when the server itself says the sign-in is not valid or the account no longer exists.
- **`hstack` keeps server settings with the server:** the daemon was also started with settings meant only for the server. It now gets only the settings it uses.

### Updating and compatibility

- **Versions:** app 0.2.30 and Stack 0.2.29. The CLI stays at 0.2.28 and the server at 0.2.29.
- **Action needed with `hstack`:** after updating Stack, run `hstack daemon restart` once (`hstack stack daemon <name> restart` for a named stack). A daemon that is already running keeps its old settings until then.
- **App:** reload the web app or install the updated desktop build. Phones on the 0.2.29 build receive this update over the air.
- If the app already signed you out, sign in again as usual. This update cannot bring back a sign-in that was removed.

## Release 2026-12-16.1 - 2026-12-16

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Sign out other devices from Account settings on updated servers. Removing a known paired computer also ends its sign-in. Session search keeps focus, transcripts group adjacent thinking and show Claude file deliveries, and larger text works better. Update the CLI for more reliable Claude, Codex, OpenCode and Antigravity sessions and device-code sign-in. New mobile builds use runtime 0.2.16-native. Older builds cannot receive this update over the air." },
  "appStore": { "whatsNew": "On updated servers, choose Sign out everywhere in Account settings to sign out other devices while staying signed in on this one. Removing a computer also ends its known paired sign-ins. Keep your secret key somewhere safe before signing out your devices.\n\nSession search keeps focus while you type. Transcripts group adjacent thinking, show files sent by Claude and load earlier messages while an agent is offline. Larger text works better in Sessions and transcripts.\n\nUpdate the CLI on your computers for more reliable Claude, Codex and OpenCode sessions. In scripts, start the default agent with happier --prompt instead of a bare prompt. This update requires a new mobile build on runtime 0.2.16-native." },
  "playStore": { "whatsNew": "On updated servers, sign out other devices from Account settings or remove a computer to end its known paired sign-ins. Session search keeps focus. Transcripts group adjacent thinking, show Claude file deliveries and load older messages while the agent is offline. Larger text works better in Sessions and transcripts. This update requires a new mobile build on runtime 0.2.16-native." }
}
-->

Sign out lost devices from Account settings, sign in to Codex and Copilot on a remote computer with a device code, and keep long sessions, transcripts and connected accounts in sync. The updated CLI makes Claude, Codex, OpenCode and Antigravity sessions start, recover and hand off more reliably.

### Accounts and computers

- **Sign out everywhere:** on an updated server, Account settings can end all your other Happier sign-ins and keep this device signed in. If your account has a secret key, save it first, then sign in again on each device you want to keep.
- **Remove a lost computer:** removing a computer also ends the paired sign-ins the server can identify, including pairings made from that computer. The app tells you when it cannot identify the sign-in; use **Sign out everywhere** then, or for a computer you removed before the server was updated.
- **Raw logs only with your consent:** a CLI bug report includes raw logs only if you choose to add them. Proxy passwords stay out of agent diagnostics.

### Sessions and transcripts

- **Keep searching while you type:** session search no longer loses keyboard focus, and bulk actions keep your selection. Session titles you set are preserved, and a failed session shows as failed even when a queued message is blocked.
- **Read more of the transcript:** adjacent thinking messages open together, tool groups stay open across thinking rows, files sent by Claude appear in the transcript, and earlier messages can load while the agent is offline.
- **Long sessions keep syncing:** a very long turn with many approvals no longer stops later replies and turn updates from being saved.
- **Larger text works better** in Sessions and transcripts.
- **Work with Markdown:** whole inline-code links are clickable, and on web and desktop you can double-click inline code to copy it. Formatted text follows the transcript's selection setting.
- **Skip a confirmation when you mean it:** hold Ctrl (Cmd on macOS) while clicking to stop a session or remove a queued message. Deleting a session still asks.

### Agents

- **Sign in with a device code:** Codex and Copilot offer **Use device code**, so you can sign them in on a remote or headless computer from another device. Copilot sign-ins made through the GitHub CLI are recognized.
- **Claude:** the CLI keeps Claude's own options intact, waits for evidence that the first turn started, and tells you when it could not confirm delivery. Permission and question screens from Claude Code 2.1.339 are recognized, interrupting and sending keeps its order, and transcripts keep syncing after you switch to the terminal.
- **Codex:** a notice shows when Codex is reconnecting after a dropped stream, and attached sessions open without waiting. Large Codex downloads install correctly.
- **OpenCode:** a turn can finish after a provider error it recovered from, the model list waits for the workspace's own models, and resuming respects your choice about importing history.
- **Antigravity:** works with agy 1.5.25, including native fork and session lists for a folder. Usage is read through Antigravity's own command and applies only to the models it covers.
- **Devin:** account usage meters are available, and your GitHub CLI setup is kept.
- **Connected accounts stay usable:** standby accounts in a pool refresh expiring sign-ins earlier, exhausted sessions resume at the first reset that applies, and a manual usage refresh finishes with a clear result. Claude costs use the correct prices for newer models and cached prompts.
- **Continue with history** is offered when the original conversation is confirmed gone.

### CLI, desktop and web

- **Start an unattended session explicitly:** in scripts, cron jobs and CI, use `happier --prompt "<text>"`, name the agent, or use `happier session create --prompt`. An unknown first word there now stops with an "Unknown command" message instead of starting a session. Typing a prompt at the terminal still works.
- **Find machines and context:** `happier status` shows the active profile and home directory, `happier machine list --json` lists machines for scripts, and agents can look up machines and recent folders. `happier server add --yes` no longer asks questions, and session creation accepts a launch profile's display name.
- **Claude MCP servers** are detected from Claude's user and project configuration. Importing them into the right workspace needs both the app and the CLI updated.
- **Desktop window controls** stay available with the Windows title bar, with a retry when the window setting cannot be read.
- **In the browser:** history entries use the session name, and voice works with Chrome 160's audio changes.

### Updating and compatibility

- **Versions:** app 0.2.29, CLI and Stack 0.2.28, server and server runner 0.2.29.
- **New mobile build required:** install the new Android or iOS build to move from `0.2.15-native` to `0.2.16-native`. Older builds do not receive this release over the air. Store availability depends on review and processing.
- **Android downloads:** the Play build targets Arm devices; the direct-download APK targets 64-bit Arm.
- **Action needed for scripts:** if a script, cron job or CI step runs `happier "<prompt>"`, change it to `happier --prompt "<prompt>"` before updating its CLI.
- **Web, desktop and computers:** reload the web app or install the updated desktop build, and update the CLI on each computer.
- **Self-hosted servers:** upgrade with database migrations enabled; `20261214100000_add_account_sign_out` only adds to the database. Rely on sign-out only once every server instance is updated. If you roll back to the previous server image, keep the added tables, and note that the older server does not enforce the new sign-outs.

Thank you to [@daxliniere](https://github.com/daxliniere), [@Chrisa142857](https://github.com/Chrisa142857), [@HeyImBG](https://github.com/HeyImBG), [@wangdong233](https://github.com/wangdong233), [@ravensorb](https://github.com/ravensorb), [@pingshengyanyuren-a11y](https://github.com/pingshengyanyuren-a11y), [@xPeiPeix](https://github.com/xPeiPeix), [@elibosley](https://github.com/elibosley), [@f-liva](https://github.com/f-liva), [@ArthurPierce23](https://github.com/ArthurPierce23), [@ed1pl1](https://github.com/ed1pl1), [@anhnt256](https://github.com/anhnt256), [@tengchuen-creator](https://github.com/tengchuen-creator) and [@Battlelamb](https://github.com/Battlelamb) for the features and fixes they contributed to this release.

## Release 2026-12-06.1 - 2026-12-06

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Edit local voice dictation before sending, rename sessions from the header, and hide suggested replies after answering. Session lists, queued attachments, Markdown links and Android keyboard handling are improved. Update the CLI for Kimi planning, terminal hosts, Claude approvals and reliable turn completion. This release needs new mobile binaries on runtime 0.2.15-native; older runtimes do not receive this OTA. Preview is retired: switch to Stable or Dev." },
  "appStore": { "whatsNew": "Choose whether local voice transcripts are sent immediately or inserted into the composer for editing. Rename a session by tapping its header title, and automatically hide suggested replies after you answer; you can change this in Transcript settings.\n\nSession lists finish loading across pages and discard superseded refresh results. Queued messages keep their attachments visible, and durable transcript updates reconcile with streamed text. Markdown links handle emphasis, ports, parentheses and trailing punctuation more accurately. Android fixes address transcript jumps on first tap and composer positioning as the keyboard settles.\n\nWith an updated CLI, Kimi 2.9.0 or newer supports planning, review choices and structured questions, with native permission modes. New terminal host choices include agent-manager and Herdr Core on supported machines. Claude approvals use its native prompt, Codex history recovers dates across linked rollouts, and session send --wait follows the specific turn it started.\n\nWhere Plans and Supporter are enabled, Contributor passes have clearer perks, their own ring treatment and a Contributors link. Purchase controls link to privacy and purchase terms.\n\nNew mobile binaries use runtime 0.2.15-native. Older runtimes need the new app build and do not receive this release over the air. Preview no longer receives updates; switch to Stable or Dev." },
  "playStore": { "whatsNew": "Edit local voice dictation before sending, rename sessions from the header, and hide answered reply suggestions. Fixes session-list loading, queued attachments, Markdown links, Android first-tap jumps and keyboard positioning. Update CLI for Kimi planning, new terminal hosts, Claude approvals and turn completion. New native runtime 0.2.15-native requires the new app build. Preview is retired; switch to Stable or Dev." }
}
-->

Edit local voice dictation before sending, manage sessions from their headers, and keep transcripts and session lists in sync. The updated CLI adds terminal-host choices and Kimi planning, and fixes Claude approvals, turn completion and update handling.

### Voice and everyday controls

- **Review local dictation before sending:** in local voice's direct-session mode, choose whether the transcript is sent or inserted into the composer. Composer delivery preserves an existing draft and waits for that session's composer to return when needed. Immediate sending remains the default.
- **Hanging up stops local voice startup and pending input:** ending a call no longer allows a late recording completion or hands-free startup to continue the call. Buffered speech requests the next audio batch while the current batch plays and cancels unused requests on stop.
- **Rename from the session header:** tap or click the title to open the existing rename dialog.
- **Hide answered suggestions:** suggested reply buttons disappear after a later user text reply by default. Keep them visible through the new Transcript setting if you prefer.
- **Switch sessions while typing:** recent-session shortcuts work in the composer. On Windows and Linux, Alt+Up/Down also switches sessions while typing; macOS Option+arrow retains text navigation inside the composer.

### Session lists, transcripts and Markdown

- **Finish loading sessions across pages:** deferred session hydration continues when another page is loaded, while superseded reads cannot overwrite a newer refresh or advance its cursor. Cursor repair reconciles previously loaded sessions before checkpointing.
- **Queued attachments stay visible:** pending message rows display image and file metadata alongside the readable message instead of exposing the provider-facing attachment block.
- **Streamed text reconciles with saved transcript segments:** durable updates refresh the corresponding segment rather than leaving stale streamed content behind.
- **Markdown links preserve the surrounding text:** bare URLs work inside bold and italic text, in tables and with ports or balanced parentheses; trailing punctuation stays outside the link, and code spans remain literal.
- **Android touch and keyboard fixes:** taking touch focus in selectable Markdown no longer scrolls the transcript away from the tapped point; composer lift tracks the settled keyboard frame.
- **Read selected controls in dark mode:** selected and primary labels use the matching foreground colors.
- **Terminal availability explains the actual cause:** a terminal disabled locally or by the server is distinguished from unavailable feature information, instead of blaming daemon connectivity.

### Agents, approvals and terminal hosts

- **Kimi planning and questions:** Kimi Code 2.9.0 or newer can expose Plan mode, plan review choices and structured questions. Permissions map to Kimi's native manual, Ask When Needed and Never Ask modes. Plan work uses manual approval, including continuation in the same turn; the selected Build approval mode returns before the next prompt. Older Kimi versions use the modes they advertise.
- **Choose agent-manager as a terminal host:** use an account default or machine override on supported non-native-Windows machines. App-started sessions appear in agent-manager rows and use its private tmux server for control and attachment. The host must be installed and running.
- **Use Herdr Core for Claude unified terminals:** select the separate `hc` runtime on macOS or Linux, with terminal attachment and control through its running core. This is distinct from the existing Herdr terminal app; start or update the core when Happier reports it unavailable or unsupported.
- **Claude approvals follow the native prompt:** remote choices answer the active native permission screen. Workspace trust choices are offered only when the visible accept and reject entries can be identified; newer unwanted-prompt footers are recognized. External-import choices remain confirmable.
- **Claude interrupt and replay fixes:** interrupt-and-send uses the queued prompt's native control, and app-origin prompts are recognized during native transcript replay. Execution runs that launch background agents wait for their results and Claude's final answer; a detached shell alone does not hold the answer open.
- **Optional direct MCP delivery for Claude Code:** set `HAPPIER_CLAUDE_MCP_DIRECT_HTTP=1` on the CLI or daemon to deliver eligible HTTP/SSE MCP endpoints directly, including Happier's session-local tools server. This is off by default; endpoints that require the bridge continue using it. Organizations should review the scope of any loopback URL allowlist before enabling it.
- **Track the correct turn:** `session send --wait` uses the sent message's turn evidence, including native Pi and Codex paths, rather than treating an unrelated idle signal as completion. Authentication failures end the wait. An older runner may not confirm a prompt handed to a Pi terminal; update that runner for the improved evidence.
- **Recover first-input startup after reconnects:** the initial queued prompt follows the current session, retries transient admission failures and stops retrying on cancellation; startup can complete after the later admission succeeds.
- **Codex history keeps linked dates:** native history lookup follows the bounded inherited rollout prefix when restoring timestamps.
- **Accurate agent details:** OpenCode V2 usage recognizes the active model's identifier; ACP model changes appear in the transcript. Devin YOLO uses an advertised bypass or dangerous mode and reports when neither is available. Antigravity readiness accepts `agy.exe` on Windows. Automatic session naming ignores echoed Happier title instructions.

### Updates, passes and self-hosting

- **Know when an update needs a restart:** the CLI and app distinguish an installed managed CLI update from the version still running. Daemon restart checks compare the selected build, avoiding source-checkout restart loops and recognizing in-place built upgrades.
- **Keep payloads used by live processes:** managed CLI cleanup retains versions still used by a process or open file. If file-use observation is unavailable, it retains older payloads with a warning instead of deleting them.
- **Git diffs use a private index:** working-tree diff refreshes happen against a temporary copy, preserving the shared index and its content checks.
- **Contributor passes are clearer:** where the optional Plans/Supporter surface is enabled, Contributor cards show their perks and a Contributors link, with a silver ring when there is no financial Supporter pass. Purchase controls link to privacy and the applicable terms; iOS uses Apple's standard EULA. This release does not enable Plans or Supporter.
- **Preview is retired:** use Stable (recommended) or Dev for new updates. Managed preview CLI users can run `hprev self update --channel=stable` or `hprev self update --dev`; npm-installed users use `happier` with the same options. Server-runner users select `happier-server --channel stable` or `--channel dev`, preserve their server arguments and remove preview tag overrides. npm `next` stays frozen; Docker `:preview` follows the stable image from the next stable publication, while other preview artifacts remain frozen.

### Updating and compatibility

- **Versions:** app 0.2.28; CLI and Stack 0.2.27; server and server runner 0.2.28.
- **New mobile build required:** native Markdown changes and the fixed runtime bump from `0.2.14-native` to `0.2.15-native` require new Android and iOS binaries. OTA targets the new runtime family; old binaries do not receive incompatible JavaScript. Availability depends on build, submission and store processing.
- **Web and desktop rebuild:** reload the updated web app or install the updated desktop build. Update each machine's CLI/daemon for agent, host, delivery and updater fixes. New terminal hosts require the updated runner; existing hosts remain available.
- **No new database migration in this range:** there is no schema or migration delta from stable server 0.2.27. New terminal metadata uses released wire enum values with additive host details, and extended defaults avoid older apps' closed-enum settings. Existing session and account data stay readable by those compatibility projections; live skew validation remains a release check.

## Release 2026-12-02.2 - 2026-12-02

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "The preview channel no longer receives updates. Switch to Stable (recommended) or Dev to keep getting updates." }
}
-->

The preview channel no longer receives updates. Switch to Stable (recommended) or Dev to keep getting updates.

- CLI (managed preview install): `hprev self update --channel=stable` or `hprev self update --dev`.
- CLI (npm install): `happier self update --channel=stable` or `happier self update --dev`.
- Self-hosted server runner: `happier-server --channel stable` or `happier-server --channel dev`. Restart with the chosen channel and keep your existing server arguments. Remove preview `--tag` and `--ui-tag` overrides.

## Release 2026-12-01.1 - 2026-12-01

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Fixes native Markdown table crashes; the urgent December 1 OTA fix is now part of this release. Archived sessions match the main list, and Antigravity verification can offer a Verify account button. Update the CLI for long-session permission history, Git reads and Claude pasted prompts. Where Supporter is enabled, self-hosted GitHub claims import numbered Contributor passes. App 0.2.27: OTA for 0.2.26 apps on runtime 0.2.14-native; no store build. Desktop and web rebuild."
  },
  "appStore": {
    "whatsNew": "Fixes the iOS and Android crash caused by Markdown table cells containing bold, italic, a link or inline code. The fix already reached stable and preview in an urgent over-the-air update on December 1 and is now part of this release.\n\nArchived sessions now use the same rows as the main session list, including density, activity time and the Unarchive and Delete menu. Notice links are tappable. When Google supplies a verification link for an Antigravity account, Happier can offer a Verify account button; verify with Google, then resend your message. Update the CLI for the matching verification handling.\n\nLong-running sessions retire settled permission history so accumulated approvals do not repeatedly disconnect the session at the relay packet limit. Git reads skip optional index locks, and diffs no longer refresh the index. Claude pasted prompts, including text sent alongside images, keep their identity through submission and acceptance so messages do not remain stuck delivering. These fixes need the updated CLI and daemon on your machines.\n\nQueued steers can reach an Agent that supports mid-turn steering before the previous steer is accepted. The ineffective Pending queue processing setting has been removed.\n\nWhere Supporter is enabled, web and desktop users on self-hosted servers can claim a merged-PR Contributor pass through GitHub and import its number and grant date. Return to Plans & Supporter after verification; the page checks again, with a manual Check again option. Contributor codes can carry the numbered pass to another server. Plans and Supporter remain optional; this release does not turn them on. Code entry and GitHub claims are not offered by these controls on iOS or Android.\n\nSelf-hosters can choose between deleting eligible inactive sessions and removing only their server copy while keeping the session entry. Review retention settings before updating: dry-run is now off by default, and an unset start date no longer delays enforcement. S3 services without bucket policies can opt into public-read object ACLs for public files.\n\nApp 0.2.27 arrives over the air for 0.2.26 apps on runtime 0.2.14-native, with no mobile store build. Desktop and web rebuild. Server 0.2.27 requires the Contributor code migration; CLI and Stack are 0.2.26."
  },
  "playStore": {
    "whatsNew": "Fixes native Markdown table crashes; the urgent December 1 OTA fix is now included. Archived sessions match the main list. Antigravity can offer Verify account. Update CLI for long-session reliability, Git reads and Claude pastes. Where Supporter is enabled, self-hosted GitHub claims import Contributor passes on web/desktop. OTA for 0.2.26 apps on runtime 0.2.14-native; no store build. Desktop/web rebuild."
  },
  "storyDeck": {
    "summary": "The native Markdown crash fix is now part of this release. Archived sessions match the main list, Antigravity offers verification links, and CLI fixes improve long sessions, Git reads and Claude pastes. Self-hosted Contributor claims work where Supporter is enabled."
  }
}
-->

The native Markdown crash fix already delivered by the urgent December 1 update is now part of this release. Archived sessions match the main list, Antigravity verification is easier to reach, and CLI fixes keep long sessions and pasted prompts moving. Where Supporter is enabled, self-hosted GitHub claims bring back a numbered Contributor pass.

### Sessions and transcripts

- **Native Markdown tables no longer crash sessions:** fixes the regression introduced by #1053 in app 0.2.25, where any table cell containing bold, italic, a link or inline code could crash iOS and Android with “Cannot read property bold of undefined”. This fix already reached stable and preview through an urgent over-the-air update on December 1 and is now included here.
- **Archived sessions use the main session-list row:** archived rows now share its density, session identity and activity time, with **Unarchive** and **Delete** in the row menu.
- **Verify an Antigravity account from the transcript:** notice links are tappable, and Google verification links can appear as a **Verify account** button. Complete verification with Google, then resend your message. When no link is available, the notice explains where to verify. This release includes the CLI-side classification as well as the app controls.
- **Queued steers can move together:** while an Agent supports steering during an active turn, a later queued steer can reach it before the earlier steer has been accepted. It no longer waits behind that earlier steer for acceptance.
- **Remove a setting that did nothing:** the **Pending queue processing** / **Drain all pending messages** picker is retired. Its previous choice had no effect on delivery; existing stored settings remain readable.

### CLI and source control

- **Long sessions keep receiving messages:** ordinary permission decisions that have already been delivered and settled are retired from Agent state after the turn ends or the runner restarts. Session grants, outstanding requests and user-action entries are kept. This prevents accumulated approval history from growing past the relay packet limit and repeatedly disconnecting the session. A state update that still exceeds the limit reports an error instead of sending a packet that drops the connection.
- **Git reads avoid optional index writes:** Happier skips optional Git index locks, and working-tree diffs no longer refresh the index. Required locks for Git writes still apply.
- **Claude pasted prompts keep their identity:** submission checks and acceptance matching recognize Claude's collapsed paste markers and native image labels around pasted text. Messages containing pasted text and images no longer remain stuck delivering because the submitted prompt looks different from its echo.

### Contributor and Supporter passes

- **Self-hosted GitHub claims import the Contributor pass:** where Supporter is enabled, web and desktop users can verify a merged pull request through GitHub and bring the numbered Contributor pass back to their self-hosted account, preserving its number and grant date. A self-hosted web claim ends with a completion page telling you to return to Happier. Plans & Supporter checks again when you return, and offers **Check again** while the claim is pending.
- **Contributor codes carry the pass:** code lookup now recognizes Contributor grants as well as financial Supporter grants, so importing a code can restore the numbered Contributor pass without treating it as financial support. Contributor and Supporter passes stay separate; Cloud plans stay with the Cloud account. Code entry and GitHub claims remain web and desktop controls, not iOS or Android controls.

### Self-hosting

- **Plans and Supporter remain optional:** `HAPPIER_FEATURE_PLANS__ENABLED` controls Plans, which also needs configured plans or limits to show. `HAPPIER_FEATURE_SUPPORTER__ENABLED` controls the Supporter offer, Credits and star/support prompts. With both flags off, the page and offers stay hidden. Existing passes can appear when either feature makes the page available; code and GitHub claim controls require Supporter enabled. This release does not turn either feature on.
- **Session deletion and cloud-copy removal are distinct:** `HAPPIER_SERVER_RETENTION__SESSIONS__MODE=delete_inactive` permanently deletes eligible sessions and their server data, removing their list entries. `remove_cloud_copy` removes the server transcript and related data but keeps the session entry. With Direct Sessions enabled, the entry can open the machine's transcript while that copy is available and the machine is online. Both finite modes respect inactivity checks and session pins.
- **Retention can enforce without a scheduled start:** retention remains off unless enabled. When enabled with finite policies, `HAPPIER_SERVER_RETENTION__DRY_RUN` now defaults to `false`, and an unset `HAPPIER_SERVER_RETENTION__STARTS_AT` permits enforcement on the first sweep. Set dry-run to `true` to preview removals, or set a future start date to delay session and transcript enforcement. Review these settings before updating an enabled server.
- **Public files on S3 services without bucket policies:** set `S3_PUBLIC_READ_ACL=true` to upload public files with a `public-read` object ACL, for services such as OVHcloud Object Storage. It is off by default. Leave it off on AWS buckets with ACLs disabled, which reject the ACL.
- **Plans and Supporter remain optional:** `HAPPIER_FEATURE_PLANS__ENABLED` controls Plans, which also needs configured plans or limits to show. `HAPPIER_FEATURE_SUPPORTER__ENABLED` controls the Supporter offer, Credits and star/support prompts. With both flags off, the in-app page and offers stay hidden. Existing passes can appear when either feature makes the page available; code and GitHub claim routes require Supporter enabled and GitHub claims need configured OAuth. This release does not turn either feature on.

### Updating and compatibility

- **Versions:** app 0.2.27; server 0.2.27; CLI and Stack 0.2.26.
- **Mobile runtime stays at `0.2.14-native`:** iOS and Android apps on app 0.2.26 receive this release over the air. There is no new mobile store build. Older native runtimes need a store build compatible with `0.2.14-native` before receiving this update.
- **Desktop and web rebuild:** update the desktop build or reload the updated web app for the app changes. Update the CLI and daemon on your machines for the permission-history, Git, Claude and Antigravity fixes.
- **Self-hosters must apply `20261201170000_add_contributor_code` before server 0.2.27:** the migration is additive in effect. PostgreSQL relaxes `ContributorRecord.accountId` from NOT NULL and adds a nullable, unique `code`. SQLite rebuilds the table while preserving existing rows and the highest issued number in its sequence. MySQL also includes the nullable account and code changes. Existing Contributor numbers and grant dates are kept.
- **Use the updated app and server together** for self-hosted GitHub Contributor claims and numbered code imports. Retention API responses keep the previous finite-mode label for older readers; clients requesting `retentionModes=1` can distinguish cloud-copy removal from deletion.

### App contributors

Thanks to [wesl-ee](https://github.com/wesl-ee) for fixing the native Markdown crash ([#1080](https://github.com/happier-dev/happier/pull/1080)).

## Release 2026-11-30.1 - 2026-11-30

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "ACP replies to mid-turn messages start a new transcript row, and fresh reasoning after an answer no longer runs into earlier rows. Where Plans or Supporter is enabled, Contributor and Supporter passes have separate numbers and can appear together. Save passes as PNG or SVG on web and desktop, or share them from your phone. Wallet export needs Supporter enabled and server signing credentials. OTA for 0.2.25 apps on runtime 0.2.14-native; update the CLI and daemon for transcript fixes."
  },
  "appStore": {
    "whatsNew": "Replies stay in the right place in ACP sessions. When you send a message during a running turn, the reply starts a new assistant row instead of extending the answer above your message. When an Agent starts reasoning again after answering, the next reasoning and reply form a fresh segment, including replies after subagent work. Update the CLI and daemon on your machines for these fixes.\n\nWhere the Plans or Supporter page is enabled, merged-PR contributors have a separate permanent Contributor pass. If you also support financially, both passes appear with their own numbers. Contributors keep access to pass styles, alternate app icons and the optional avatar ring; Discord linking appears where configured. The supporter wall continues to list financial supporters.\n\nKeep a copy of your pass: save PNG or SVG on web and desktop, or share a picture from iOS and Android. Contributor passes link to the Contributors page. With Supporter enabled and the server's signing credentials configured, Apple Wallet is offered on iOS and web, and Google Wallet on Android and web. Image exports do not need wallet credentials.\n\nWhere Supporter is enabled, web and desktop have a dedicated code-entry dialog for existing supporters on self-hosted servers. Eligible Happier Cloud supporters can copy their code to carry their Supporter number and perks to another server; Cloud plans stay with the Cloud account. Offer previews can show the next Supporter number when available; the number is assigned only when the grant is recorded.\n\nPlans and Supporter remain optional server features. This update does not turn them on.\n\nThis is an over-the-air update for 0.2.25 apps on runtime 0.2.14-native, with no new mobile store build. Desktop and web rebuild. Use the updated app and server together for the separate passes and wallet controls."
  },
  "playStore": {
    "whatsNew": "ACP replies to mid-turn messages start a new row; fresh reasoning after an answer stays separate. Where enabled, Contributor and Supporter passes have their own numbers. Save PNG/SVG on web and desktop or share from your phone. Wallet export needs Supporter enabled and signing credentials. Plans and Supporter stay optional. OTA for 0.2.25 apps on runtime 0.2.14-native; no store build. Update CLI and daemon for transcript fixes."
  },
  "storyDeck": {
    "summary": "ACP replies stay below the messages that prompted them, and fresh reasoning starts a new segment. Where enabled, Contributor and Supporter passes have separate numbers, image exports and optional wallet export."
  }
}
-->

ACP replies stay with the messages that prompted them, and fresh reasoning no longer merges into an earlier answer. Where Plans or Supporter is enabled, Contributor and Supporter passes now keep separate numbers, with image exports and optional wallet passes.

### Sessions and transcripts

- **Replies to mid-turn messages start a new row:** in ACP sessions, sending a message while the Agent is working closes the earlier assistant segment. The reply no longer extends the answer above the message that triggered it.
- **Fresh reasoning starts a fresh segment:** when an Agent reasons again after visible reply text, Happier separates the new reasoning and following reply from the previous answer. This also covers replies after subagent work and output from execution runs. A complete reasoning snapshot for the current segment does not create an extra split.

### Contributor and Supporter passes

- **Contributing and supporting have separate passes:** where the Plans or Supporter page is available, a permanent merged-PR Contributor grant has its own numbered Contributor pass. If you also support financially, both passes appear together with their own numbers. Claiming a contribution no longer makes it a financial Supporter grant, and a GitHub claim can recognize both a contribution and sponsorship.
- **Contributors keep their perks:** Contributor grants unlock pass styles, alternate app icons and the optional avatar ring. Discord linking recognizes the Contributor grant where Discord is configured. Losing a financial Supporter grant does not remove a ring still backed by a Contributor grant. The supporter wall and public credit controls remain for financial supporters; Contributor passes link to the Contributors page.
- **Save or share your pass:** numbered Supporter and Contributor passes offer **Save PNG** and **Save SVG** on web and desktop. On iOS and Android, **Share** opens the share flow with a picture of the pass, falling back to an SVG if the picture cannot be captured. Exports follow your selected pass style and finish and do not need wallet signing credentials.
- **Add a pass to your wallet where configured:** with Supporter enabled and the relevant server credentials configured, Apple Wallet export is offered on iOS and web, and Google Wallet on Android and web. Each export uses the signed-in account's existing Supporter or Contributor grant. An older server that does not advertise wallet support shows no wallet button.
- **Preview a number before joining:** the Supporter offer can show the next number when it is available, with a caption identifying the card as a preview. It is not reserved: the number is assigned when the server records the grant. If the preview cannot be read, the pass keeps a blank number.
- **Existing supporters can use a smaller code dialog:** where Supporter is enabled, web and desktop offer a dedicated code-entry dialog on self-hosted servers, so applying an existing code does not reopen the purchase sheet. Eligible Happier Cloud supporters can copy their code from the page on web and desktop to carry their Supporter number and perks to another server. Lite and Plus stay with the Cloud account. Code entry, code copying and GitHub claims are not offered by these controls on iOS or Android.
- **GitHub sponsorship claims distinguish ended subscriptions:** an active sponsorship or a one-time sponsorship can earn the financial Supporter grant; an ended recurring sponsorship alone no longer qualifies. Merged-PR contributions are checked separately for the signed-in account.

### Self-hosting

- **Plans and Supporter remain optional:** `HAPPIER_FEATURE_PLANS__ENABLED` controls Plans, which also needs configured plans or limits to show. `HAPPIER_FEATURE_SUPPORTER__ENABLED` controls the Supporter offer, Credits and star/support prompts, as in the previous release. With both flags off, the in-app page and offers stay hidden. This release does not enable either feature on Happier Cloud. Existing passes and image exports can appear on the page when either feature makes it available; Supporter code and wallet routes require the Supporter flag.
- **Wallet credentials are separate from feature flags:** Apple Wallet requires `APPLE_WALLET_PASS_TYPE_ID`, `APPLE_WALLET_TEAM_ID`, `APPLE_WALLET_SIGNER_CERT_PEM`, `APPLE_WALLET_SIGNER_KEY_PEM` and `APPLE_WALLET_WWDR_CERT_PEM`. Google Wallet requires `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_WALLET_PRIVATE_KEY_PEM`. Each provider is configured independently. With Supporter enabled, a wallet request without that provider's credentials returns HTTP 503 with `wallet_unavailable`; credentials alone do not enable the Supporter routes.

### Updating and compatibility

- **Versions:** app 0.2.26; server 0.2.26; CLI and Stack 0.2.25.
- **Mobile runtime stays at `0.2.14-native`:** iOS and Android apps on app 0.2.25 receive this release over the air. There is no new mobile store build. Older native runtimes still need a store build compatible with `0.2.14-native` before receiving this update.
- **Desktop and web rebuild:** update the desktop build or reload the updated web app for the new pass controls. Update the CLI and daemon on your machines for the ACP transcript fixes.
- **Self-hosters must apply the additive migration before server 0.2.26:** `20261130100000_separate_contributor_record` adds a new `ContributorRecord` table and copies existing account-linked contributor grants into it, preserving their grant dates. Existing Supporter records and numbers are kept; Contributor passes receive numbers in their own sequence. PostgreSQL, MySQL and SQLite migrations are included. Keep the new table if rolling back the server.
- **Use the updated app and server together** for separate Contributor and Supporter passes, supporter-code retrieval and wallet controls. Older servers do not advertise the new wallet availability fields. Image exports need no wallet setup.
- **Server Docker images now include `openssl`:** both server image variants include the signing tool used for Apple Wallet passes. Installations outside those images need it available on the server to sign Apple passes.

## Release 2026-11-29.2 - 2026-11-29

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Share Pi's native terminal session with Happier by opting in, and continue the last Pi session with happier pi --continue. Choose whether Happier reads each connected service's usage; Google account status reads stay opt-in. Permission changes take effect during ACP turns, and approval cards stay actionable. Android reconnects, queued-message recovery and transcript rendering are more dependable. This update reaches 0.2.24 native apps over the air. Update the CLI and daemon for Pi, background resume and quota recovery; update the desktop build for the Quit fix."
  },
  "appStore": {
    "whatsNew": "Use Pi's native terminal and Happier together: opt in under Pi's settings, then start happier pi in your terminal. Prompts and replies appear in both places, messages from Happier wait while Pi is busy, and Stop reaches the running turn. Continue the latest Pi session with happier pi --continue. Native sharing needs the updated CLI and server; connected-account and daemon launches keep the Happier Pi view.\n\nChoose whether Happier reads connected-account usage for each service. Claude and Codex reads are on by default. Gemini and Antigravity reads stay opt-in, with confirmation; pool membership also consents for those accounts. Sessions waiting on a usage limit can resume as soon as fresh quota shows recovery, including after a banked reset. Manual pool choices are honored.\n\nChange an ACP session's permission mode during a turn: Happier applies it immediately where the Agent supports it. Background and subagent work keep their starting policy, and permission cards keep Approve and Deny until the CLI resolves them. Claude can refuse a policy-denied tool and continue the turn, and scrolled native questions are recognized. Codex can warn when Use CLI settings points to a model missing from the discovered catalog.\n\nAndroid uses websocket connections by default. Interrupted scoped connections can reconnect without restarting the app. Messages admitted for delivery stay visible until reconciled, and transcript conflicts hold queued messages for you to resolve. Bold Markdown links are clickable, long table cells wrap, and the transcript selection bar stays on one row. A complete session refresh removes entries archived elsewhere.\n\nOn your machines, happier resume <session-id> --background returns after the daemon confirms the session is ready. Terminal fixes cover macOS tmux hosts after updates and Windows console focus. Desktop Quit continues after native system tasks finish.\n\nThis is an over-the-air update for 0.2.24 native apps on runtime 0.2.14-native. Update your desktop build, and update the CLI and daemon for the Agent and recovery fixes."
  },
  "playStore": {
    "whatsNew": "Opt in to share Pi's native terminal with Happier; continue with happier pi --continue. Control connected-account usage reads; Google reads stay opt-in. Change ACP permissions mid-turn. Approval buttons stay until resolved. Better Android reconnects, queued messages, bold links and tables. Quota recovery wakes waiting sessions sooner. OTA for 0.2.24 native apps; update the CLI and daemon for Agent fixes, and the desktop build for Quit."
  },
  "storyDeck": {
    "summary": "Pi's native terminal, shared with Happier by choice; continue your last Pi session, control account usage reads, change ACP permissions mid-turn, and recover connections and quota waits more reliably."
  }
}
-->

Share Pi's native terminal with Happier, continue your last Pi session, and resume sessions in the background from the CLI. You can now choose which connected services Happier reads usage from, permission changes reach running ACP turns, and sessions waiting on quota can get back to work sooner. This update also fixes Android reconnects, queued-message recovery and terminal controls after updates.

### Pi

- **Use Pi's native terminal with Happier:** turn on **Use Pi's native terminal** in Pi's provider settings, then start `happier pi` in your own interactive terminal. The setting is off by default and takes effect on the next launch. Pi runs one session: prompts you type in the terminal and Pi's replies appear in Happier, and prompts sent from Happier appear in the terminal. A Happier prompt sent while Pi is busy waits until the current run ends.
- **Continue where you left off:** `happier pi --continue`, or `-c`, opens the most recent session using Pi's own directory and session settings. An explicit `--resume` takes precedence. Custom session directories, `file://` directory settings and session IDs read from the file's header are handled; if no session matches, Pi starts a new one.
- **Stop, readiness and voice follow the real turn:** Stop reaches a run started in either place, and a Happier prompt still waiting to be sent can be withdrawn. Completed terminal turns publish readiness and ready notifications after their transcript is saved. Automatic read-aloud with the updated app follows completed replies, including terminal-started replies, and skips interrupted ones. If Pi cannot confirm cancellation while preparing a prompt, it may still start; Stop can then cancel the active run.
- **Switching sessions in Pi keeps conversations separate:** `/new`, `/resume` and `/fork` in the terminal pause remote control of the original Happier session. Returning to the bound Pi session restores it; another session's messages are not copied into the original conversation. Reloading the bridge restores local-control state, and exiting Pi ends its Happier runner.
- **Native mode keeps Pi's own controls:** change the model from Happier, but answer extension dialogs in the terminal. Permissions and prompt settings stay as they were when Pi started; Happier explains when a requested change needs you to quit Pi and launch again. `/clear` in Happier cannot reset the native session, and images pasted in the terminal are not mirrored. Daemon, non-interactive, hosted-terminal and connected-account launches keep the Happier Pi view. Native sharing needs the new server; an older server falls back to that view with an explanation.

### Accounts and pools

- **Choose which services Happier reads usage from:** **Read account usage** appears on the service's Connected services page and on its Agent's settings page. Claude subscription and Codex reads are on by default. Gemini and Antigravity reads are off by default and ask for confirmation before you enable them. Adding an account to a Google-service pool is also consent for that pool member; remove it from its pools as well as turning off the switch to stop those reads. Existing account-status choices are kept.
- **Turning reads off stops Happier's own checks:** the switch controls background usage checks and pre-switch probes. Usage reported by the Agent during a session still appears, and pools can still switch on classified failures and session-reported usage. For Claude and Codex, turning reads off also stops those checks for pool members. Recent runtime usage avoids an extra usage request until it goes stale. Antigravity quota reads now use the installed Antigravity CLI, and repeated failing background reads pause until next use or a manual refresh.
- **Quota recovery wakes waiting sessions sooner:** when fresh usage shows reliable headroom in the allowance that ran out, waiting sessions for that account can resume before the original reset time, including after a banked reset applied in Happier or the provider's tools. Sessions with automatic resume turned off stay stopped. Codex recovery checks also share their observations with the daemon so other waiting sessions can benefit.
- **Manual pool choices take effect:** choosing a pool member explicitly overrides older limiter failures, and newly observed quota headroom is considered before launch. A user-requested launch can use the current member when quota cannot be confirmed; automatic launches still wait for proof. A session joining a switch another session already made restarts on the new account before continuing.
- **Shared throttles do not churn accounts:** a rate limit switches accounts only when the provider identifies it as account-scoped. Provider-wide or workspace throttles wait and retry on the same account. Codex spending limits and OpenAI and Kimi error codes are classified more accurately, Claude reset dates work across New Year, and a bare HTTP 403 is no longer assumed to mean expired credentials.

### Permissions, Claude and Codex

- **Change ACP permissions during a turn:** a composer permission-mode change updates Happier's approval policy and the provider's session mode immediately, including mid-turn where supported. A provider that cannot apply it live receives it before the next prompt. Pending requests from your own turn follow the new mode; background and subagent work keep their starting policy. Pi's shared native terminal keeps its launch permissions as described above.
- **Approval cards stay actionable:** Approve and Deny remain until the CLI resolves the request. Switching to YOLO no longer hides buttons on requests that still need your choice.
- **Antigravity keeps the active turn intact:** steering waits while provider input is pending. A rejected steer returns to pending delivery without failing the running turn. Background work keeps the matching admitted permission policy; differing policies require an explicit choice. Command, path and edit details use the shared tool presentation.
- **Claude can deny a tool and keep working:** a tool refused by execution-run policy no longer interrupts the whole turn. An explicit abort still stops it.
- **Scrolled Claude questions are recognized:** native questions and permission dialogs remain controllable when Claude shows a scroll indicator above wrapped keyboard hints.
- **Codex warns about a missing configured model:** when starting with **Use CLI settings**, Happier can warn if live discovery for the launch directory has completed and the configured model is absent from that catalog. The check does not delay launch. Choose a listed model, or update Codex on the selected machine and refresh the picker.
- **Plan and diagram guidance has switches:** account session settings let you turn off Happier's guidance for keeping plan steps current or suggesting Mermaid diagrams when they help explain a reply.

### Sessions and transcripts

- **Resume in the background:** `happier resume <session-id> --background` accepts a full ID or an unambiguous prefix, asks the session's reachable daemon to resume it, and returns to your shell after the daemon confirms readiness. The session keeps running after that shell exits. Resume also accepts saved controls that have no explicit update timestamp.
- **Admitted messages stay visible:** messages accepted for delivery remain visible until delivery is reconciled, instead of disappearing while the provider is still taking them.
- **Conflicting queued messages wait for you:** when a queued message conflicts with an existing transcript record, the server marks it blocked once and preserves both records. Later queued items wait behind it; dismissing the blocked item lets the queue continue in order.
- **Transcript checks are batched:** the updated server checks which of many messages already exist in one request, reducing separate requests during pending-message recovery.
- **Refresh removes remotely archived sessions:** a complete pull-to-refresh removes entries archived elsewhere. Partial lists keep sessions from older pages.
- **Links and tables render correctly:** links inside bold Markdown are clickable and keep their bold styling. Long URLs, paths and other unbroken values wrap inside table cells on web, including expanded tables.
- **Selection controls stay together:** the transcript selection bar keeps its actions on one row.

### Phone, desktop and your machines

- **Android reconnects more reliably:** sockets use websocket-only transport by default, avoiding polling handshakes that can become stuck when Android freezes the app. Explicit transport configuration still takes precedence. Interrupted or timed-out pooled RPC connections are retired so a later attempt can reconnect; separately owned sockets keep their own cleanup.
- **Desktop Quit finishes after native tasks:** Quit waits for native system tasks to settle, then continues the original shutdown request. You no longer need to issue Quit again after installation or cleanup finishes.
- **tmux controls survive macOS updates:** new Happier-managed tmux hosts are scoped to the running installation executable. Recorded sessions, shared hosts and explicit sockets keep their existing socket choices. Managed socket roots are checked before use.
- **Windows attach and resume can focus the console:** the PowerShell focus script keeps its complete multiline form, so it reaches the window lookup instead of failing to parse.
- **`npm install -g @happier-dev/cli` now works on Linux x64:** yesterday's notes said this was fixed, but the install still failed. Transformers is now outside the published npm runtime dependencies, so installing the CLI no longer runs the failing ONNX CUDA download. Local embeddings are acquired through Happier's managed memory runtime when needed.

### Website

- **Meet the contributors:** the website has a Contributors page linked from Open and the footer, with public contribution statistics and GitHub links. The wide-screen header adds Philosophy and Plans links; smaller screens keep them in the footer.
- **Anonymous supporters keep their number:** the website supporter wall shows a permanent supporter number when no public name is shared. Personal supporter rows no longer carry outbound links; company sponsorship links remain separate.

### Self-hosting

- **Plans and Supporter remain optional:** `HAPPIER_FEATURE_PLANS__ENABLED` controls the in-app Plans surface, which also needs configured plans or limits to show. `HAPPIER_FEATURE_SUPPORTER__ENABLED` controls the in-app Supporter offer, Credits page and star/support prompts. Happier Cloud keeps both flags off for now, so this release does not introduce those offers or prompts there. Self-hosters can set either flag to `0` to hide its surface; setting it to `1` allows the configured surface. Paid Cloud plan presentation is specific to Happier Cloud.
- **Account checkout and billing management where enabled:** with the relevant app surface enabled and Polar configured, checkout can create a session bound to the signed-in Happier account. Manage opens an account billing-portal session, falling back to the public portal for older purchases or when a session is unavailable. Configure Polar product IDs in `HAPPIER_PLANS__CONFIG` and grant the token checkout/customer-session permissions. Existing checkout links remain a fallback.
- **Supporter controls where enabled:** the Supporter screen can show a permanent contributor edition for an eligible merged-PR contributor, let an existing supporter contribute again, and choose a public credit name or remain anonymous by number in Credits and on the supporter wall. Discord linking appears only when the server has Discord configured. The thank-you view and pass controls are refreshed; star/support asks float in the session pane's bottom-right corner. These in-app entry points stay hidden on Happier Cloud while its flags are off.
- **Clearer Discord link diagnostics:** server logs identify the linking step Discord refused, with its HTTP status and error code. Tokens and authorization codes are not logged.

### Updating and compatibility

- **Versions:** app 0.2.25; server 0.2.25; CLI and Stack 0.2.24.
- **Mobile runtime is unchanged at `0.2.14-native`:** iOS and Android native apps from app 0.2.24 can receive this release over the air. There are no native mobile changes in this source range. Older native runtimes still need the store update to reach `0.2.14-native`.
- **Update the desktop build** for the native Quit fix, and **update the CLI and daemon on your machines** for Pi sharing, background resume, permission updates, quota recovery and terminal fixes.
- **Self-hosters must apply two additive migrations before running server 0.2.25:** `SupporterRecord.contributor` is a non-null boolean defaulting to false, and `SupporterRecord.publicNameSource` is nullable text. Existing records are preserved. Keep these columns if rolling back the server.
- **Mixed versions:** native Pi sharing needs the updated CLI and server; an older server keeps the RPC view. Use the updated app for native Pi automatic read-aloud. The batched transcript-recovery check needs the updated server; an older server cannot provide that recovery evidence. Older clients retain their existing paths on the new server, and the optional new account-plan fields do not require them to upgrade in lockstep. The app's account-usage switches need the updated daemon to govern its reads.

### App contributors

Thanks to Chad Kunde for Android socket transport and scoped RPC recovery ([#1051](https://github.com/happier-dev/happier/pull/1051)); Berat Gül for clickable links inside bold Markdown ([#1053](https://github.com/happier-dev/happier/pull/1053)), with Airidas Brikas for table wrapping; and Vsxbamboo for the desktop Quit fix.

### CLI contributors

Thanks to Xingjian Du for native Pi terminal sharing and `happier pi --continue` ([#1021](https://github.com/happier-dev/happier/pull/1021)); Eli Bosley for the configured-model warning in Codex ([#1014](https://github.com/happier-dev/happier/pull/1014)); Dax Liniere for resuming waiting sessions when quota recovers ([#1046](https://github.com/happier-dev/happier/pull/1046)); theperfectbean for keeping Claude turns running after a policy-denied tool ([#1055](https://github.com/happier-dev/happier/pull/1055)); PoToMasz for background resume and Windows console focus; and Takashi Saito for macOS tmux host scoping.

## Release 2026-11-28.1 - 2026-11-28

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Export a session, your selection or all your sessions as Markdown or JSON, and keep Claude transcripts on a machine with Local history. Antigravity now runs on its own CLI with one sign-in, steering, question forms, Build and Plan, and clear quota and verification messages. Account pools wait for the turn to end before switching agents that cannot switch mid-turn. Analytics wait for your account setting, and crash reports leave out server addresses, file paths and IDs. Cmd/Ctrl+K opens the command palette while you type. Install the new native app from the store to get this release, and update the CLI and daemon on your machines." },
  "appStore": { "whatsNew": "Export your conversations: save the open session, the messages you selected, or all your sessions as Markdown or JSON. Everything is decrypted and written on your device, and a full export is zipped with one file per session. Choose the Night app icon under Settings > Appearance > App icon. Keep Claude transcripts on a machine for as long as you like from Settings > Sessions > Local history. Antigravity sessions now use the Antigravity CLI's own sign-in, accept steering while they run, show question forms as cards, offer Build and Plan, and explain quota limits and account verification with a link. Choose which account to use when you continue a session with another Agent. Account pools wait for the turn to end before switching Antigravity, OpenCode and Pi, and sessions stay on their pool when you move them. Notification actions clear the right notification and keep unanswered questions open. Cmd/Ctrl+K opens the command palette while you type, and icon-only sidebar buttons show tooltips on desktop. Analytics now wait for your account setting, and crash reports leave out server addresses, file paths and IDs. This is a native update. Update the CLI and daemon on your machines for the Agent and recovery fixes." },
  "playStore": { "whatsNew": "Export a session, your selection or all your sessions as Markdown or JSON. Choose the Night app icon in Appearance. Antigravity uses its own CLI sign-in and supports steering and question forms. Pools switch Antigravity, OpenCode and Pi at turn end. Notification actions keep unanswered questions open. Analytics wait for your setting, and crash reports leave out addresses, paths and IDs. Install this native update; update the CLI on your machines too." },
  "storyDeck": { "summary": "Export conversations as Markdown or JSON, a Night app icon, Claude local history control, Antigravity on its own CLI with steering and question forms, gentler pool switching, and quieter analytics." }
}
-->

Export your conversations, keep Claude transcripts on a machine for as long as you choose, and pick a Night app icon. Antigravity now runs on its own CLI with a single sign-in, steering, question forms and clear quota and verification messages. Account pools switch more gently, recovery after a daemon restart is more dependable, and the apps send less analytics and strip identifying details from crash reports before they leave your device.

### Sessions and transcripts

- **Export transcripts:** export the open session from its menu, the messages you selected in the transcript, or all your sessions from **Settings → Account → Export everything**. Choose Markdown, one heading per message, or JSON with every message, tool call and timestamp, and optionally include subagent transcripts. A full export is saved as a zip with one file per session. Transcripts are decrypted and written on your device.
- **Open the command palette while typing:** Cmd/Ctrl+K now works everywhere, including in the composer and on the web. Alt+K still works on the web outside text fields, and custom palette shortcuts also work while you type.
- **Scroll subagent transcripts on the web:** scrolling up in the details panel no longer snaps back to the bottom.
- **Hidden transcripts stay stable:** a transcript that updates while it is hidden keeps its row sizes instead of re-laying out the list in a loop.
- **Pending messages go out when the Agent is idle:** a pending message deferred because the runner could not yet tell whether the Agent was busy is retried as soon as the runner confirms it is idle.
- **Turn state survives a daemon restart:** a late session update can no longer mark a finished turn as running, or clear a running one, before the daemon reattaches.

### Claude

- **Happier sessions appear in Claude Code:** **Show sessions in Claude Code** is now on unless you turned it off. New Claude launches use Happier attribution, so their sessions can appear in Claude Code's history, including its VS Code extension. Turn the switch off in Claude settings before starting a session to keep Claude's default attribution.
- **Keep Claude transcripts on a machine:** **Settings → Sessions → Local history** shows each machine's Claude cleanup period. Choose **Never** to set it to 36,500 days, which can use more disk space. In the Direct sessions browser, **Keep this local session** extends a transcript's life by the current cleanup period, and Local history lists kept transcripts that are due for cleanup so you can keep them again. A managed retention policy makes the control read-only. Needs the updated daemon.
- **Longer retention wins for shared transcript folders:** when a connected-account profile has its own Claude settings but shares the machine's transcript folder, the launch keeps the longer of the configured cleanup periods.
- **Model discovery works with a Claude Code gateway sign-in:** when Claude Code is signed in to a Cloud gateway with `/login`, the model picker lists the models that gateway offers, and that sign-in takes precedence over an older saved Claude.ai login. Requests go directly to the gateway over HTTPS and require the certificate Claude Code pinned at sign-in. If the sign-in has expired, the built-in model list is shown until Claude Code refreshes it.
- **Resume Claude sessions with very large transcripts:** transcripts are checked one record at a time, so resuming works even when the file is too large to read at once.
- **Terminal drafts send reliably:** in Claude's terminal composer, prompts that begin with a number and a dot (such as “1.1.5 is released”), drafts with a blank first line, quoted prompts and drafts containing a titled rule are recognized as your draft and submitted, instead of being mistaken for a terminal choice or left unsent.
- **Pasted attachments reach Claude:** pasted files and images resolve from the session's workspace and their upload record, including attachments whose names span several lines.

### Codex

- **Conversations copied from another machine load and resume:** when a Codex thread's saved history points at a file on another machine, such as a conversation imported from Codex Desktop on Windows, its transcript loads from the local copy and Resume first points Codex's record at the local file.
- **Compressed Codex history appears in Direct sessions:** Codex conversations stored in Codex's compressed format are listed with their titles and can be read, on machines whose CLI runtime can decompress that format.

### Antigravity

- **One sign-in:** every Antigravity session now runs on the ACP server built into the `agy` CLI, using your Antigravity CLI login. Happier no longer installs a separate ACP server, so there is no second sign-in, and the login flow works over SSH by pasting the code. Sessions need Antigravity CLI 1.5.0 or newer; connected accounts need 1.5.16 or newer, and Happier asks you to run `agy update` before starting one on an older CLI. Conversations started with earlier Happier releases still resume.
- **Steer and answer questions:** messages sent while Antigravity works steer the running turn, which stays open until the steer is answered, and the steer is marked delivered as soon as Antigravity takes it. Question forms appear as question cards, including a free-text Other answer, and image input is supported.
- **Build and Plan:** the mode picker offers **Build** and **Plan**, and the permission picker chooses Antigravity's approval level. Happier's Auto and YOLO permissions use Antigravity's Auto mode when the session offers it, otherwise Accept edits. Devin and FX no longer show a mode picker because all their modes are approval levels; CodeBuddy keeps Plan.
- **Sub-agent work stays under its card:** sub-agent tool calls appear under the sub-agent card instead of splitting the main reply, and their permission requests still reach you.
- **Clear limits and account problems:** an “Individual quota reached” reply ends the turn as a usage limit with its reset time, so a pool can move to another account. An account Google must verify fails the turn and posts Google's verification link. Invalid API keys, an empty prepaid balance and Terms of Service blocks are reported as such.
- **New accounts work in pools:** refreshing quota completes the same setup Antigravity performs on first use for a never-used account, then reads its quota; an account that still needs verification says so. Accounts whose quota cannot be read yet show it as unknown instead of failing the pool.
- **Update Antigravity from Happier:** `agy` appears in the Updates list with `agy update`, like Claude and Codex.
- **Switch from your own login to a pool:** moving an Antigravity session from the machine's login to a pooled account prepares that account first, so the switch no longer fails as isolated.

### Accounts and pools

- **Switches wait for the turn to end where needed:** an automatic soft-threshold switch for Antigravity, OpenCode and Pi now waits until the current turn ends instead of interrupting a long turn after 60 seconds. Claude and Codex still switch mid-turn. The pool's soft-threshold setting explains which Agents switch at turn end.
- **Refreshed tokens no longer restart sessions:** a token refresh for the account a session already uses no longer restarts that session.
- **No credential retry loops:** a refreshed credential that needs a session restart no longer makes the machine retry its sync every few seconds, and an execution run's credentials are no longer pushed to the session hosting it.
- **Sessions stay on their pool:** moving a session onto a pool while it resumes keeps the pool binding, and usage-limit recovery switches within the pool.
- **Choose the account when continuing with another Agent:** the account chip in the continuation composer is now a picker, so you can pick a working account before pressing Continue instead of always using that Agent's default. The choice is checked before the current session stops; an account the Agent cannot use, or one that no longer exists, is refused with nothing changed. Needs the updated CLI.
- **Joined pool switches finish on the new account:** when an Antigravity session joins a pool switch another session already made, it restarts on the new account and then continues, instead of stopping with nothing delivered.
- **Move a session that has no conversation yet:** after a switch to another Agent fails to start, the session can move to another account and start fresh there.
- **Missing account profiles are named:** a session or default that points at a deleted connected-account profile reports the profile as missing, with a shortcut to connected accounts, instead of asking you to reconnect it. Switching to Claude no longer binds a session to such a profile.

### Sessions on your machines

- **One out-of-memory kill no longer ends a Linux session:** when the kernel kills one heavy process, such as a tool command, only that process fails and the Agent keeps running. An Agent process that exits on its own is reported as “Provider process exited.”
- **Stop and Resume after a daemon restart:** terminal attachments from before the restart can be stopped and retired using the runner records the daemon kept. On Windows the recorded runner must match. Resume stays blocked while the runner's exit cannot be verified.
- **Stopping Antigravity and Kimi is quicker:** Stop cancels the running prompt without reopening and replaying the provider session.
- **`npm install -g @happier-dev/cli` works on Linux x64 again:** the local embeddings package is now optional, so its failing download no longer aborts the install. Memory search falls back to Happier's signed memory runtime.

### Phone, desktop and web

- **Notification actions settle correctly:** approving from a notification clears that notification right away, even when the app was not running, and leaves newer notifications in place. An approval without answers no longer settles a question; it stays open for an answer or a denial.
- **Choose an app icon:** **Settings → Appearance → App icon** switches between the Default and Night icons on iOS and Android with the new native app, and in the desktop app.
- **Tooltips for icon-only buttons:** sidebar buttons that show only an icon have tooltips on web and desktop, and keyboard focus skips controls that are not meant to be focused.
- **Reset a session color:** appearance menus show a labelled **Reset color** action.
- **Readable loading label:** the memory search loading label follows the theme's text color.

### Privacy

- **Analytics wait for your setting:** the app starts every launch with analytics off and sends nothing until it has read your account's analytics setting. If you turned analytics off, nothing is sent; another account signing in stays off until its own setting applies. The app no longer sends app-open events, which included the link the app was opened with, no longer loads feature flags at startup, and no longer reports navigation or layout state as settings. Screen events carry only the screen name and create no person profile, settings are re-sent at most once a day, and repeated source-control status failures are reported at most once a day.
- **Development and preview builds send no analytics** to the production project.
- **Crash reports leave out identifying details:** query strings and fragments are removed from every address, the address and path of any server other than happier.dev is removed (including self-hosted, local and LAN servers), absolute file paths are removed, and Machine, Session, Account and Server IDs are blanked. New-session error reports no longer attach the machine, folder or worktree.
- **Accurate privacy footer:** Settings now says that analytics and crash reports are anonymous and that either can be turned off there.
- **Updated privacy policy and terms:** the privacy policy now describes what Happier Cloud and the apps collect, including encrypted content, metadata, analytics, crash reports and push notifications.

### Self-hosting

- **Anonymous daily heartbeat:** a self-hosted server now sends one `instance_heartbeat` event to PostHog EU shortly after startup and then every 24 hours, from the process that runs background jobs. It contains a random instance ID, the server version and flavor, the database provider, and the operating system and architecture: no accounts, hostnames, URLs, IP addresses or content. It is on by default; set `HAPPIER_INSTANCE_PING=0` or `DO_NOT_TRACK=1` to turn it off. The server logs one startup line saying so. Local Stack development servers do not send it.
- **Web app analytics are yours to configure:** the web app image sends no analytics or error reports by default. Set `HAPPIER_WEBAPP_POSTHOG_KEY`, `HAPPIER_WEBAPP_POSTHOG_HOST`, `HAPPIER_WEBAPP_SENTRY_DSN` and `HAPPIER_WEBAPP_SENTRY_ENVIRONMENT` at container start to report to your own projects.
- **Retention now previews by default. Action required if you rely on retention deleting data:** `HAPPIER_SERVER_RETENTION__DRY_RUN` now defaults to `1`, so an enabled retention policy only reports what it would remove. To keep removing data, set `HAPPIER_SERVER_RETENTION__DRY_RUN=0`; session, message and subagent transcript rules also wait for `HAPPIER_SERVER_RETENTION__STARTS_AT`. Session retention now removes the server transcript of an idle session and keeps its entry instead of deleting the whole session, and pinned sessions are kept.
- **Voice access no longer depends on a separate entitlement:** a server with ElevenLabs configured issues voice sessions to every signed-in account, limited only by `VOICE_FREE_MINUTES_PER_MONTH` and `VOICE_FREE_SESSIONS_PER_MONTH` (unset means no limit). Set them to bound your ElevenLabs costs.
- **OAuth callback details stay out of logs:** server logs and error reports no longer record OAuth callback query strings.

### Updating and compatibility

- **Versions:** app 0.2.24; CLI, server and Stack 0.2.23.
- **Install the new native app on iOS and Android.** The runtime changes from `0.2.13-native` to `0.2.14-native`; an OTA update for the new runtime does not update older native builds.
- **Update the CLI and daemon on your machines** for the Antigravity, Claude, Codex, pool and recovery fixes and for Local history. Antigravity connected accounts need Antigravity CLI 1.5.16 or newer.
- **Self-hosters must apply the server migrations before running the new server.** Six additive migrations add new columns to accounts and sessions and one new table; existing rows are unchanged. Keep them if you roll the server back. Review the retention, voice and heartbeat notes above before upgrading.
- **Mixed versions:** an updated app works with an older server, including export. Local history asks you to update the daemon until the machine runs the new CLI, and choosing an account when continuing with another Agent needs the new CLI on that machine. Older apps keep working with the new server.

### App contributors

Thanks to Dax Liniere for choosing the account when continuing with another Agent, notification action settlement, sidebar tooltips, the Reset color action and the themed memory search loading label; and Eric Poulin for keeping transcript row sizes while hidden.

### CLI contributors

Thanks to Interfish for running Antigravity sessions on the `agy` CLI's ACP server; Aron Gates for discovering Claude models through a Claude Code gateway sign-in; Atul Tameshwari for submitting Claude terminal drafts that start with a number, with Takashi Saito and clemenssautter-ai; Dax Liniere for continuing with a chosen account, loading and resuming Codex conversations copied from another machine, resolving pasted Claude attachments, the missing-profile diagnostic, moving sessions without a conversation to another account and ending the credential refresh retry loop; and monikermissing for resuming large Claude transcripts and recovering terminal attachments after a daemon restart.

## Release 2026-11-25.1 - 2026-11-25

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Take a photo to attach to a session, keep drafts and folders in order, and see current account usage and reset countdowns. Fixes cover Claude model changes, permissions and duplicate messages; session recovery and stopping; file editing; and reading replies aloud. Android notification actions need the new app, server and CLI. Install the new native app for this release, including the iOS 16 and 17 startup fix." },
  "appStore": { "whatsNew": "Take a photo from the attachment menu in a new or existing session. Drafts show their own launch progress and explain save errors. Sessions started in a folder stay there, dragging preserves other groups, and imported conversations keep their original dates when the machine and server are updated. Account usage shows current readings and live reset countdowns. Permission buttons stay reachable on long requests, menus fit above the keyboard, and the new-session wizard scrolls clear of the composer. Claude keeps model changes, follows live permission changes and avoids duplicate or generated-context messages in the conversation. File editing keeps your keystrokes and shows saved content when you leave the editor. Markdown tables retain inline formatting and aligned columns, OpenCode groups consecutive thoughts, and reading replies aloud can begin after the first sentence. Your language choice survives restart and sync. This native update also fixes startup on iOS 16 and 17. Update the CLI and daemon on your machines for the Agent and recovery fixes." },
  "playStore": { "whatsNew": "Take photos to attach to sessions. Fixes improve drafts, folders, account usage countdowns, permission cards, file editing and read-aloud. Android permission and question notifications now show action buttons with the new app, server and CLI. Claude fixes cover model changes, permissions and duplicate messages. Install this native update; update your machines too." }
}
-->

Take a photo straight into a session, keep drafts and folders in order, and see current account usage with live reset countdowns. This release fixes Claude model changes, permissions and transcript duplication, makes session recovery and stopping more dependable, and improves file editing, tables and reading replies aloud.

### Starting and sending

- **Take a photo to attach:** the attachment menu on iOS and Android can open the camera in both new and existing sessions. If camera access is denied, the app explains what needs permission.
- **See each draft start:** a draft's own row shows its background launch progress and any launch failure, without moving its trailing controls while the launch settles.
- **Understand draft save errors:** open the Error badge to see whether the problem is local storage or encryption. The explanation stays open, follows the selected badge and updates when draft persistence changes.
- **Choose what Send does while the Agent works:** one setting chooses Steer, Queue or Interrupt, with the supported behavior applied to the current Agent. Clear composer is hidden when the session is inactive.
- **Keep the running Agent recognizable:** when you arm a different Agent for the next message, the picker still identifies the Agent running the current session.
- **Pending messages settle cleanly:** a locally sent message is reconciled with the conversation when its pending state clears, instead of lingering as an extra entry.

### Sessions and folders

- **New session in folder keeps its folder:** sessions started from a folder are filed into that folder when the machine and workspace match, including launches from saved drafts.
- **Reorder without disturbing other groups:** moving a session preserves ordering outside its group, pinned rows keep the right indentation, and a new drag refreshes its drop geometry.
- **Find and recognize your projects:** custom names and colors appear on project groups without a directory path, work with collapse and search, and session IDs are searchable. Visible rows refresh when their session details change.
- **Imported sessions keep their original dates:** importing a native conversation can preserve its original creation and update times instead of making old work look new. Update the CLI and server for this change.
- **See why an approved request failed:** approval details and Activity show the execution failure reason.
- **Agent-requested launches have an explicit limit:** an approval in the app cannot start a session requested by another Agent when it cannot apply that request's permission policy. It reports the failure; start the session manually instead.
- **Stop reaches the session runner:** stopping a session tracks the reported runner's exit, including Windows terminal attachments, rather than relying on a launcher process. Terminal hangup also retires the runner on supported platforms.
- **Reconnect and replay preserve the conversation:** completed streamed replies can be replayed after reconnect, and turns removed by rollback stay out of replay and fork context. A late completion from an older turn no longer replaces the session's latest turn.
- **Failed turns stay failed:** invalid diagnostic details no longer prevent the terminal failure state from being saved, and old failed turns are no longer replayed from quarantined records.

### Accounts and usage limits

- **Current usage and reset countdowns:** account screens and the composer use the current reading for the selected account. Rings show remaining capacity, reset labels count down while visible, and hovering a badge does not change its size.
- **Recover when quota returns:** Claude retains usage-window evidence through request failures, and recovery waits for the provider's reset evidence rather than guessing from a fallback time. Recovery keeps retrying while the turn or account-pool state catches up.
- **A selected reset can take effect immediately:** recovery can redeem a reset before the account inventory has finished loading. Automatic recovery checks for sessions using the same native provider are staggered instead of all starting together.
- **Clearer connected-account failures:** connection and OAuth errors explain network failures instead of only showing “Failed to fetch.” One-use authorization writes are not blindly replayed.

### Claude

- **Model changes stick:** a model selected after startup applies to Claude, and the chosen model is retained through local, offline and fast startup. It stays separate from reusable launch arguments, and model choices are published when the server connection attaches.
- **Live permission changes apply within the turn:** switching permission mode no longer lets an earlier prompt snapshot override your new choice.
- **Answer native questions and permissions reliably:** Claude's terminal reader recognizes scrolled prompts and question review screens that have no extra confirmation prose, and prefers a newer prompt over an older scrolled composer.
- **Cleaner conversations:** prompts sent through the terminal are matched before their echoes arrive, generated context stays out of user messages, and the coding instructions are appended once. Local sessions publish their identity when the native transcript appears, and Direct sessions are identified from startup.
- **Cleaner terminal output:** terminal character-set controls no longer appear as stray text, and the Python terminal relay honors the configured terminal name.

### Reading and editing

- **Tables keep their formatting:** inline links, code and emphasis render inside table cells, and streamed rows stay aligned to the same column grid.
- **Refresh the whole open file tree:** refreshing updates every expanded directory, including nested folders.
- **Saved files show the saved content:** leaving edit mode waits for the file refresh, so the viewer does not briefly show the old text. Typing and Escape inside the code editor stay with the editor instead of going to the session composer.
- **Read replies aloud sooner:** supported buffered speech providers can begin after the first sentence rather than waiting for the whole message to be synthesized. Stop also cancels an in-progress audio download.
- **Clearer tool entries:** Skill headers name the invoked skill, and consecutive OpenCode thoughts appear together in one Thinking entry. Root-session OpenCode V2 tool calls appear in the transcript.

### Phone and desktop

- **Android notifications show their actions:** permission and question requests use app-rendered action buttons when the new Android app, server and CLI are all installed. Devices without the new native support keep the existing notification delivery path.
- **Permission decisions stay reachable:** long request details scroll inside their card while approval controls remain available.
- **Menus fit where you open them:** native popovers account for an already-open keyboard; web popovers avoid clipping in nested dialogs and do not accidentally activate the row behind them.
- **More room around the composer:** the new-session wizard scrolls clear of the input, composer icons are centered, and sidebar and overlay-panel resize handles are easier to reach on web and desktop.
- **Your language choice survives restart and sync,** including accounts that use plaintext storage.
- **iOS 16 and 17 can start again:** the new native build includes the startup dependency fix.
- **Useful session diagnostics:** copied session debug information now includes the session name as well as its ID.

### CLI and self-hosting

- **Start-only titles stay start-only:** when an Agent may set only the initial session title, later title writes are refused. Manual renaming remains available, and ambiguous session-title requests retain their candidate session IDs in the error.
- **Share selected machine environment variables:** set `HAPPIER_SESSION_FORWARD_ENV` to a comma-separated list of names in the daemon's environment. New sessions inherit those values; explicit Profile and session values take precedence. Restart the daemon after changing its environment.
- **Reuse the machine's tool caches:** sessions inherit a configured Playwright browser cache, and tmux launches use the current cache environment. Claude also keeps the Linux user-session D-Bus address when supplied.
- **Linux sessions use systemd-owned scopes** when the user service manager is available, rather than moving themselves between control groups.
- **Herdr control works with Windows named pipes,** including case variations. Recorded Herdr panes can be stopped without first locating the Herdr executable. Windows CLI updates still require the manual update path.
- **Managed CLI installs are recognized through their home-bin shortcuts,** so update diagnostics report the installation that owns the running CLI.
- **Remote MCP connections can go direct:** ACP Agents that advertise HTTP or SSE support can connect directly to eligible managed endpoints. Endpoints with authentication, configured headers or environment, or credential/query/fragment-bearing URLs keep the stdio bridge; unsupported transports do too.
- **Temporary MCP configuration is removed on normal process exit.**
- **Clearer self-hosted diagnostics:** the server's version response includes its package version. Failed Account Settings refreshes back off instead of starting another refresh for every CLI operation, and session runners request updates for their own session to reduce unrelated event traffic.
- **Current OpenCode install instructions:** the website uses the `@opencode/cli` package name.

### Updating and compatibility

- **Versions:** app 0.2.23; CLI, server and Stack 0.2.22.
- **Install the new native app on iOS and Android.** The runtime changes from `0.2.12-native` to `0.2.13-native`; an OTA update for the new runtime does not update older native builds. The Android notification actions and iOS startup fix require the new native build.
- **Update the CLI and daemon on your machines** for the Agent, recovery, environment and runner fixes. Windows users must use the manual CLI update instructions.
- **Self-hosters must apply the server migration before running the new server.** It adds a push-token capability column with a default of false for existing devices. Android's updated action delivery needs the new native app, server and CLI together; an older participant uses the existing notification path. Keep the added column if rolling the server back.

### App contributors

Thanks to silas for filing new sessions into their folder; Dax Liniere for session dragging, account-aware usage display, imported session dates, connected-account error messages and OpenCode thought grouping; and Serge De Coster for starting read-aloud after the first sentence.

### CLI contributors

Thanks to Dax Liniere for Claude usage-window evidence, start-only title enforcement and staggering native-provider recovery checks; Denis Joubert for Windows Herdr named-pipe support; and sergedc for Claude model selection fixes.

## Release 2026-11-16.1 - 2026-11-16

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Start several sessions back to back without leaving New Session, keep typing after you send, and get browser notifications when an Agent finishes or needs you. Claude and Codex accounts can keep going on credits and extra usage, Claude history retention is now a setting, Markdown tables are readable on every screen, and long sessions load and update faster. Plus many fixes for Claude, Codex, OpenCode, session cleanup, the keyboard and self-hosting. Install the new app from the store to get this release." },
  "appStore": { "whatsNew": "Start several sessions back to back: send, stay on New Session and start the next one while the first spins up. Keep typing after you send, and swipe the composer to reuse earlier messages. Read Markdown tables comfortably, open them full screen and copy them as CSV. Claude and Codex accounts can keep going on credits and extra usage once included quota runs out, and Claude history retention is now a setting. Long sessions load and update faster. Plus fixes for Claude questions, Codex history and reviews, the keyboard, session deletion and Back." },
  "playStore": { "whatsNew": "Start sessions back to back, keep typing after you send and swipe through earlier messages. Swipe wide code, diffs and tables sideways, read tables full screen, and connect to self-hosted servers that use your own certificate authority. Accounts can keep going on credits, and long sessions are faster. Plus fixes for Back, the keyboard and session deletion." },
  "storyDeck": { "summary": "Start sessions back to back, type anywhere to write, browser and Windows notifications, readable tables, credits after included quota, and Claude history retention." }
}
-->

Start sessions back to back, type anywhere to write, and hear from your Agents in the browser and on Windows. Accounts keep going on credits once included quota runs out, long conversations are easier to read, and a long list of Claude, Codex and self-hosting fixes makes everyday work more dependable.

### Starting and sending

- **Start sessions back to back:** send from New Session and stay there to start the next one while the first spins up in the background. A "Session started · Open" notice takes you to it. Prefer to jump straight in? Pick that in Settings, or flip it for one message by holding Send, using the send menu or pressing Mod+Shift+Enter.
- **Keep typing after you send:** the composer can stay focused after sending, so you can follow up right away. Turn it on from the composer or your device settings; it is on by default with a hardware keyboard.
- **Reuse earlier messages:** on iOS and Android, swipe the composer to step through what you sent before.
- **No more empty drafts:** opening New Session and leaving without typing no longer saves a draft.
- **Type anywhere to write:** on web and desktop, start typing outside a text field and your keystrokes go straight into the session's composer, first character included. Shortcuts, editors and dialogs keep their keys, and you can turn it off in device settings.

### Notifications

- **Notifications in the browser:** get a system notification when a turn finishes or an Agent needs a permission or an answer. Turn on Device notifications to allow them; clicking one opens the session. Notifications keep working while Happier is visible in its own window, but hidden tabs pause.
- **Quieter when you are already looking:** web and desktop stay silent for the session you are viewing, and Silent and Off apply to your other sessions.
- **Click a Windows notification to open its session:** Happier comes to the front and opens the session the notification was about.

### Reading conversations

- **Readable Markdown tables:** tables wrap to fit the screen, open in a full-screen viewer with pinned headers, and copy as Markdown or CSV.
- **Open linked files anywhere:** files an Agent links to outside the workspace now open, including links to a specific line. Editing and Git actions still stay inside the workspace.
- **Smoother switching between long conversations:** revisiting a long session loads faster, and transcript navigation and message actions do less work up front.
- **Lighter tool groups and clearer themes:** tool groups use a lighter look by default (the card style is still in Settings), and prompts and secondary text stand out better in every theme.
- **Worktrees grouped by repository:** sessions in linked Git worktrees now sit under their repository in the session list.
- **Faster long sessions:** live updates are applied once per frame and long transcripts no longer slow down as they grow, especially on web.
- **Read replies aloud:** with Voice set up, any message has a Read aloud button. Speaking to your Agent takes over from a readout, and Stop stays reachable while you move around the app.
- **Subagents stay visible:** subagent progress and their nested tool updates keep showing through to the end.

### Sessions

- **Deleted sessions stay gone:** sessions that were deleted or that you can no longer access disappear from the app and no longer come back after a refresh.
- **Honest stop results:** stopping a session whose process is already gone only says "already stopped" once the server confirms it.
- **Right sender on every message:** messages sent by another Agent keep their sender through approvals, steering and edits to queued messages.
- **Steering wakes stopped sessions:** steering a stopped session starts it again, and queued work resumes on a machine that replaced the original one.
- **Clean account switches:** signing into another account on the same server clears the previous account's sessions, machines and organization data.
- **Long turns survive daemon updates:** a turn that is still running is no longer treated as idle when the daemon refreshes.
- **Permission answers are not lost:** if an answer can't be delivered, it is kept so you can retry instead of disappearing.
- **Session modes carry over:** continuing a session with another Agent no longer invents a mode you didn't choose.

### Phone and desktop

- **Swipe sideways on Android:** scroll wide code blocks, diffs and tables horizontally without the page scrolling instead.
- **Back closes dialogs first on Android,** and closing a dialog puts the composer back above the keyboard.
- **Steadier keyboard:** scrolling a multiline input no longer pops the keyboard back up, profile environment fields stay visible above it, and typing with a Japanese or Chinese keyboard on the web no longer makes the composer jump.
- **Menus and hints that fit:** long dropdowns use the full window height, keyboard hints only appear with a hardware keyboard, and question actions fit on narrow screens.
- **Clean desktop uninstall:** uninstalling the desktop app removes the CLI, background service and PATH entries it installed, and leaves anything you installed yourself. It warns you first, since stopping the service can interrupt running sessions.
- **Your own certificate authority on Android:** connect to self-hosted servers that use a certificate authority installed on your device, with full certificate and hostname checks.
- **Desktop pet stays out of the way:** it no longer keeps stealing focus, and Windows no longer tries unsupported taskbar badge commands.
- **The desktop app remembers where you left it:** window size and position are kept between launches on Windows and Linux.
- **Clearer usage rings:** choose which number sits in the centre of the usage ring, and selected options now show a visible dot in every theme.
- **Steadier session reordering:** dragging sessions to reorder them lands where the indicator shows.

### Claude

- **Choose how long Claude keeps local history:** set it once in Claude settings and every connected machine applies it, with a status for each machine. Your Happier transcripts are not affected.
- **API key helpers work for model discovery:** Claude models load when you use an `apiKeyHelper`, including gateway setups.
- **Answers that stick:** your answers to Claude's questions survive screen redraws and slow confirmations, and Japanese text, emoji and pasted tabs are read correctly in the terminal.
- **`/clear` no longer blocks the queue:** local Claude commands finish their turn so your queued messages go out, and prompts stay visible after you take over a session.

### Accounts and usage limits

- **Keep going on credits:** when included quota runs out, accounts can continue on Codex credits or Claude extra usage. Balances show on accounts and pools, and accounts with included quota or a free reset are still used first.
- **See your Claude plan:** Claude accounts show their subscription plan and whether it is active.
- **Account switching that recovers:** after a usage limit, switching to another account carries on through server hiccups and retries, and the Agent gets the "continue" prompt instead of sitting stuck. If the recovery stops, you get a Retry button.
- **Pick who handles Claude's usage-limit wait:** Claude account pools can use Claude's built-in wait or let Happier switch accounts, which is the default.
- **Quota stays visible:** the last known usage stays on screen when a background refresh fails.
- **Better accounts come back first:** when a higher-priority account in a pool has quota again, Happier switches back to it.
- **One subscription status everywhere:** the composer's usage badge and the account screen now show the same subscription status.

### Codex, OpenCode and other Agents

- **Codex history that holds up:** resume compressed Codex sessions, and keep text, images, audio, file references and tool records when history is reloaded.
- **Cleaner Codex reviews:** review findings come through intact and are no longer confused with quoted examples. Answered questions offer Dismiss instead of a Submit button that does nothing.
- **OpenCode installs and reconnects:** the current OpenCode CLI is installed and detected correctly, and a managed server is reused with its saved credentials and stays attached after a reset.
- **ACP Agents can work outside the repo:** Agents connected over ACP can read files outside the workspace as you, and write there after the usual permission prompt. They could already reach those files through their shell, so blocking them only caused failed tool calls.

### Reliability

- **No more forever-busy sessions:** an Agent that exits while its terminal stays open now shows as failed instead of looking busy forever.
- **Smoother daemon restarts:** the daemon stays ready while it restarts, waits properly between retries instead of waking constantly, and skips unchanged updates.
- **Your files are safe across updates:** settings, profiles and queued messages that an update cannot read are kept instead of discarded, and one rejected message no longer stops an offline replay.
- **Windows launches that just work:** tools such as Docker get the system variables they need, the runtime starts directly, and tmux commands no longer flash console windows.
- **Huge repositories no longer drop the connection:** Git status for a working tree with very large untracked output is trimmed instead of disconnecting the machine.
- **Logs stay small:** log files are capped by size, with an overall budget of 1 GiB per install, instead of growing for as long as the daemon runs.
- **Safer Windows updates:** updating the CLI from inside a Happier session on Windows is refused before anything is changed, so it can't stop the session running it. Process detection on Windows is faster and more reliable, and managed Agent installs keep working after they move into place.

### Self-hosting

- **Healthy servers stay healthy:** a slow database read no longer fails the server's health check, and PostgreSQL write conflicts retry with staggered delays (tune with `HAPPIER_DB_TX_MAX_RETRIES`).
- **Machines stay online:** machines no longer blink offline while their connection is replaced.
- **Dev-box image fix:** Pi and other managed Agent runtimes start correctly in the dev-box image.
- **Update your server first:** the new Claude usage-limit setting needs this server version, and downgrading the server afterwards resets that pool's settings to their defaults.
- **Retention cleanup that actually runs:** the 14-day subagent history cleanup now finds expired data without scanning every message.
- **Ready-made web app image:** `ghcr.io/happier-dev/webapp` serves the web app. Set `HAPPIER_WEBAPP_SERVER_URL` to point it at your server; no rebuild needed. API and worker can both run from the `relay-server` image.

### Smaller fixes

- **What's New shows every release,** including releases with the current heading format.
- **Unread stays visible** on sessions whose machine is offline, and the session navigator follows your theme.
- **File tabs load in full-screen sessions,** and shared-control notices name the right Agent.
- **Stable server web app:** the web app bundled with a stable self-hosted server uses the stable name and CLI instructions.

### Updating

- **Update your machines:** update the Happier CLI and daemon on each machine to get Claude retention, account recovery and the Agent fixes.
- **Get the new app from the store:** this release uses a new native app build on iOS and Android. Older app builds keep working but stay on the previous release.

### App contributors

Thanks to Interfish for browser notifications; Dax Liniere for dropdown menus; Wang Dong for input-method handling and session recovery; john-sickmeyer for Android profile editing; Hao for transcript file access; Zac Fias for What’s New; Lukiya for session deletion; Yash for Agent message attribution; Deff for Android certificate support; Dax Liniere for Windows notification clicks, type-anywhere, usage ring centres, window position memory, radio dots and session reordering; Hao for faster subagent updates; Serge De Coster for reading messages aloud; and saviour2048 for session modes on continuation.

### CLI and self-hosting contributors

Thanks to Anton Ermak for Claude model discovery with API key helpers; Takashi Saito for Unicode terminal input; OutmanSay for Claude prompts after takeover; bnschz for native Codex review findings; kairan for Codex history; RogueKostas for compressed Codex sessions; Denis Usanov and Jacob Lasky for OpenCode and service fixes; Søren Guldmund for daemon retry scheduling; Lukiya for Windows environment handling; Winter Snow for settings preservation and offline replay; Andrew for Claude command completion; Wang Dong for terminal Agent exit handling; no-hup for metadata traffic reductions; Aron Gates for PostgreSQL transaction retries; hubikj for stable server web builds; Vitaly Polonetsky for dev-box runtime support; Raazi Faisal for Windows process discovery and provider version caching; Shawn for relocatable Windows managed installs; Wang Dong for keeping active turns across daemon refreshes; and Dax Liniere for session idle detection.

## Release 2026-11-02.1 - 2026-11-02

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Answer Agent questions and permission requests from notifications, quote selected chat text, choose how to send your next message, and organize sessions with synced colors. Custom themes sync across devices. Session reconnects, queued messages, updates and voice handoffs are more dependable. Install the new native app for this release." },
  "appStore": { "whatsNew": "Answer Agent questions and permission requests from notifications. Quote selected chat text and choose whether to queue, steer or interrupt when the Agent supports it. Give sessions colors that sync across devices, and sync your custom theme library while keeping each device's appearance choice. Optional system navigation on iOS and better foldable layouts make more room for your sessions. Fixes improve reconnects, older transcript loading, session deletion, update progress and voice handoffs. Install this native update to receive the refreshed runtime." },
  "playStore": { "whatsNew": "Answer Agent questions and permission requests from notifications, including while the app is in the background. Quote selected chat text, choose how to send a message, and sync session colors and custom themes. Better foldable layouts, reconnects, transcript scrolling and update progress. Install this native update for the refreshed runtime." }
}
-->

This release ships everything listed under release 2026-11-01.1 below, which had not reached production yet, plus these fixes:

- CLI 0.2.20 ships the corrected Linux terminal support: the packaged CLI now includes the terminal (PTY) module that matches each Linux platform (x64 and arm64).
- Server and stack 0.2.20 ship together with CLI 0.2.20.
- The app ships as 0.2.21.

## Release 2026-11-01.1 - 2026-11-01

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Answer Agent questions and permission requests from notifications, quote selected chat text, choose how to send your next message, and organize sessions with synced colors. Custom themes sync across devices. Session reconnects, queued messages, updates and voice handoffs are more dependable. Install the new native app for this release." },
  "appStore": { "whatsNew": "Answer Agent questions and permission requests from notifications. Quote selected chat text and choose whether to queue, steer or interrupt when the Agent supports it. Give sessions colors that sync across devices, and sync your custom theme library while keeping each device's appearance choice. Optional system navigation on iOS and better foldable layouts make more room for your sessions. Fixes improve reconnects, older transcript loading, session deletion, update progress and voice handoffs. Install this native update to receive the refreshed runtime." },
  "playStore": { "whatsNew": "Answer Agent questions and permission requests from notifications, including while the app is in the background. Quote selected chat text, choose how to send a message, and sync session colors and custom themes. Better foldable layouts, reconnects, transcript scrolling and update progress. Install this native update for the refreshed runtime." }
}
-->

This release makes it easier to keep work moving from your phone, browser or desktop: answer requests from notifications, quote part of a conversation, choose how your next message reaches the Agent, and recognize sessions by color. It also adds more control over Claude sessions, improves recovery when accounts hit usage limits, and makes Windows background services easier to install and update.

### Chat and session organization

- **Answer questions and permission requests from notifications** on iOS and Android, including supported background actions. Requests that need more detail take you into the app to review them.
- **Quote selected text from a conversation** into your next message on web and native apps.
- **Choose how to send your next message:** queue it, steer the current turn or interrupt, according to the Agent's supported modes. Open the send menu with a long press or right click.
- **Give sessions a color** from the session menu, including a custom color. Colors sync across your devices when the relay supports session appearances.
- **Sync your custom theme library across devices.** Each device keeps its own choice of light and dark theme.
- Pin sessions and copy their session id from the session actions. Deleting an archived session uses a clearer confirmation; deleting a running session offers an explicit stop-and-delete action.
- Once a new session has been accepted, its composer and attachments stop accepting edits while it starts. You can still choose to start another session.
- Keep your model choice when switching Agents. Profiles respect the Agents they allow and apply their default Agent when starting a session.
- Automations, delegated subagent runs, connected services and quotas, attachment uploads, and the embedded terminal no longer require the Experiments switch. Availability still follows your server's enabled features and the Agent's capabilities.

### Staying connected and reading conversations

- Session lists catch up after a reconnect or return to the foreground. An explicit retry can resume a connection that was waiting to retry automatically.
- Reconnecting keeps a useful failure state visible until recovery succeeds.
- **Recover a stalled embedded terminal with Retry** without restarting the terminal session. Hidden terminal panels pause output reads and reconnect to the existing terminal when reopened.
- Older conversations fill the initial web transcript more reliably, and loading earlier messages preserves the scroll position.
- Tool-result previews load when opened; images keep their surrounding tool context.
- Native subagent handback messages appear with the Agent's activity instead of looking like messages you sent.
- Activity acknowledgements survive navigation, and failed dismiss actions remain visible for retry.
- New-session guidance on native devices covers the composer correctly and dismisses reliably. Profile environment editors avoid repeated update loops.

### Phone, desktop and voice

- iOS can use optional system tab navigation. Layouts account for foldable window divisions and safe areas.
- The desktop app remembers its macOS window frame. Windows users can choose a native title bar, with compact window controls available in the app chrome.
- Update progress survives refreshing the page. A cached release no longer makes an older running version look current, and manual update instructions are available when remote updating is unavailable.
- Choose which session's diagnostics to include in a bug report, with machine and CLI details. Crash diagnostics can be retained and exported, and notification delivery can be tested from troubleshooting settings.
- Browser voice recording handles supported recorder formats more reliably. Voice handoffs clear their pending state when acknowledged, and messages from another participant are kept out of spoken replies.
- Local voice model-pack verification can use native file hashing outside the JavaScript thread, with a fallback for older native builds.

### App compatibility

- **Install the new native app.** The native runtime changes from `0.2.9-native` to `0.2.11-native`; an OTA update for the new runtime does not update older native builds. This release includes native notification work, iOS scene support and updated native dependencies.
- **Self-hosted session colors require the updated relay.** Older relays keep existing session behavior but cannot save the new colors.
- Custom theme libraries sync with updated clients; older clients keep their previous local theme behavior. Preserve local theme backups when downgrading.

### App contributors

Thanks to Zac Fias for Android notification actions; Dan Ljungström for native file hashing, attachment handling and subagent handback display; Wang Dong for session deletion and transcript scrolling; kunde21 for profile Agent choices; Dax Liniere for new-session composer fixes; kaestnerheisser207-web for native getting-started guidance; and xx-Sk8-xx for documentation updates.
### CLI and Agents

#### Claude sessions

- **Choose where to answer Claude questions and permission requests:** in Happier, in the terminal, or in either place. Terminal questions support choosing and editing answers, and permission prompts show the command or read scope being requested.
- Confirm the Claude model and effort used by the session. An explicit default-effort choice takes precedence over a previously saved native choice.
- Optionally release an idle remote Claude process and resume it on the next prompt. Sessions using checkpointing keep the process alive.
- Queued messages track when Claude actually consumes them, and pending messages are republished after the connection returns.
- Claude stays busy while its reply or queued input is still in progress, including turns started from the native terminal.

#### Accounts and recovery

- Connected-service recovery can switch to a healthier account as quota changes during a session, preserving the selected account context and respecting provider retry delays.
- Account recovery waits for evidence from the Agent before reporting success. Native usage-limit waits and transient failures in delegated runs can recover within the run's existing lifetime.
- Starting a new session with a disabled Agent gives a clear refusal; existing live sessions can still be adopted.
- A missing Codex installation or an exhausted context window produces a failed turn instead of leaving the session apparently idle.
- Codex reviews preserve their read-only and workspace permission restrictions when using native configuration profiles.

#### Agent history and controls

- Codex reasoning summaries are readable in the transcript, with a preference to enable, disable or follow the default behavior across its supported connections.
- Codex's app-server connection recovers through its WebSocket proxy. Direct history includes web searches and omits internal review sessions.
- Claude Direct session listings reuse known titles while loading more history. Codex listings continue beyond the native response's first result budget.
- FX follows its current automatic-mode and model choices, without counting managed connection metadata as extra usage.
- OpenCode's managed server exits after its last tracked client closes.
- Session titles survive switching Agents. Automatic title generation starts with the session rather than being repeated on later turns.
- Direct-session workspace recovery uses the receiving machine's paths. Reusing a tmux window targets the correct isolated tmux server and session.

#### Commands, startup and background services

- Send display-only messages with `happier session send --kind notice` or `--no-deliver`, with an optional `--from` label. Text after `--` is treated as message text, even when it resembles a CLI flag.
- Live session configuration changes update the session's published configuration, so other clients can see the selected value.
- MCP selection accepts its supported optional fields and reports unsupported ones clearly.
- Cancelling startup stops unfinished background initialization. A failed SDK import can be retried, and unused schema and Agent modules load when needed.
- **Windows background services use the bundled native launcher.** Installation checks that it is available before stopping or replacing an existing service; legacy scheduled tasks can be discovered and reinstalled. Background commands avoid opening extra console windows.
- Service definitions preserve their environment and paths on Windows, macOS and Linux. A stale inherited systemd path no longer triggers a false service-drift report.

#### CLI compatibility

Update the machine's CLI and daemon to use the new Claude response-location controls, account recovery and Windows service behavior. Existing sessions on older daemons keep their previous behavior. Keep the previous CLI and service definition available when testing an upgrade or rollback, and verify resume and queued-message continuity before replacing a long-running installation.

#### CLI contributors

Thanks to Zac Fias for the Windows native service launcher; Dan Ljungström for idle Claude process control and startup fixes; Wang Dong for disabled-Agent handling, missing-Codex failures and session recovery; KolorYan for Direct session listings; Interfish for Codex web-search history; Jacob Lasky for acknowledgement timeout handling; and Mani Japra for session stall detection and tmux recovery.
### Self-hosting and relay

- **Session colors sync through the relay** while keeping their contents in the account's existing plain or encrypted format. Each account has its own appearance for a session.
- API responses can use the client's negotiated Brotli or gzip compression. Live update streams remain uncompressed by this API middleware.
- Session heartbeats waiting for a database write retain their observed time. Loading the tail of a turn uses indexed pages instead of scanning its full history.
- Switching Agents clears a stale failed status from the current session view while keeping historical turn records.
- Requests that delete a resource can omit a JSON body. Removing a push token no longer repeats the unregister operation indefinitely.
- Container images move from Node.js 22 to Node.js 24. Published server binaries and the server runner remain available for their supported deployment paths.

### Relay migration and rollback

- **Apply the new `20261026150000_add_session_appearance` migration when upgrading the relay.** PostgreSQL, MySQL and SQLite each gain an additive `SessionAppearance` table, its indexes and account/session foreign keys. Back up the retained database before upgrading; do not recreate it.
- Older clients continue using their existing organization snapshot fields. New clients on older relays keep existing session behavior, but saving a session color requires the new relay and reports a failure on an older one.
- Keep the added table if rolling the executable back. This migration does not rewrite session content or provide a destructive down migration; older executables do not use the new appearance records.
- The migration and negotiated API additions do not call for upgrading all clients together. Verify the relay upgrade, database contract and old/new client combinations before promoting the release.

Thanks to Dan Ljungström for accepting bodiless JSON delete requests.
### Stack tools

- Self-hosted relay services check their runtime and launcher before replacing a running service. Restarting a service keeps the selected service-definition path and home directory.
- Windows stack and service commands avoid opening extra console windows, including when starting the self-hosted relay.
- Dependency refreshes recognize patch-only changes. When a dependency patch cannot be reapplied, the refresh path can restore pristine dependencies and reapply the patch instead of repeatedly failing against a partially patched tree.

Thanks to Zac Fias for the Windows service-launcher work shared by the CLI and stack tools.

## Release 2026-10-22.1 - 2026-10-22

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Happier 0.2.17 adds Antigravity and CodeBuddy Code Agents, automatic Claude resume after usage limits, existing-state session handoff, chat code wrapping and haptics. Local voice, model pack downloads, session archiving and Claude background-task reliability are much improved. Update the native app for the refreshed runtime." },
  "appStore": { "whatsNew": "Add Antigravity accounts and CodeBuddy Code as Agents. Claude sessions resume automatically after a usage limit resets. Continue a session from existing native state when handing it to another computer. Wrap long lines in chat code blocks, choose where unread replies appear while background work continues, and enable optional haptics for reordering. Local voice is more dependable: model packs download faster with progress and cancel, hands-free speech ends cleanly, and spoken replies are more accurate. Archiving sessions, session lists and Claude background agents are more reliable." },
  "playStore": { "whatsNew": "New Antigravity and CodeBuddy Code Agents. Claude sessions resume after usage limits reset. Wrap long chat code lines and enable optional haptics. Local voice model packs download faster with progress and cancel. Fixes Android Sherpa speech, the splash logo, navigation-bar overlap and long-press reordering. Update the native app." },
  "storyDeck": { "summary": "Antigravity and CodeBuddy Agents, automatic Claude resume after usage limits, wrapped chat code, and far more dependable local voice." }
}
-->

Happier 0.2.17 adds Antigravity and CodeBuddy Code, automatic Claude resume after usage limits, handoff from existing native session state, wrapped chat code and optional haptics. It also makes local voice, session archiving and Claude background work much more dependable, and gives self-hosters OIDC token exchange, AWS web-identity storage credentials, JSON logs and a stricter proxy-trust setting.

### New Agents and accounts

- **CodeBuddy Code** is available as a catalog-defined Agent, with read-only mode enforced through its own permission mode.
- **Antigravity** accounts can be connected and used for sessions, including the session modes the Agent advertises. Native provider sign-in choices are kept when you start, resume or hand off a session.
- Catalog-defined Agents now receive the Happier session id, and custom Agent sessions can be resumed from the app.
- MiniMax defaults to Flash, and models discovered for your account are kept.
- OpenCode tool names stay within the 64-character model limit, and OpenCode scripting discovery gives clearer diagnostics.
- Pi sessions show turns started by the provider and prompts injected by extensions.

### Usage limits and recovery

- Claude turns **resume automatically after a usage limit resets**, keeping the native provider identity.
- Connected-service recovery keeps the selected account, restores your healthy primary account after an automatic quota fallback, and records why an account switch happened.
- Recovery credit facts are shown with unavailable actions disabled, and quota refreshes survive navigation.

### Handoff

- A session can be handed to another computer **using the state that already exists there**, instead of always copying it. Happier checks that the destination supports this before stopping the source, and shows the real error in the picker when it cannot.

### Chat and sessions

- **Wrap long lines in chat code**, per block or as a preference, including nested code.
- Choose where unread replies appear while a session's background work continues; replies and pending requests stay ahead of background activity.
- Optional **haptic feedback** (device-local setting) for reordering lists, sessions and todos.
- Archiving is more reliable: you see an archiving state, sessions whose runner is gone can still be archived, archives survive server discovery, and the confirmation setting is honored.
- Session lists bring a row online when its runtime reattaches, remove rows that are no longer present, and show when a pinned session is not live.
- Native approval and mode choices are shown correctly in the permission picker.
- Messages starting with `!` reach Claude Code's bash mode.
- Smoother typing in the composer, steadier transcript scrolling and lazier loading of unused modules.

### Claude background work

- Agents waiting on their own background work stay active, and stopped, failed or orphaned background tasks settle instead of hanging.
- Stopping a session waits for the Claude process to exit, and a retry loop ends when the runner is terminated.
- Restarting a runner that has background agents now asks first, one confirmation at a time.
- A pending-queue deadlock that could leave queued messages undelivered is fixed.

### Voice

- Local voice model packs download in parallel with progress, can be cancelled with partial files discarded, and resume safely; Android no longer runs out of memory or hits 404s.
- Hands-free speech recognition stops on trailing silence, Gemini transcription is more reliable, and Android Sherpa recognition is repaired.
- Spoken replies include the final answer, never read unterminated code, keep links and inline code readable, and can be stopped.

### Desktop, installers and platforms

- Linux downloads offer package formats and compatible builds, and the desktop app starts correctly on NVIDIA Wayland.
- Windows installation retries GitHub requests without a rejected token, supports PowerShell 5.1, and keeps the service wrapper running; service discovery lists only Happier's scheduled-task folder.
- Bundled desktop sign-in returns to the app correctly.
- Android: no square behind the splash logo, the new-session composer clears the navigation bar, headers stay tappable during long-press drag, text selection no longer fights scrolling, and native libraries meet the 16 KB page requirement.
- The web scrollbar is visible at rest.

### Security

- Server dependencies are updated to patched versions, including Fastify, socket.io components, `ws` and Zod.
- Forwarded client addresses are trusted only from proxies you list (see operator notes).

### For self-hosters and operators

- `HAPPIER_SERVER_TRUST_PROXY` now takes a comma-separated list of proxy addresses, CIDRs or `loopback`, `linklocal`, `uniquelocal`.
- OIDC providers can exchange an access token for a Happier token without a browser at `POST /v1/auth/external/:provider/token-exchange`, once `tokenExchange.allowedClientIds` is configured. Provider config can read its client secret from a named environment variable with `clientSecretEnv`.
- The S3 files backend supports AWS web-identity credentials (IRSA) when no static keys are set.
- `HAPPIER_SERVER_LOG_FORMAT=json` emits newline-delimited JSON logs.
- Kubernetes examples are corrected.
- New opt-in `happier daemon restart-session-runners --on-update on` restarts stale session runners after a CLI update.

### Compatibility and operator notes

- **Action required if you set `HAPPIER_SERVER_TRUST_PROXY` to a number (for example `1`):** the server now refuses to start. Replace it with the proxy address form, such as `10.0.0.0/8` or `loopback`.
- **Database:** the server adds a migration with two additive columns for pairing and credential support. It runs automatically; older clients are unaffected.
- **Native app:** the app runtime moves from `0.2.8-native` to `0.2.9-native` (Unistyles and Nitro upgrades). Install the new native app to receive this release; an OTA update does not reach older native builds.
- **Update the machine's CLI and daemon** to use Antigravity, handoff from existing state and automatic Claude resume. Older daemons keep their previous behavior.

### Thank you

- [@danljungstrom](https://github.com/danljungstrom) for local voice and model packs, session archiving, Claude background-task and runner-termination reliability, Android fixes and Windows installer retries across many pull requests.
- [@wangdong233](https://github.com/wangdong233) for the pending-queue wake fix, UTF-8 daemon process scans and WebKit header dragging in [#658](https://github.com/happier-dev/happier/pull/658), [#643](https://github.com/happier-dev/happier/pull/643) and [#592](https://github.com/happier-dev/happier/pull/592).
- [@aron-muon](https://github.com/aron-muon) for OIDC token exchange, client-secret env vars, AWS web identity, JSON logs and proxy trust in [#573](https://github.com/happier-dev/happier/pull/573), [#567](https://github.com/happier-dev/happier/pull/567), [#571](https://github.com/happier-dev/happier/pull/571), [#569](https://github.com/happier-dev/happier/pull/569) and [#576](https://github.com/happier-dev/happier/pull/576).
- [@duanwei99](https://github.com/duanwei99) for CodeBuddy Code in [#507](https://github.com/happier-dev/happier/pull/507), and [@sergedc](https://github.com/sergedc) for Claude auto-resume after usage limits in [#513](https://github.com/happier-dev/happier/pull/513).
- [@ravensorb](https://github.com/ravensorb) for catalog Agent session ids in [#631](https://github.com/happier-dev/happier/pull/631) and Windows scheduled-task discovery in [#543](https://github.com/happier-dev/happier/pull/543); [@Kunde21](https://github.com/Kunde21) for Pi provider-initiated turns in [#587](https://github.com/happier-dev/happier/pull/587); [@DiezelPush](https://github.com/DiezelPush) for OpenCode tool names and prompt-loop backoff in [#551](https://github.com/happier-dev/happier/pull/551) and [#556](https://github.com/happier-dev/happier/pull/556).
- [@octo-patch](https://github.com/octo-patch) for MiniMax Flash in [#625](https://github.com/happier-dev/happier/pull/625); [@johannes-wirtz](https://github.com/johannes-wirtz) for Claude bash-mode messages in [#580](https://github.com/happier-dev/happier/pull/580); [@Jacob-Lasky](https://github.com/Jacob-Lasky) for NVIDIA Wayland in [#585](https://github.com/happier-dev/happier/pull/585); [@galinilin](https://github.com/galinilin) for Windows PowerShell 5.1 in [#549](https://github.com/happier-dev/happier/pull/549); Mani Japra for desktop OAuth return in [#564](https://github.com/happier-dev/happier/pull/564).

## Release 2026-10-09.1 - 2026-10-09

<!-- happier-release-note-projections:v1
{
  "expo": { "message": "Remote machine setup over SSH now works on a fresh machine that is not yet signed in. Fix connections to stable OpenCode servers. Claude permission changes apply during running sessions, and delivered cross-session messages are visible." },
  "appStore": { "whatsNew": "Remote machine setup over SSH now works on a fresh machine that is not yet signed in. Fix connections to stable OpenCode servers. Claude permission changes apply during running sessions, and delivered cross-session messages are visible." },
  "playStore": { "whatsNew": "Remote machine setup over SSH now works on a fresh machine that is not yet signed in. Fix connections to stable OpenCode servers. Claude permission changes apply during running sessions, and delivered cross-session messages are visible." }
}
-->

### Reliability

- Remote machine setup over SSH now works on a fresh machine that is not yet signed in.
- Fix connections to stable OpenCode servers.
- Claude permission changes apply during running sessions, and delivered cross-session messages are visible.

## Release 2026-10-07.1 - 2026-10-07

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Happier 0.2.16 adds Herdr terminal sessions, commands and skills before you start a session, a choice of composer usage gauges, and account pools that prefer expiring allowances. You can customize the Happier-mark and H loading indicators, clear due reminders on open, mute phone alerts while using a computer, and stop a direct-session import. Android gains video preview and Save as, Open with and Share with the updated native app. Intel Mac and Windows installation fixes are included."
  },
  "appStore": {
    "whatsNew": "Choose native commands and skills before starting a supported session. Pick the usage windows you want beside the composer and add your pinned account meters. Customize the new Happier-mark and H loading indicators with style, speed and pause controls. Due reminders clear when you open their sessions, and an optional setting silences phone alerts while you work in Happier on a computer. Follow import progress and stop an import you no longer need. Supported Herdr sessions let you follow terminal work from your phone. Queued messages and login links are more dependable."
  },
  "playStore": {
    "whatsNew": "Preview videos in session files. Save downloads where you choose, open them in another app, or share them with Android's native menus. Choose composer usage gauges and native commands or skills before starting supported sessions. Customize Happier-mark and H loading indicators. Clear due reminders on open, stop a session import, and optionally mute phone alerts while working on a computer. Update the native app for the new Android file actions."
  }
}
-->

Happier 0.2.16 brings Herdr terminal sessions to Happier, native commands and skills before a session starts, more control over account-usage gauges, and pools that prefer expiring allowances. It also adds Android video and file actions, refreshed desktop setup, customizable loading indicators, and quieter phone notifications while you work on a computer.

### Work in Herdr and follow along in Happier

Herdr is now a terminal host for Happier on macOS and Linux. Start a supported session in a Herdr pane and follow the same conversation from the Happier desktop, browser or mobile app.

- Run `happier herdr` to open Herdr, then start your Agent there, for example with `happier codex`. If you are already in Herdr, use its existing pane instead of opening a nested client.
- For sessions started from the app, choose **Settings → Session → Terminal host for new sessions → Herdr**. You can override that choice for an individual computer.
- Supported shared-control Codex and OpenCode sessions let you send messages and answer approvals from Happier while their native terminal is open. Other, exclusive-control sessions queue app messages until the terminal turn can safely hand control back.
- Use `happier attach <session-id>` on the session's computer to return to its terminal. **Detach terminal** closes a terminal managed by Happier without ending a shared-control session; an independently opened attach client must be closed in its own terminal.
- Use `happier resume <session-id>` to reopen a saved Herdr pane after the session has stopped or Herdr has restarted. Keep the original Happier command, account and relay available; if the original custom Herdr server cannot be found, reopen that server before retrying.

Herdr requires a **stable version 0.9.2 or newer**, for both the installed executable and running server, plus the updated Happier CLI and app. It is not a native Windows terminal host. Headless Agents stay headless; choosing Herdr does not add a terminal UI to an Agent that has none. Choosing a host affects new sessions, not those already running.

### Native commands and skills before you start

- Type `/` or `$` in a new-session composer to discover commands or skills offered by the selected Agent, computer, project and connected account, where supported.
- Your local suggestions stay available while native suggestions load, so you can keep composing.
- Selecting a native skill uses that Agent's skill directly without adding a copy to your Happier library.
- OpenCode native commands keep their arguments and supported attachments when sent from Happier.

Discovery requires the Agent and its login to be ready on the computer; it does not install the Agent or open a login browser. Older daemons keep local suggestions.

### See the account usage that matters to you

- Choose which usage windows appear beside the composer in **Settings → Connected services → Provider usage → Gauge windows**. Show several available windows together, or keep the default **Most constrained** gauge.
- Pin account meters to add them beside the session's gauges as well as in account summaries.
- Read labeled context and account-usage rings, including Claude's five-hour and weekly allowances when reported. Ring numbers show what is left; details show usage and reset information.
- Show or hide usage gauges and their labels from either Connected services or Session's provider-usage settings.
- Empty quota placeholders no longer look like measured capacity. Reported windows without a percentage remain in details when they contain useful information.
- Claude usage details keep the separate allowances reported by Claude instead of losing them when a limit is reached or a usage check fails.

Usage depends on what the Agent or connected service reports and on your server enabling usage visibility. Pooled sessions show only the pool's selected allowances; a missing window does not turn into a gauge for a different period.

### Prefer allowances that expire sooner

- Choose **Expiring quota first** for an account pool to prefer usable allowances whose reset or non-renewing subscription end is sooner, while respecting the pool's low-quota threshold.
- New pools use this strategy on supporting servers; existing saved strategy choices stay unchanged.
- The pool chooses when a switch is needed rather than scheduling extra account swaps or restarting the Agent just because a date is approaching.

The option requires an updated server with account pools enabled and an updated daemon. Missing or stale expiry information does not make an account look more urgent.

### Android videos and file actions

- Preview supported session videos in the file view, with playback controls, seeking and fullscreen. Codec support depends on your device; the file downloads before playback starts.
- Use **Save as…** to choose where Android keeps a downloaded file, including downloads started from the file tree.
- Use **Open with…** to choose another installed app for a session file.
- Use **Share…** to send a downloaded file through Android's share menu.
- Cancel a transfer while it downloads, or use the system dialog's cancel control after a save picker, chooser or share sheet opens. Canceling Save as leaves no saved file.
- If a save fails, Happier tries to remove the incomplete document; if Android's document provider refuses, the error tells you which document needs removing.

Opening and sharing use a cached copy, not a permanent saved download. Use **Save as…** to keep a file. These Android actions require the updated native app, not just an over-the-air update.

### A clearer desktop setup and menu bar

- Guided setup shows what this computer needs to connect and lets you continue after navigating away or changing the chosen CLI.
- See this computer's connections and start, restart or stop Happier-managed background services from the desktop's connection controls and tray/menu bar.
- Choose whether background services start at login or only when needed. With login startup enabled, quitting the window can leave Happier in the menu bar and keep your sessions available.
- Choose **Stop background services and quit** when you want them stopped; Happier asks before ending sessions it can see, or when it cannot tell whether work is still running.
- Removing a relay explains what will happen to this computer and its sessions before you confirm. Services you set up independently are left alone.

### Your loading indicators, reminders and notifications

- Choose dot-based **Happier-mark** or **H** loading styles with live previews in **Settings → Appearance → Loading Indicator**, or keep **Classic Ring**.
- Adjust loading-indicator speed and the pause between loops. Controls that do not apply to a style are disabled, and indicators respect Reduce Motion.
- Opening a session clears its due reminder by default, without clearing future reminders. Turn off **Settings → Session → Clear reminders on open** to handle reminders manually.
- Enable the notification setting to mute phone pushes while Happier is focused on a computer. Phone delivery continues when computer focus cannot be established.
- Terminal setup, login and installers now show an animated Braille planet and clearer step-by-step progress.

### Control sessions without losing your place

- Follow a direct-session import's progress and use **Stop** if you no longer want it to continue. History already imported remains available; the UI shows when cancellation or an import failure occurs.
- Use session handoff to continue in a different working directory on the same computer, keeping the session and conversation. Choose the current computer and a different destination directory; this requires an updated daemon. File transfer defaults off.
- Agents with native goal support can recover a blocked goal through Happier tools by reading, clearing and replacing it. If clearing requires your approval, they wait for your decision.
- Use **Steer now** to deliver a queued message without interrupting the Agent, including while it is idle. If steering becomes unavailable before submission, the message waits for the next safe input; **Send now** keeps its interrupting behavior.
- Model, permission-mode and reasoning controls reflect what the Agent is actually using rather than treating a requested change as already applied.
- Happier now recognizes Claude Sonnet 5.5 in the model picker, with model-specific context and reasoning-effort controls. Availability still depends on your connected account.
- OpenCode V2 can apply idle model, reasoning and agent-mode changes without another prompt, including before opening its terminal. V1 keeps those changes for the next prompt sent through Happier.
- CLI scripts can choose a message reference with `happier session send <session-id> "ping" --local-id board-wake-42 --json`, making it easier to find that send in history and correlate retries. Use a nonblank value that does not start with `-` or the reserved `agent-transition:` prefix.
- Codex connected accounts retain native hooks and their enabled or disabled choices. Previously trusted unchanged hooks remain usable, while edited hooks still require Codex's trust checks.
- Linked or copied connected-account configuration now includes Claude's user-level `CLAUDE.md` and Codex's installed plugins. Isolated configuration stays isolated.
- On managed Codex installations that reject Auto approval settings, Happier can fall back to asking you for review without relaxing the workspace sandbox. Auto review is unavailable on that path; if Codex also rejects manual review, the policy error is shown.

### Reliability fixes you will notice

- Intel Macs could fail to install because the signature-checking download supported only Apple Silicon. The macOS installer now uses a build that supports both architectures.
- Intel desktop setup could receive an Apple Silicon setup helper. Intel bundles now include the Intel helper.
- Windows installation could stop while checking temporary files or an empty background-service list. Those cases now complete without being treated as errors.
- On Windows PowerShell 5.1, an installer command could lose its exit result after redirected output completed. Installation now reports the command's actual result rather than a misleading cleanup failure.
- Windows user-mode background services now register for the signed-in user without asking for a password or administrator access.
- Windows installation could fail when moving the CLI into place, particularly from temporary paths containing spaces. The installer can now finish that step with the compiled CLI.
- A queued message could leave an idle Agent waiting even though the message was ready. It now wakes the Agent without depending on a later connection update.
- Reconnecting no longer brings already-delivered messages back into the pending list.
- ACP sign-in could lose browser links printed near the end of login. Those links and login output now remain visible through completion.
- Permission prompts no longer remain waiting after the Agent accepts your answer.
- OpenCode resume can recover completed terminal messages missing from Happier without duplicating messages already shown. If older history cannot be matched safely, an incomplete-history notice explains the limitation.
- Codex handoff keeps the earlier history needed to continue the transferred conversation and reports conflicts instead of overwriting a different conversation.
- Resumed sessions keep their selected startup model, reasoning and permission choices before the first new message.
- Desktop pairing links now open the intended pairing screen, including links received during startup.
- File links work in the packaged desktop app and keep the correct screen when navigating back through history.
- Windows desktop setup can launch its setup helper; titlebar double-click and header buttons work again.
- Tray menu actions no longer crash the desktop app on an invalid icon.
- CLI updates keep the chosen Happier home and relay instead of restarting a different installation's service.
- Pi installations in vendor locations are detected; a missing Pi CLI produces an actionable message.
- CLI login status and repair messages check the selected relay profile instead of showing another profile's sign-in status.
- Detached tmux sessions keep their configured size, and newly started Zellij servers keep the launch environment needed by the session.
- Canceled downloads remain canceled rather than becoming generic failures; failed exports clean up temporary files where the platform allows it.
- On iOS, files shared out of Happier are cleaned up after the share finishes instead of accumulating unnecessarily.
- Text in AI option pills can be selected and copied on web and desktop instead of needing to be retyped.
- Settings cards adapt their columns to the space available.
- Modal lists keep their content height instead of collapsing inside a card.
- Pet tiles stay inside narrow panes.
- The desktop **Updates** button now sits next to back and forward navigation.
- When you choose another Agent to continue a session, the composer shows that Agent's requested account defaults and permission choices, and its model picker uses the configured connected account. The running Agent's model, mode, configuration and MCP controls are hidden while the switch is selected.
- With permission changes set to apply on the next prompt, continuing with another Agent carries the permission choice selected for that message. If an older daemon lacks support, or support cannot be confirmed, your draft and selected Agent stay available. A newer permission choice remains pending for a later prompt.
- Messages sent with attachments to a replacement Agent retain that Agent's selected reasoning settings.
- Claude terminal sessions now wait for a slow prompt paste to finish before submitting it, and stop waiting once the prompt is accepted, its queued message is canceled, or the session stops. An accepted prompt stays successful even if Happier cannot read the terminal to check the paste.
- Linux Agent launches respect an inherited lower scheduling priority, avoiding launch failures when Happier cannot raise it.
- If desktop setup fails, the headline names the failed step when it is known.
- If Happier already knows it cannot fetch the session for a direct handoff, it refuses the handoff immediately instead of accepting it and failing later.
- After switching Agents, you can choose another Agent again, including after reopening the session. A newer draft or Agent choice is preserved when the earlier switch finishes.
- **Move to folder** now works for individual sessions and bulk selections even when folder view is off. Errors are shown instead of the action silently doing nothing.

### Thank you

- [@Rui-li023](https://github.com/Rui-li023) for Claude usage windows and labeled usage rings in [#440](https://github.com/happier-dev/happier/pull/440).
- [@clemenssautter-ai](https://github.com/clemenssautter-ai) for `session send --local-id` and Codex hook continuity in [#436](https://github.com/happier-dev/happier/pull/436) and [#442](https://github.com/happier-dev/happier/pull/442).
- [@Nul-led](https://github.com/Nul-led) for Android video preview and file actions in [#487](https://github.com/happier-dev/happier/pull/487).
- [@sergedc](https://github.com/sergedc) for selectable AI option text and Claude Sonnet 5.5 support in [#500](https://github.com/happier-dev/happier/pull/500) and [#502](https://github.com/happier-dev/happier/pull/502).
- [@AmT42](https://github.com/AmT42) for restoring Agent choices after a session switch in [#499](https://github.com/happier-dev/happier/pull/499).
- [@schjonhaug](https://github.com/schjonhaug) for same-computer directory handoff and folder moves with folder view off in [#504](https://github.com/happier-dev/happier/issues/504) and [#501](https://github.com/happier-dev/happier/issues/501).
- [@artman-shane](https://github.com/artman-shane) for native-goal recovery through Happier tools in [#505](https://github.com/happier-dev/happier/issues/505).

Thank you also to [@fredericrous](https://github.com/fredericrous) and [@emcp-dev](https://github.com/emcp-dev) for the adopted Mac and Windows installation diagnoses; [@TomySpagnoletti](https://github.com/TomySpagnoletti) for desktop pairing and shared account configuration; [@karolzlot](https://github.com/karolzlot) for terminal recovery; [@Kunde21](https://github.com/Kunde21) for Pi installation detection; [@alfdupont](https://github.com/alfdupont), [@wcollani](https://github.com/wcollani) and [@hazem3500](https://github.com/hazem3500) for Agent controls and authentication fixes; and Ash Berlin-Taylor for Codex direct-session attachment. Their incorporated contributions are credited in the relevant commits.

### Compatibility and operator notes

- **Android:** install the new native app for file actions. Its runtime is `0.2.8-native`; an OTA update cannot add these features to `0.2.7-native` and must not be forced onto that runtime.
- **Direct-session import:** update the machine's CLI/daemon to use import progress and Stop. Older daemons report that an update is needed for this operation.
- **Self-hosted pools:** update the server and daemon for Expiring quota first. Before rolling the server back, change pools using that strategy to Least limited, Priority or Manual with the current server. No database schema migration is added by this release.

## Release 2026-09-30.1 - 2026-09-30

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Happier 0.2.15 keeps custom session reminders usable on older iOS and Android apps: manual date/time entry remains available when their native picker is missing. Apps with the picker retain native selection."
  },
  "appStore": {
    "whatsNew": "Happier 0.2.15 keeps custom session reminders usable on older iOS and Android apps: manual date/time entry remains available when their native picker is missing. Apps with the picker retain native selection."
  },
  "playStore": {
    "whatsNew": "Happier 0.2.15 keeps custom session reminders usable on older iOS and Android apps: manual date/time entry remains available when their native picker is missing. Apps with the picker retain native selection."
  }
}
-->

Happier 0.2.15 keeps custom session reminders usable on older mobile app installations after an OTA update.

### Session reminders on older mobile apps

- When an installed iOS or Android app lacks the native calendar/time picker, custom reminders retain manual date/time entry instead of attempting to load the unavailable picker.
- Apps with the picker retain native selection. The web picker is unchanged.

### Compatibility

No new wire format or database migration is introduced. Server and server-runner move to 0.2.15 because they bundle the updated UI; CLI and Stack remain at 0.2.14. OTA updates do not add native modules, which still require a native app update.

## Release 2026-09-29.2 - 2026-09-29

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Happier 0.2.14 brings experimental Devin, Antigravity (Agy), FX, and Factory Droid sessions to refreshed preview and stable builds, and improves Codex takeover, relay installation, setup, updates, and session recovery."
  },
  "appStore": {
    "whatsNew": "Happier 0.2.14 brings experimental Devin, Antigravity (Agy), FX, and Factory Droid sessions to refreshed preview and stable builds, and improves Codex takeover, relay installation, setup, updates, and session recovery."
  },
  "playStore": {
    "whatsNew": "Happier 0.2.14 brings experimental Devin, Antigravity (Agy), FX, and Factory Droid sessions to refreshed preview and stable builds, and improves Codex takeover, relay installation, setup, updates, and session recovery."
  }
}
-->

Happier 0.2.14 carries the 0.2.13 improvements into refreshed preview and stable builds, while fixing Codex session takeover, self-hosted relay installation, and the Agent directory.

### Devin, Antigravity (Agy), FX, and Factory Droid

Experimental sessions for these four Agents are included in the refreshed builds. Devin supports follow-ups and resumable work; Agy uses its ACP server; FX and Droid use their locally installed CLIs and advertise their supported models and modes. Provider installation and sign-in still happen on the computer running the Agent.

### Sessions, setup, and updates

The 0.2.13 guided computer setup, clearer update states, session reminders, account-pool controls, and redacted diagnostics remain included. This patch also keeps live Codex App Server ownership intact during takeover and settles the session when its proxy exits.

### CLI and website fixes

Self-hosted relay installation now accepts the `current` payload symlink created by Happier’s installer. Invalid tar links are rejected without leaving a partial extracted payload or an unhandled gzip error. The website now lists all shipped Agent integrations and aligns its Kimi, Cursor, and other capability claims with the shipped manifests.

### Compatibility

This patch introduces no new wire format or database migration. The compatibility notes for the 0.2.13 features, including session reminders and local draft migration, still apply.

## Release 2026-09-29.1 - 2026-09-29

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Happier 0.2.13 adds experimental Devin, Antigravity, FX, and Factory Droid sessions, guided computer setup, clearer updates, session reminders, stronger recovery, account-pool controls, and redacted diagnostics export."
  },
  "appStore": {
    "whatsNew": "Happier 0.2.13 adds experimental Devin, Antigravity, FX, and Factory Droid sessions, guided computer setup, clearer updates, session reminders, stronger recovery, account-pool controls, and redacted diagnostics export."
  },
  "playStore": {
    "whatsNew": "Happier 0.2.13 adds experimental Devin, Antigravity, FX, and Factory Droid sessions, guided computer setup, clearer updates, session reminders, stronger recovery, account-pool controls, and redacted diagnostics export."
  }
}
-->

Happier 0.2.13 introduces experimental Devin, Antigravity (Agy), FX, and Factory Droid sessions. It also makes computer setup and updates easier to follow, adds session reminders, and strengthens recovery when connections, daemons, or provider sessions are interrupted.

### New experimental Agents: Devin, Antigravity, FX, and Factory Droid

- **Devin CLI:** Start and resume sessions, send follow-ups, cancel work, and run Happier execution runs. Model, reasoning-effort, and speed choices appear when Devin advertises them; Happier does not guess unsupported choices.
- **Antigravity (Agy):** Start and resume sessions through its ACP server, change advertised models, and run execution runs. On supported platforms, Happier acquires the pinned ACP server. Its ACP login is separate from login to the interactive `agy` CLI.
- **FX:** Use a locally installed `fx` CLI for new and resumed sessions, execution runs, and provider-advertised models and modes. Where FX reports saved sessions, the new-session flow can list them for *resume*; listing does not imply live terminal takeover.
- **Factory Droid:** Use a locally installed Droid CLI for new and resumed sessions, execution runs, MCP tools, and the model, reasoning, and autonomy choices Droid advertises.
- Provider installation and authentication still happen on the computer running the Agent. Unsupported platforms or missing provider capabilities fail visibly rather than being presented as available.

### OpenCode, Codex, Claude, and session control

- OpenCode can negotiate its V1 or V2 server API. An Auto/Stable/V2 preference lets users select the intended installation without treating an executable’s name as proof of its API version.
- Codex local terminal control and Happier’s daemon can share the same App Server session. Asynchronous Codex questions can be answered after the session resumes.
- Claude queued follow-ups and in-flight steering use provider evidence to settle delivery, improving continuity through reconnects and native queue transitions.
- Agent model and mode selections increasingly come from the running provider’s advertised capabilities rather than a static list.

### Guided setup and actionable updates

- Desktop’s Home setup flow shows what this computer needs, the current setup stage, download progress, and a focused recovery action when its CLI is missing or too old.
- The Updates surface distinguishes available, running, completed, failed, unchecked, and offline states for the app and connected computers. It does not call an uncontacted computer “up to date.”
- CLI and first-party runtime acquisition support progress and cancellation. Managed CLI replacement more carefully preserves daemon/service ownership and restarts the service that actually belongs to the installation.
- Guided CLI onboarding improves executable discovery, relay selection, and explicit replacement of existing pairing credentials.

### Sessions, reminders, drafts, and review

- Set a session aside until a reminder time; it can return to the attention inbox without losing its previous standing.
- Browser session drafts and pending sends use durable local storage and recover more reliably across reloads, reconnects, and interrupted migration.
- Transcript catch-up better preserves reading position and message continuity when direct and relay sources change or a connection briefly drops. Collapsing a transcript row releases its old height instead of leaving a gap.
- Rollback actions are tied to turns the active Agent reports as eligible, rather than offering a control for an unsupported turn.
- Desktop sessions gain a compact action rail for Git, review, terminal, and running-Agent activity.

### Connected Services, privacy, and diagnostics

- Account pools can select which provider-reported quota allowances govern usage and recovery, while retaining account and subscription context in the display.
- Account settings can require end-to-end encryption; a session that does not satisfy that requirement is not silently accepted as plaintext.
- The app and CLI can export a redacted diagnostics bundle for a bug report, including a local fallback when report submission is unavailable.

### Downloads and documentation

- The website adds a localized download hub, and the docs include setup and capability guidance for the newly supported Agents.

### Compatibility and self-hosting

The server adds nullable session-reminder fields. New optional client/server features are negotiated rather than assumed. After upgrading the web app, reload older open tabs that hold local drafts; concurrent editing from an unupgraded tab during draft migration is not supported. If a self-hosted operator enables the new automatic account-pool policy for plan-incompatible accounts, rolling that database back to an older server requires explicit policy reconciliation.

## Release 2026-09-07.1 - 2026-09-07

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Happier 0.2.12 makes long-running work more dependable: inactive messages can resume sessions safely, provider accounts recover more cleanly from capacity limits, drafts and pending work survive reconnects, daemon and terminal recovery is stronger, and file and code-review workflows are smoother."
  },
  "appStore": {
    "whatsNew": "Happier 0.2.12 makes long-running work more dependable: inactive messages can resume sessions safely, provider accounts recover more cleanly from capacity limits, drafts and pending work survive reconnects, daemon and terminal recovery is stronger, and file and code-review workflows are smoother."
  },
  "playStore": {
    "whatsNew": "Happier 0.2.12 makes long-running work more dependable: inactive messages can resume sessions safely, provider accounts recover more cleanly from capacity limits, drafts and pending work survive reconnects, daemon and terminal recovery is stronger, and file and code-review workflows are smoother."
  },
  "storyDeck": {
    "summary": "Safer inactive-session recovery, stronger Connected Services failover, durable drafts and pending work, more reliable daemon startup, and smoother file and code-review workflows."
  }
}
-->

Happier 0.2.12 focuses on keeping long-running work available and recoverable across reconnects, provider limits, daemon restarts and device changes. It also improves file and code-review workflows, terminal setup, notifications and self-hosted operation.

### Sessions keep moving through interruptions

- Messages sent to inactive sessions can authorize the owning daemon to resume the session and deliver the work without requiring the app to remain connected.
- Pending messages and turn mutations are retained more reliably across reconnects, restarts and temporary delivery failures.
- Failed activation attempts remain visible and recoverable instead of silently losing the requested work.
- Session drafts, new-session drafts and review comments are preserved when account or server scopes change.
- Transcript catch-up, viewport restoration and streaming Markdown remain stable while sessions reconnect or receive additional history.
- Managed Agent launches and handoffs retain their operation state and clean up temporary transfer files after durable export.

### Connected Services and provider recovery

- Account pools can recover more cleanly when a provider temporarily exhausts capacity or an account reaches its usage limit.
- Provider usage, subscription state, reset times and recovery waits are retained and shared through the existing Connected Services surfaces.
- Account switching stays attached to the active provider runtime where supported, reducing unnecessary Agent restarts.
- Authentication and relay interruptions no longer discard otherwise valid stored credentials.
- Quota checks across account groups run concurrently, improving recovery responsiveness for pools with several accounts.

### Daemon, terminal and Agent reliability

- Daemon startup recovers from recycled process identifiers, inconclusive process probes and interrupted tmux session state.
- Linux session resource policy now applies consistently across supported startup modes.
- Codex sessions preserve retained thread continuity, wait for prompt steerability and recover from transient app-server database contention more reliably.
- Claude terminal dialogs and permission routing are more consistent across interactive sessions.
- Pi and ACP sessions settle interrupted or failed turns without leaving misleading in-progress state.
- Setup flows add guided terminal presentation and arrow-key navigation, with clearer relay-selection and reachability guidance.

### Files, Git and code review

- File, review and source-control workspaces have clearer navigation and more stable selection state.
- Diff views add wrap-line controls and improved rendering for large or streaming changes.
- Reviews can select exact files for a commit while retaining the surrounding workspace context.
- Literal file paths and file statistics are handled more safely across Git operations.
- Filesystem browsing, editing and navigation remain stable when switching between workspace surfaces.

### Notifications and interface polish

- Agent requests can produce richer notification summaries while respecting the request-notification preference.
- Push delivery retries only failures that can safely be retried.
- Startup notification handoff is more resilient when the app is opened from a notification.
- Archived sessions stay out of active attention surfaces.
- Navigation, segmented controls, anchored tooltips and the Android composer have received additional stability and presentation fixes.

### Self-hosting and delivery

- Stack targets retain their own synchronization state and keep remote servers behind the target-owned proxy.
- Relay uninstall and upgrade paths preserve persistent user data.
- Website download counts and fallback behavior are more reliable.
- Release publication now supports a coordinated preview-and-stable fast path while still building and verifying each channel's distinct policy-bound artifacts.

### Compatibility

This release adds optional protocol fields and nullable server database columns. Existing clients continue to use their established behavior, while newer clients activate daemon-owned inactive-session recovery only when both the server and daemon advertise support. No coordinated app, CLI, daemon or relay rollout is required.

## Release 2026-08-29.1 - 2026-08-29

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "Happier 0.2.11 adds Connected Services and account pools, cross-Agent continuation, synchronized encrypted drafts, durable Actions, Mobile Cockpit and Swipe Teleport, expanded Agents and models, session organization, code review, and stronger handoff and delivery."
  },
  "appStore": {
    "whatsNew": "Happier 0.2.11 adds Connected Services and account pools, cross-Agent continuation, synchronized encrypted drafts, durable Actions, Mobile Cockpit and Swipe Teleport, expanded Agents and models, session organization, code review, and stronger handoff and delivery."
  },
  "playStore": {
    "whatsNew": "Happier 0.2.11 adds Connected Services and account pools, cross-Agent continuation, synchronized encrypted drafts, durable Actions, Mobile Cockpit and Swipe Teleport, expanded Agents and models, session organization, code review, and stronger handoff and delivery."
  },
  "storyDeck": {
    "summary": "Connected Services and account pools, encrypted synchronized drafts, durable Actions, cross-Agent continuation, Mobile Cockpit, expanded Agents, handoff, code review, and durable messaging."
  }
}
-->

Happier 0.2.11 brings together the public 0.2.x work completed since 0.2.1. It substantially expands how you choose Agents and models, manage accounts and quotas, work from your phone, follow goals and delegated work, organize sessions, review code, and continue work across Agents and machines.

### Connected Services and account pools

Connected Services let you link supported provider subscriptions, API keys and GitHub credentials to Happier once, then choose the appropriate account when starting compatible sessions across your machines.

- Connect multiple Codex, Claude and other supported service profiles, give them recognizable labels and choose a default or session-specific account.
- Reuse compatible credentials across machines without replacing the provider's global home on each machine.
- See account health, remaining quota and reset times where the provider exposes them.
- Choose between native provider authentication and a compatible Connected Service directly from the new-session flow.
- Reconnect accounts when credentials expire or required permissions change.
- Use Connected Services during supported session handoffs so the destination machine can materialize the required authentication.

**Account pools** can group several accounts for the same service and choose which one should currently handle work.

- Reorder pool members to set fallback priority and enable or disable individual accounts.
- Choose priority-based, least-limited or manual selection.
- Set a remaining-quota threshold for moving to a better account before the active account reaches its hard limit.
- Bound how frequently a pool can switch accounts during a turn or within an hour.
- See the pool's combined available capacity and the state of each member.

Supported Codex and Claude sessions can adopt an account change without losing the Happier session. When one session discovers that the active pool account is exhausted or unavailable, the pool can select a replacement and make that choice available to the other sessions using it. Recovery can continue with the standard continuation prompt, a custom prompt, no additional prompt, or wait for the original account's reset when no replacement is available.

Codex usage-reset credits can be inspected and applied from Happier where the service reports them. Account changes and meaningful recovery events remain visible in the session rather than happening as an unexplained background change.

Core Connected Services is stable. Quota visibility and recovery remain capability-driven and depend on the selected service, backend and runtime.

### Continue the same session with another Agent

A hosted session can now **continue with another Agent without becoming a new Happier session**.

Choose another Agent from the running session's picker, configure its model and options, then send your next message. That send stops the current Agent and commits the transition. The Happier session keeps the same id, transcript and settings, and a visible divider records where responsibility moved from one Agent to the next.

The arriving Agent receives a bounded, text-only brief containing the recent conversation and useful pointers to earlier context. The handoff can also include the previous Agent's tracked plan as past context. Images and files from earlier turns are not copied into that generated brief, although attachments on the message that commits the switch are handled normally.

If you later return to an Agent that previously ran the same session on the same machine, Happier resumes that Agent's provider session where supported and replays only the work that happened while it was away. If provider resume is unavailable, the Agent starts fresh with the full bounded handoff context instead.

Switching is available only for hosted, writable sessions while the current Agent is idle and the hosting machine is reachable. It does not move the session to another machine and does not currently target Custom ACP backends. Direct and read-only sessions are excluded. The feature is server-advertised and enabled by default; older or incompatible servers and CLIs fail closed instead of presenting targets they cannot execute.

### Goals, workflows, Agent Teams and work state

Happier now presents the purpose of a session, its current foreground turn and its delegated work as related but distinct information.

- Claude and Codex goals can show their active objective, time and token usage, optional budget progress, and controls to edit or cancel the goal.
- Claude TodoWrite and Task activity, OpenCode todo snapshots, workflows and subagents feed shared work-state surfaces instead of separate provider-specific panels.
- Workflow summaries show status, Agent count, duration and token use in the transcript and near the composer.
- A unified Agent activity roster shows foreground work, background tasks, workflows and delegated Agents in one place.
- Per-Agent details stay open while newer activity arrives, without reordering or dismissing the surface underneath you.
- Foreground completion is distinguished from detached work that may continue afterward, so you can begin another turn without treating every background task as part of the same wait.
- Ready notifications follow actual foreground completion rather than an individual subagent event.

Claude Agent Teams can be created and managed from Happier. You can monitor teammates and active subagents, send a message directly to an individual teammate, add teammates to an existing team and follow their activity through the shared Agent surfaces.

Agents can also use Happier's action system to create additional sessions, assign work, message permitted sessions, inspect status and history, and coordinate work in the same workspace. Sensitive actions can pause for an approval in the composer, while provider prompts are suppressed when Happier already owns the approval decision.

Long-running session Actions now run under daemon-owned operation custody. Progress and encrypted revisions survive reconnects, appear in Activity, and reopen with the draft and workflow context that started the operation.

Automations can target existing sessions or create new ones on a schedule, and now also support an explicit **Run now** action.

### Mobile Cockpit and Swipe Teleport

Mobile Cockpit puts the session's working surfaces into one phone-friendly shell.

Depending on availability, its tabs cover:

- the current Agent conversation
- Files
- Git
- transcript navigation
- open details and editor tabs
- Terminal

Each surface retains its own navigation state, and the session header stays present while you move between them. Opening a file, diff, review, terminal or transcript link takes you into the relevant detail surface without losing the surrounding session.

**Swipe Teleport** provides direct movement across your active sessions. Swipe across the bottom bar to slide between sessions—keep going in one gesture to skip several, each one named as you pass it. You can stop on the session you want without repeatedly returning to the session list or performing a separate swipe for each intermediate session.

A thumb-reachable new-session action also makes it faster to start related work from mobile. Background Cockpit tabs suspend unnecessary work, source-control state remains stable while switching tabs, and the classic focused-screen mobile layout remains available from session settings.

### Agents, models and engine selection

- **Cursor is now integrated as a first-class Agent choice**, with model discovery, runtime configuration, session resume, questions, todos, tasks and generated images mapped through Happier's shared surfaces.
- **Grok Build is available as an experimental Agent integration.** It uses models advertised by the active Grok session, exposes reasoning controls only where supported, handles structured and freeform questions, and publishes generated images through Happier's session media.
- **GitHub Copilot and Kiro join the Agent picker**, alongside continued support for Claude, Codex, OpenCode, Gemini, Qwen, Kimi, Auggie, Kilo and Pi.
- **Pi's experimental integration now includes a bundled Happier tools bridge**, native session-Agent tools, blocking dialogs through normal permission surfaces, live context-usage reporting, Direct-session browsing and takeover, configurable prompt behavior, and recovery for rate limits reported by the active model provider.
- **MiniMax profiles are built in** for its global and China endpoints, with compatible Claude and Codex configuration.
- **Claude Opus 5 is available from the Claude model catalog.**
- Happier can use live model lists where a backend exposes them and use its provider catalog where necessary.
- Model-specific controls such as reasoning, effort, thinking or provider modes appear only when the selected model and runtime expose them.
- Supported backends can accept a custom model id when you know an exact model that is not listed.
- Favorite engine/model combinations appear in a dedicated Favorites section for quicker session creation. Availability is still checked against the selected machine, profile, authentication and current model list.
- **Use CLI settings** remains available when you want the provider runtime to choose its configured model without a Happier override.

New-session pickers now use a shared selection system for Agents, models, paths and worktrees. Project and session shortcuts can prefill the normal new-session flow without sending anything automatically:

- A project's `+` action can reuse the newest session configuration from that project.
- **New session with same setup** copies launch selections from a specific session.
- Existing prompt and automation drafts are preserved while machine, folder, Agent, model, profile, permissions and compatible provider options are replaced.
- Transcript history, resume targets, pending messages and running state are not copied.

### Session organization and Needs Attention

Folders, tags, pins, read state and attention choices are server-backed so they remain consistent across connected devices.

- Create, rename, nest, move, focus and collapse folders.
- Move sessions by drag and drop or through their context menus, including returning them to the workspace root.
- Assign and filter by one or more tags.
- Pin important active sessions.
- Use multi-select to archive, delete, move, mark read or update attention handling for several sessions.
- Mark a session read or unread from its row, header or Session info. Manually marking the currently open session unread remains effective for that viewing activation.

**Keep in Needs attention** is separate from unread state. It keeps a session in the attention area after you have read it, until you explicitly remove it. Per-session choices override the account default and follow the session across devices.

Kept sessions are identified separately from sessions that are waiting for you, ready for review, unread or failed, so immediate work can still sort ahead of sessions you chose to retain for later.

### Code review, files and Git

Happier's workspace surfaces now support a more complete review-to-action workflow.

- Browse, search, create, upload, download, rename, delete, preview and edit workspace files.
- Keep multiple file, editor, review and historical-diff tabs open without losing local state or position.
- Review repository changes as a continuous diff set rather than opening every file separately.
- Inspect repository, latest-turn, session-attributed or selected-for-commit changes where reliable evidence is available.
- Initialize a Git repository from a folder that does not already have one.
- Use experimental Git operations for staging, committing, fast-forward pulls, pushing, branch publication and switching, and managed stashes.
- Publish a local repository to GitHub and open or reuse pull requests through a connected GitHub credential or authenticated local `gh` fallback.
- Codex native review uses the provider's review API where the requested target can be represented safely, with normalized findings shown inside Happier.

**Review comments** turn a visual diff review into structured instructions for an Agent.

Add a comment to a specific line in a file or diff, collect comments across the workspace, edit or remove them, and choose which comments to include in the next prompt. Saved comments can be sent from the current session or from a new session in the same workspace.

Each sent comment carries the file, line reference, surrounding snippet, comment text and a stable line-content hash where available. The resulting transcript card groups comments by file and includes a jump back to the reviewed location.

Review comments and Git write operations remain experimental and are enabled separately under Settings, Features.

### Session continuity, delivery and file transfer

- Pending messages can wait while an Agent is busy, reconnecting or inactive and survive app or CLI restarts after the server accepts them.
- Reorder, edit, remove or deliver a specific pending message immediately.
- Happier chooses steering, interruption or normal delivery according to the runtime's available capabilities and explains blocked delivery states.
- Sending to an inactive session can wake and resume it before delivery.
- Browse existing Claude, Codex and OpenCode sessions on a connected machine, open them as provider-backed Direct sessions, or take over and sync them into Happier.
- Fork a conversation from a chosen message. Happier uses native provider forks where available and bounded replay context elsewhere.
- Fork a session directly from its session row. Forked sessions receive recognizable titles while preserving proven lineage and provider state.
- Hand off supported sessions between machines while retaining the Happier session id. Claude and OpenCode handoff are supported; Codex handoff remains experimental. Workspace transfer is optional.
- Choose a destination path during session handoff using the shared path picker and recent paths. Long transfers stream live progress through tracked operations and use transfer-appropriate RPC and polling budgets.
- Per-session drafts survive navigation and restarts, while arrow-key message history can recall earlier prompts without destroying the draft you were writing.
- Session and new-session drafts can synchronize between devices as encrypted account data when the server supports the typed draft contract. Existing local drafts migrate only after durable acknowledgement, newer edits are protected from stale asynchronous clears, and resumable drafts appear in session lists. Older servers retain local-only draft behavior.

Direct sessions remain experimental and require the owning machine to be reachable until they are imported or synced into Happier.

File and workspace transfers use a shared encrypted, chunked transfer pipeline. When both machines have a viable direct route, transfers can move peer to peer without relaying file contents through the server. Web clients can use a machine's Tailscale Serve route where configured. When direct transfer is unavailable, the server relay provides a bounded fallback with explicit size limits rather than silently truncating data.

The same transfer foundation supports prompt assets, attachments, workspace files, handoffs and file downloads. Routes are selected according to current reachability, while progress, cancellation and recovery remain visible to the initiating workflow.

### Transcript navigation and content

Transcripts now use the shared LegendList-based renderer across web and native clients, giving the main conversation, sidechains and read-only views consistent navigation behavior.

Streaming can follow the live tail while still letting you scroll away to read earlier work. Loading older history preserves the visible area, reopening a session can restore your previous reading position, and automatic navigation respects reduced-motion preferences.

Web transcript Text Size and Content Width settings now apply consistently. Deferred history backfill avoids loading older transcript pages until they are needed.

Long sessions gain a navigation rail for earlier turns and pinned messages, including jumps to history that has not loaded yet. Transcript messages can also be selected, copied or sent into another session as a draft.

Mermaid diagrams render on iOS and Android using a bundled, sanitized runtime. Streaming Markdown, tables, lists, code fences, math and selectable native text have also received broader presentation improvements.

### Device linking, terminal pairing and restore

Device setup and recovery now share a clearer linking flow.

- **Add your phone** creates a QR flow from web or desktop settings so a mobile device can join the same Happier account and server.
- QR restore flows preserve the intended server and pending account context while reconnecting or moving between devices.
- Mobile can scan supported pairing and connection codes in app.
- Codes and links avoid embedding loopback-only server addresses that another device cannot reach.
- Server selection survives deep links, web hashes, account redirects and scanner navigation without replacing a working remote server with an unusable local address.

Terminal pairing is authenticated. Provisioning responses can be sealed with a QR-only secret, attachment ownership is checked, and terminal hosts verify their session and socket authority before accepting control. Compatibility remains for supported older terminal flows.

### Sharing, collaboration, retention and privacy

Sharing and collaboration now have clearer authority and privacy boundaries.

- Public and read-only transcripts expose only their permitted actions.
- Approval delegation clears when a share becomes view-only.
- Public capability URLs are redacted from logs, telemetry and server labels.
- Share tokens become public only after creation completes.
- Remote images require consent or an allowed proxy path.
- File and media access grants are derived from the current session and share authority instead of being assumed.
- Broad shell grants remain limited to simple commands.

Session-message retention is configurable, and current cleanup behavior is disclosed in onboarding and settings. Server-side retention sweeps cover eligible session content and sidechain transcripts in bounded batches. Self-hosted operators can choose the storage and retention posture appropriate for their deployment.

### Notifications and connectivity

- Push permission follows explicit user intent rather than being requested merely because a notification-capable screen opened.
- Required native-update notices remain visible, while stale downgrade notices are suppressed.
- Account-switch, quota and authentication notifications respect existing notification preferences and quiet hours.
- Notification operations are bounded so delivery failures do not leave session work waiting indefinitely.

Connectivity supervision keeps authentication and endpoints current through credential refreshes and planned restarts. Sessions reconnect after refreshed credentials, planned server reloads appear as neutral reconnecting states, and brief machine unavailability produces a recoverable state rather than pretending an operation completed.

### Desktop shell, avatars and interaction refresh

Desktop, web and native surfaces now share a more consistent interaction language.

- Custom theme profiles can be cloned, edited, imported and exported, with colors carried into editors, syntax highlighting, diffs and native system chrome.
- Keyboard shortcut settings and the command palette bring built-in commands, custom prompts and Happier actions into one searchable surface.
- Layered navigation transitions preserve route depth across web, iOS and Android.
- Desktop editors follow the active theme, OTA status is available from the sidebar, notched Macs receive appropriate safe-area spacing, and startup and window restoration are more dependable.
- App surfaces use a more consistent icon family, compact status treatments and refined picker, header and composer controls.
- Avatar styles are deterministic across devices. Active sessions retain color, while completed and archived sessions use a quieter monochrome treatment.
- Theme changes animate on supported desktop and web surfaces, while status motion and long-running animation honor visibility and reduced-motion policy.
- The web app can be installed as a PWA.
- French and German localization have been added.
- Focus restoration, touch handling, responsive layouts and screen-reader announcements received broader refinement.

A rich Markdown editor supports headings, emphasis, task lists, blockquotes, links, code blocks and slash commands, with a raw fallback when safe round-tripping is not possible. Tables, math, Mermaid and images are not yet supported by the rich editor itself.

Generated images from supported Agents use durable session media and can render inline after reload.

### Pets, memory and voice

**Pets** are an optional experimental companion feature. Built-in and validated Codex-compatible pets can react to session activity in web, mobile and desktop shells.

Desktop builds can use a draggable native overlay with session bubbles and submitted quick replies. Mobile pets support native dragging, safe areas, keyboard avoidance and reduced-motion behavior. Pets are off per account by default, and account-library synchronization requires a separate server feature.

**Local Memory Search** can build a machine-local derived index from decrypted conversation content and use text search or optional embeddings to find earlier work. It is opt-in, experimental and scoped to the machine that owns the index rather than being a server-wide account index.

Voice sessions use the current ElevenLabs realtime integration, with cleaner stop state, session-scoped approvals and more dependable handoff between voice and coding sessions.

### Claude Unified, provider runtimes and session runners

Claude Unified Terminal remains opt-in and runs the real Claude TUI through a shared terminal host.

- Model, reasoning effort, permission mode and plan mode can be applied from Happier.
- Permission requests, questions and plan-exit dialogs appear in Happier's normal approval surfaces.
- Queued input can be injected without switching to a second Agent runtime.
- Large-session resume can ask each time, resume from summary or resume the full provider session.
- A blocked composer can be cleared only after explicit confirmation, without automatically erasing a real user draft.

Provider runtimes received broader lifecycle and continuity upgrades:

- OpenCode uses live runtime events for turn completion and keeps compaction summaries separate from normal assistant content.
- Pi preserves pending work and authentication continuity across account changes and compaction.
- Gemini participates in Connected Services authentication and usage-limit recovery.
- ACP sessions provide clearer prompt completion and failure information.
- Claude and Codex preserve provider session identity, model controls, permission routing and recovery state across supported restarts and resumes.

Tracked sessions move to the current session runner after a CLI update or restart. The app can inspect runner status, restart a stale runner on its owning machine, and distinguish unsupported control from a failed resume or restart. A restart reports success only after the replacement runtime is ready.

### CLI, daemon, development Stack and releases

- `happier status` provides a read-only setup report covering authentication, relay health, service state, CLI installation and Connected Services.
- `happier service start|stop|status|repair` gives explicit background-service control.
- `happier doctor repair` can inspect and converge common installation and channel problems.
- Fresh CLI installs can continue into guided machine setup and reachable-host provisioning. Managed provider CLI installs can be promoted through the active Happier release.
- `happier resume`, `happier attach`, `happier session`, profiles and JSON control output expand terminal-driven workflows.
- `/happier-diagnose`, System Status and richer bug-report diagnostics make it easier to capture actionable runtime evidence.
- Terminal, tmux and zellij recovery, focus, pane cleanup and server switching have been strengthened.
- Windows runtime discovery, home paths, command shims, service handling and terminal quoting received dedicated work.
- Linux daemon workloads can run in systemd user slices for clearer resource and lifecycle ownership.
- Self-hosted deployments gain clearer readiness and database diagnostics, configurable SQLite limits, migration-only startup support, compressed UI delivery and additional database and authentication compatibility improvements. Self-hosted server binaries carry their migration closure and apply packaged migrations during installation and startup unless the operator explicitly opts out.
- The development Stack treats PostgreSQL as a first-class light-preset provider.

The development Stack can rebuild and reload the UI, server and CLI without unnecessarily dropping active sessions. Planned reloads show a server-restarting state, failed rebuilds preserve the last working server, and unchanged workspaces skip repeated installation work. Remote targets, tunnels, snapshots and local workers are supervised independently so one development target does not silently replace another.

OTA and release preparation now bind builds and promotions to explicit source and candidate identities. Mobile OTA publication uses its prepared runtime, server and binary promotions verify the selected artifacts, and retries preserve the same authorized source rather than silently rebuilding different bytes. System Status can show the installed channel, version and pending updates.

### Reliability, privacy and performance

This release also includes focused improvements to provider resume and completion handling, reconnect recovery, draft and pending-message continuity, session-list efficiency, terminal lifecycle, and daemon service ownership.

Large transcripts and session lists reuse more unchanged work, while inactive panels, polling and background surfaces do less unnecessary processing. Server and CLI maintenance reduces repeated database, migration, logging, authorization and filesystem work.

Sensitive runtime identifiers and credentials are kept out of normal diagnostics, while unsupported or ambiguous operations return visible outcomes instead of being treated as success.

Some features require matching 0.2.11 server or CLI support. When that support cannot be proven, the app hides the action, reports the limitation, or uses its documented compatibility behavior rather than claiming success.

### Thank you

Thank you to everyone who tested development releases, reported problems, suggested improvements and contributed code.

- [@jaylfc](https://github.com/jaylfc) for Grok Build as a first-class coding Agent in [#195](https://github.com/happier-dev/happier/pull/195).
- [@octo-patch](https://github.com/octo-patch) for the built-in MiniMax global and China profiles in [#212](https://github.com/happier-dev/happier/pull/212), and for refreshing the MiniMax model identity.
- [@danljungstrom](https://github.com/danljungstrom) for Claude command preservation, transcript filtering, server compatibility and presence fixes, custom-model input, and runtime Claude model discovery in [#202](https://github.com/happier-dev/happier/pull/202), [#206](https://github.com/happier-dev/happier/pull/206), [#222](https://github.com/happier-dev/happier/pull/222), [#223](https://github.com/happier-dev/happier/pull/223), [#236](https://github.com/happier-dev/happier/pull/236), and [#237](https://github.com/happier-dev/happier/pull/237).
- [@richwomanbtc](https://github.com/richwomanbtc) for Claude setup-token authentication and Agent-style TeX rendering in [#242](https://github.com/happier-dev/happier/pull/242) and [#261](https://github.com/happier-dev/happier/pull/261).
- [@hubikj](https://github.com/hubikj) for restoring web QR readability, improving disabled-signup recovery, and making web transcript text-size and content-width settings apply consistently in [#241](https://github.com/happier-dev/happier/pull/241) and [#260](https://github.com/happier-dev/happier/pull/260).
- [@Miista](https://github.com/Miista) for reducing the relay-server Docker image in [#219](https://github.com/happier-dev/happier/pull/219).
- [@DurdeuVlad](https://github.com/DurdeuVlad) for localizing unsupported transcript placeholders in [#209](https://github.com/happier-dev/happier/pull/209).
- [@RobLoach](https://github.com/RobLoach) for CLI development tooling, Android keyboard sizing and native speech build fixes in [#162](https://github.com/happier-dev/happier/pull/162), [#163](https://github.com/happier-dev/happier/pull/163), [#164](https://github.com/happier-dev/happier/pull/164), and [#204](https://github.com/happier-dev/happier/pull/204).
- [@Kunde21](https://github.com/Kunde21) for making malformed Claude assistant records fail softly in [#196](https://github.com/happier-dev/happier/pull/196), and for Pi's tools bridge, Direct sessions, context reporting and prompt controls.
- [@HiddevH](https://github.com/HiddevH) for preventing SQLite WAL checkpoint starvation in [#190](https://github.com/happier-dev/happier/pull/190).
- [@saketsawrav](https://github.com/saketsawrav) for serializing web terminal input in [#183](https://github.com/happier-dev/happier/pull/183).
- [@jiuchuanll](https://github.com/jiuchuanll) for Codex title synchronization and native passthrough in [#168](https://github.com/happier-dev/happier/pull/168).
- [@jr200](https://github.com/jr200) for preserving bridged MCP input schemas in [#167](https://github.com/happier-dev/happier/pull/167).
- [@eusip](https://github.com/eusip) for resilient metadata writes and compressed mobile UI delivery in [#159](https://github.com/happier-dev/happier/pull/159) and [#158](https://github.com/happier-dev/happier/pull/158).
- [@LightYear512](https://github.com/LightYear512) for resolving global Claude installations through the active runtime in [#153](https://github.com/happier-dev/happier/pull/153).
- [@lucharo](https://github.com/lucharo) for the original cached-session-list idea.
- [@karolzlot](https://github.com/karolzlot) for Codex shared-state recovery, Connected Services timestamp continuity and Claude structured dialogs.
- [@jacobcoro](https://github.com/jacobcoro) for deferred web transcript history, fork-title preservation, worktree defaults and nested permission authority.
- [@sergedc](https://github.com/sergedc) for synchronous stdin stream handling and chunked or bodyless POST support.

Thank you as well to [@Zeninexu](https://github.com/Zeninexu), [@KolorYan](https://github.com/KolorYan), [@Cheddies1](https://github.com/Cheddies1), and [@NeskireDK](https://github.com/NeskireDK) for co-authored feature and reliability work included in this release.

## Release 2026-08-09.1 - 2026-08-09

<!-- happier-release-note-projections:v1
{
  "expo": {
    "message": "This development release delivers the latest fixes and improvements for Happier's public dev channel."
  },
  "appStore": {
    "whatsNew": "This development release delivers the latest fixes and improvements for Happier's public dev channel."
  },
  "playStore": {
    "whatsNew": "This development release delivers the latest fixes and improvements for Happier's public dev channel."
  },
  "storyDeck": {
    "summary": "This development release delivers the latest fixes and improvements for Happier's public dev channel."
  }
}
-->

This development release delivers the latest fixes and improvements for Happier's public dev channel.

## Version 0.2.6 - 2026-05-14

This update improves session folder organization reliability.

- Fixed session and folder drag-and-drop so nested items can move back to the workspace root, folder drops cleanly reset after blocked moves, and drag targets remain accurate while scrolling.

## Version 0.2.1 - 2026-04-05

This is a massive release. Here's everything that changed.

---

## Bug Fixes

A large number of reported bugs have been fixed in this release:

- **First prompt consumed / session stuck waiting for input**
- **Default server URL in the app** — self-hosted web deployments now auto-seed the correct same-origin server profile on first load
- **Server URL and public URL handling** — loopback/localhost server URLs are now properly excluded from QR codes, share links, and canonical URL adoption to prevent mobile devices from resolving unreachable addresses
- **iOS path picker** — fixed file and directory selection on iOS
- **`change_title` tool** — now properly wired and required before first reply, fixing broken session title behavior
- **OpenCode plan/build modes** — plan and build mode flags are now correctly passed through to the OpenCode backend
- **`/clear` command** — now properly wired and propagated to Claude, Codex, and OpenCode backends
- **"Working" session indicator flicker** — resolved timing issue causing the indicator to flash unexpectedly
- **Session list flicker** — fixed session list rerender churn during streaming updates
- **Push notifications** — delivery and routing issues resolved; per-device server URL routing is now correct
- **Permission request display** — permissions are now shown more clearly and consistently across all surfaces
- **Separation of user actions and permissions** — `AskUserQuestion`, `ExitPlanMode`, and similar agent-driven requests are now displayed separately from tool permission requests in the inbox and transcript
- **Horizontal scrolling in markdown tables and code blocks** — fixed clipping and overflow behavior across platforms, including a specific Android crash where large tables would expand beyond bounds
- **Back button unresponsive** — resolved navigation deadlock on certain route transitions
- **Claude MCP and user settings preservation** — MCP configuration and account settings are no longer dropped on session restart or environment reloads
- **Mermaid WebView HTML injection** — security fix preventing malicious Mermaid diagrams from injecting HTML
- **Nested Claude Code environment leaks** — `CLAUDE_*` environment variables are now stripped before spawning child processes to prevent recursion/conflicts
- **Out-of-order message batches** — incoming socket message batches are now sorted before being applied to the reducer
- **Session prompt dropping** — fixed a regression where user prompts could be silently dropped under certain conditions
- **Codex speed mode eligibility** — speed option is now correctly restricted to eligible accounts and models
- **Cold-start machine list blank-state flicker / list pops in and shifts on app resume** — the machines list no longer drops to empty while machine encryption is still initializing, and cached machines are returned immediately even when the bootstrap isDataReady flag hasn't settled yet, eliminating the layout jump when returning to the app from the background
- **Claude compaction hang: long threads triggered compaction but queued messages stalled until stop** — the turn is now correctly finalized on system/init compaction events for both the remote Agent SDK and the SDK backend, keeping the prompt pump moving and draining pending sends without requiring a manual stop
- **Pending queue messages sent out of order** — when multiple messages were queued quickly, larger or later messages could appear to send first; fixed at three layers: the server now reserves positions with an atomic per-session counter so legacy sessions can't append into the middle of the queue, the UI preserves optimistic insertion order without re-sorting by createdAt, and enqueue call order is now serialized per session so earlier encryption resolving late can't swap two queued messages
- **`happier session send` only worked for active sessions** — happier session send <id> <message> now correctly queues messages for inactive sessions via socket-commit, consistent with how the mobile app behaves
- **`bun install -g @happier-dev/cli@next` fails with 404 errors** — Bun doesn't honor `bundledDependencies` and was fetching unpublished internal `@happier-dev/*` packages from the registry; the packed tarball now strips those entries from `package.json` while keeping the bundled files intact
- **`ERR_MODULE_NOT_FOUND` for `@happier-dev/release-runtime` after npm install** — bundled workspace packages were missing from the published CLI tarball; bundled workspace sync is now part of the release packaging step
- **CLI binary crashes with `Illegal instruction` on older x86-64 CPUs** — Linux x64 release binaries now use `bun-linux-x64-baseline` (pre-AVX2 compatible) instead of the default modern build
- **`hstack stack auth` hangs forever when the daemon is crash-looping** — guided stack auth now times out on an unhealthy web UI path and falls back to mobile auth instead of waiting indefinitely
- **`hstack happier` overrides the CLI server URL and breaks cloud auth** — the stack wrapper no longer shadows an already-configured CLI server setting, so multi-terminal workflows on the same machine work correctly
- **Daemon loses machine registration on transient DNS failures at startup** — the daemon now retries registration in a background loop with a configurable policy; `EAI_AGAIN`, timeouts, and connection errors recover automatically without a manual restart
- **`happier --resume <happier-session-id>` passes the ID straight to the provider CLI, which rejects it** — Happier session IDs are now detected and resolved to their vendor resume ID before dispatching to the provider
- **Session working directory missing from `happier daemon list` output** — the `/list` endpoint now includes an optional `directory` field per session
- **`session.continueWithReplay` not accessible from the daemon HTTP API** — `POST /continue-with-replay` is now exposed on the daemon control server, backed by the same shared implementation used by the machine RPC handler
- **Mobile UI locks up and can't change server URL when the server is unreachable** — the reachability probe now uses the endpoint supervision path, which is timeout-safe and cancellable, instead of a raw fetch that could hang indefinitely
- **Enhanced Session Wizard crashes on new session creation** (`undefined is not an object: 'acpSessionModeOptions'`) — null-guarded in the wizard preflight
- **OpenCode sessions showed no model choices in the picker** — the model picker now shows probed/available models instead of an empty list
- **Can't log in from another terminal after the first login** — `hstack happier` no longer overwrites an explicitly configured server URL from CLI settings when a stack environment is present
- **Sessions frequently lock up and appear stuck `in_progress`** — ACP tools in a permission-pending state were incorrectly arming execution timeouts; timeouts are now only started after the permission gate clears. OpenCode/Kilo backends were also stalling on `allow_once` replies; they now prefer `allow_always` when approving to avoid a vendor-side hang
- **Web markdown tables clipped with no visible scroll** — the table `ScrollView` was hiding the horizontal scroll indicator and forcing `overflow: hidden` on web; both are now corrected
- **Stale permission approval cards remained visible in inactive sessions** — when a session goes inactive, pending tool calls now always render as canceled/failed instead of leaving un-actionable approval buttons. Voice context surfaces were hardened to match
- **Unresponsive taps on tool expand icons and back button on mobile** — a hidden Drawer layer was still mounted on narrow viewports and intercepting touch events; the shell now renders a plain Stack on mobile widths. Validated with live iOS Safari QA

---

## New Features and Improvements

### Claude

- **Better streaming and subagents handling** — interleaved `stream_event` sidechains from Claude Tasks and parallel agents are now correctly bridged and rendered in the transcript
- **Sidechain repair** — synthetic partial messages are no longer dropped; the main parent chain is preserved across sidechains
- **Turn-end diff summary** — a compact diff summary is shown at the end of each assistant turn when files were modified
- **Reasoning effort** — reasoning effort can be selected and is now passed through to Claude queries where supported
- **MCP variadic prompt parsing fix** — variadic MCP tool prompts are now parsed correctly
- **Permission handler improvements** — `resetAndFlush` support added; session title changes are now auto-approved
- **Browse existing Claude sessions** — browse and display the transcript/history of any Claude session, even those not started by Happier
- **Follow live sessions** — follow in real time a session currently running in the Claude CLI or Claude Code
- **Take over a session** — import an existing live Claude session into Happier control, including its full transcript

### Claude Agent Teams

- Create and manage Claude Teams directly from Happier
- Send messages directly to individual teammates
- Add new teammates to an existing team
- Monitor your team and all active subagents from the agents sidebar

### Codex

- **Codex App Server is now the default backend** — replaces the ACP/MCP integration for a more stable experience and more features
- **Fast mode** — Codex fast/speed option is now available in the model picker (for eligible accounts)
- **Rollback / edit previous message** — navigate back to any turn and steer the conversation from that point
- **In-flight turn/steer handling** — Codex turns can now be steered while in progress
- **Turn-end diff summary** — compact diff shown at turn end when files were modified
- **Model display name normalization** — Codex model names are now cleaned up and consistent across the UI
- **Per-model session options in metadata** — model-specific options (like speed, reasoning) are stored and surfaced correctly
- **Browse, follow, and take over existing Codex sessions** — same capabilities as Claude: browse history, follow live sessions, and import sessions started in the Codex CLI or the Codex app into Happier

### OpenCode

- **OpenCode Server as the default backend** — managed server orchestration handles startup, health checks, and shutdown
- **Local/remote switching** — start a session with `happier opencode` in the terminal, use the OpenCode TUI experience directly in your terminal, and open the session in Happier's UI to follow or control it
- **Per-message session forking** — fork the conversation at any message directly from the UI
- **Turn-end diff summary** — compact diff shown at turn end when files were modified
- **Thinking option** — OpenCode thinking/reasoning is now surfaced in the preflight options
- **Browse, follow, and take over existing OpenCode sessions** — same capabilities as Claude and Codex
- **`happier attach`** — attach an OpenCode session to multiple terminals simultaneously

### Browse and Import Existing Sessions

These capabilities are now available for Claude, Codex, and OpenCode:

- Browse any existing session on your connected machine, even sessions Happier didn't start
- Follow a session currently running outside Happier (e.g. started with `claude`, `codex`, or `opencode` in the terminal) — messages stream into Happier in real time
- Take over / import a session — Happier links to it, stores the transcript, and you can continue from the app

### Direct Sessions

- New "direct" session mode where Happier does not persist the session transcript server-side — messages are forwarded directly between machine and connected devices
- Direct session linking and takeover with full transcript import

### Session Forking and Replay

- Fork any Happier session
- **"Fork from message"** — forks happen at the correct point in the conversation, not at the latest message
- **Happier Fork** — for backends that don't support native forking, Happier Replay extracts session messages and replays them into a new session up to the chosen fork point
- **Replay seed sizing limits** — prevents oversized prompts from causing failures
- **Synopsis pointers + bounded fallback scanning** — faster synopsis retrieval for long sessions
- **Summary runner config** — choose the backend and model used for replay summarization; fork/continue flows carry these settings forward
- **OpenCode native fork** — uses OpenCode's built-in fork mechanism when available
- **Codex fork** — full-conversation fork support

### Session Handoff (Machine Transfer)

- Transfer a full session — including provider state and project directory — to another machine
- **Workspace replication engine** — content-addressed storage (CAS) with baseline commits, blob packs, and incremental sync
- **Replication job leases** — safe concurrency with progress tracking and phase lifecycle
- **Server-routed recovery** — handoff can recover via the server relay when direct transfer fails
- **Progress modal** — shows applied/remaining counts and recovers gracefully from partial transfers
- **Filesystem transfer limits** — enforced at the RPC boundary to prevent oversized transfers
- Session handoff metadata store for persistent handoff state across daemon restarts

### File Transfers and Transfer Relay

- **Transfer Relay v2** — new transfer architecture with end-to-end encryption and chunked delivery
- **Bulk transfer pipeline** — unified pipeline for prompt assets, prompt registries, workspace files, and session attachments
- **Direct-peer transfers** — when both machines are reachable on the same network, transfers bypass the server entirely for maximum speed
- **Tailscale Serve integration** — secure HTTPS direct-peer transfers from the web app using Tailscale Serve
- **Max-bytes limits** — transfers that exceed configured limits fail closed rather than silently truncating
- **Machine route viability cache** — reduces redundant probing for transfer route selection
- Server-defined limits for server-routed file transfers

### File Browser and Source Control

- **Fully refactored file browser** — session and workspace-scoped filesystem operations with a new repository tree
- **File operations** — edit, download, upload, and create files; create and download directories
- **In-app file editor** — edit files directly from the repository tree or diff view
- **Complete Git operations** — commit, pull, push, manage branches and remotes, stash, and manage worktrees
- **Multi-tab editor integration** — open multiple files in parallel tabs
- **Diff view improvements** — Pierre web diff viewer with worker runtime warmup, virtualization controls, unified folding, and improved syntax/language detection
- **Diff caching and prefetch** — loaded diffs are retained while scrolling and expanding rows
- **Directory filtering** — viewability tuning helpers for SCM review surfaces
- **Improved SCM reliability** — adaptive polling, mutation invalidation, and better fallbacks when session paths are missing or sessions are inactive
- **Discard safety** — safer discard/stage operations with confirmation guards
- Review comments can now be added directly in diff views and sent to agents

### Worktrees

- Start sessions in a specific worktree from the new session screen
- Create and manage worktrees from the Git panel in session details
- Worktree-aware project routes and mobile headers

### Review Mode

- Scroll through the full diff of the repository, session, or turn
- Browse previous commit diffs and history
- Add review comments directly in diffs and files to send to agents
- **CodeRabbit integration** — start a CodeRabbit review run from a session; findings are displayed as structured cards with accept/reject/clarify actions
- Review follow-up messages and findings v2 structured metadata are now rendered

### Panes and Navigation

- **New pane-based UI architecture** — right details panel, left sidebar, bottom panel (terminal)
- Lazy loading and prefetching for panel content
- Route integration for smooth navigation between panes
- **Resizable left sidebar** with persisted width preferences
- **Sidebar nav toggle** — collapse/expand the sidebar with a keyboard shortcut
- Multi-pane appearance preferences
- Details tab open/pin behavior improvements
- **Connection status UI** — now shows the active server label more clearly

### Session List

- **Cached session list** — session metadata is decrypted only when needed and only when updated (thanks @lucharo for the original idea)
- Session **pinning** — pin important sessions to the top of the list
- Session **tags** — label sessions with custom tags for easy filtering
- Project-grouped headers with collapse/expand
- Session reorder mode with drag handles
- List **density settings** — comfortable and compact modes
- Resolved selected session ID for multi-server list views
- Virtualized list with improved FlashList usage and a web FlatList fallback for known crash signatures

### Transcript and Tools Rendering

- **Tool-call grouping** — related tool calls are now grouped and collapsed by default
- **Per-tool expansion settings** — define which tools (e.g. Bash, Diff) should always be expanded; keep others collapsed
- **Compact tool cards** — cleaner display with configurable card/non-card rendering
- **Ask a question** — tools that prompt the user for freeform input are now rendered with a dedicated input UI
- **Tool header error indicator** — a red badge appears in the session header when a tool fails
- **Timeline improvements** — cleaner turn boundaries and thinking-grace handling
- **Streaming improvements** — delta deduplication, thinking reconciliation, and better merge for out-of-order chunks
- **Text selectability** — improved across transcript, tool, review, and command surfaces

### Settings UI

- **Prompt registry editor** — manage system prompts and prompt templates
- **Connected services** — OAuth, device auth, and setup-token accounts in one place
- **MCP server management** — add, edit, and remove MCP servers per workspace or machine
- **Session list density** — new density preference in session settings

### Self-Hosted Server Improvements

- **Plaintext session storage** — sessions can be stored plaintext-at-rest when configured (for environments where server-side encryption is managed separately)
- **Keyless external authentication** — support for auth providers that don't require a Happier-managed key challenge
- **mTLS login** — certificate-based authentication for environments that require mutual TLS
- **Canonical server URL** — define a canonical public URL for your self-hosted server; Happier adopts it safely with insecure URL guards
- **Canonical URL inference** — automatically derived from Tailscale Serve/Funnel status when available
- **API rate limiting** — server-side rate limit policies to protect shared instances
- **OIDC `iss` passthrough** — RFC 9207 compatibility for more identity providers
- **GitHub and OIDC auth** — new guides and improved server-side support
- Docker images now published to GHCR; Tailscale sidecar Docker Compose example added
- MySQL/Vitess `encryptionModeUpdatedAt` compatibility fix

### Add Your Phone / Pairing

- **"Add your phone"** — if you set up Happier on web or desktop, you can now easily add your phone from Settings using a QR code
- **QR restore flows** — reconnect a device smoothly when migrating or recovering access
- **In-app QR scanner** — mobile-web gated scanner for pairing and connect flows
- QR codes and share links never embed localhost/loopback addresses
- Server override safety: loopback-only links won't override an already-working non-loopback server selection
- Clear in-app guidance when a QR/link can't include a shareable server URL

### Multi-Accounts and Connected Services

- Connect multiple Codex and Claude accounts simultaneously (e.g. personal and work)
- **Claude subscription OAuth** — cloud-connect flow with improved token exchange and materialization
- **Codex PKCE + device auth** — full OAuth flow for Codex cloud accounts
- Select which account to use when starting a session
- Assign accounts to profiles
- Connect once, use on multiple devices
- Unified OAuth routing across embedded/device/paste flows
- **Quota monitoring** — view your Codex and Claude quota/usage directly in Happier

### Permissions and Approvals

- **Centralized permission approvals** — all permission requests from a session are surfaced at the bottom of the transcript (configurable)
- **Improved permission display** — clearer distinction between tool permissions and user-action requests
- Permission allowlist refinements in the base permission handler

### Notifications and Inbox

- **Interactive push notification actions** — tap notifications to directly approve, deny, or navigate to the relevant session
- **"In-app notifications" setting** — choose Full, Silent, or Off; notifications for the session you're actively viewing are suppressed automatically
- **Inbox** — centralized view of all sessions with unread messages, permission requests, user actions (`AskUserQuestion`, `ExitPlanMode`), action approvals, and updates
- Push notification routing now uses per-device server URLs

### Attachments

- Attach files and images to messages
- Files are uploaded to a temporary folder in the project or OS temp directory
- **Chunked upload handlers** — robust multi-part upload with progress tracking
- Attachment action chip in the agent input bar

### MCP Servers

- **`happier mcp` command** — manage MCP servers from the CLI; `--mcp-server` alias available
- Manage and add MCP servers from the Happier settings UI
- MCP servers defined in Happier work with all backends and all machines
- Machine-specific overrides for paths and arguments
- Default MCP servers per workspace or machine
- MCP bridge: non-MCP-compatible backends (like Pi) can call Happier MCP servers via a CLI shim

### Automations

- Define tasks that run on a schedule or at specific times
- Automations can target existing sessions or start new sessions

### Voice

- **Kokoro runtime** — expanded Kokoro TTS support with local downloads and audio output routing
- **Carrier session routing** — voice sessions can now route through a carrier session
- **Local conversation runtime** — voice agent can run a full conversation loop locally
- Voice settings panels and surface controls improved
- Voice agent tool catalog: human-readable labels instead of IDs
- ElevenLabs integration improvements (streaming, model selection)
- Voice agent now recovers from daemon disconnects automatically
- Voice tool model probing and machine capabilities cache integration
- Voice agent can now run all the same actions that are available through the CLI/MCP: create sessions, manage sessions, monitor any session, approve requests, etc.

### Diagnostics and Bug Reports

- **`happier doctor --json`** — outputs a structured JSON snapshot for support workflows
- **Bug reports** — now ingest doctor snapshots (daemon + pasted CLI), enrich diagnostics context, and handle missing server diagnostics gracefully
- **Crash recovery UI** — safe fallback screen with restart and copy-details actions when the app hits a render-time crash
- **Restart-intent bug report flow** — a queued report reopens automatically after relaunch, preserving pre-restart diagnostics
- **Sentry integration** — exception capture helper; Sentry event artifacts attached on bug report submit when available
- **Diagnosis screen** — runs probes and produces a structured report with categorized findings
- **System Status screen** — app, server, and machine health grouped by component, with system actions

### CLI Improvements

- **`happier mcp`** — MCP server management and bridge
- **`happier doctor --json`** — structured JSON diagnostics snapshot
- **JSON envelope output** for control commands — machine-readable responses
- **Deterministic JSON exit codes** for session commands
- PTY configuration and PID cleanup for terminal sessions
- `--backend` flag normalization — consistent target key handling
- `--mcp-server` alias added
- Daemon wait flag for reliable daemon startup before RPC
- Default session path derived from invoked `cwd` instead of requiring explicit `--path`
- `happier resume` & `happier attach` — interactive list of available Happier sessions to resume
- `happier session` — full session management CLI
- Improved systemd/launchd service PATH capture (user PATH preserved in unit files)
- Windows command/shim execution improvements
- Nested `CLAUDE_*` env stripping to prevent environment leaks in subprocesses

### Daemon and Runtime

- **Improved startup/readiness** — reduced early RPC races during daemon startup ("method not available" errors on first connect)
- Service reliability improvements on Linux (systemd) and macOS (launchd)
- **Control client version checks** — daemon heartbeat and compatibility enforcement
- Automation, memory, service, and PTY runtime flows consolidated
- Daemon shutdown state is cleaned up reliably on exit

### Profiles

- List profiles from the CLI (`happier profiles`)
- Start a session from the CLI using a specific profile (`--profile`)

### Session Tags

- Add custom tags to sessions for organization and filtering
- Tags are rendered in the session list and session header

### Happier Memory

- Optional local database of sessions
- Supports optional vector embeddings (local generation and/or OpenAI-compatible embedding API)
- Agents can search previous sessions for relevant context

### Happier Actions

- Unified action catalog controlling where each action is surfaced: voice agent tools, coding agent MCP, slash commands, agent input chips
- Per-action approval gating — route sensitive actions through the inbox before execution
- Most actions enabled by default; fully configurable

### GitHub Copilot Integration

- Full GitHub Copilot CLI agent support — use your GitHub Copilot subscription directly as a backend in Happier
- Windows support with correct shim resolution
- Streaming debounce, model ID fallback, and permission argument handling
- Install guidance and provider setup flow in the UI

### Kiro Integration

- New Kiro provider plugin with full UI configuration
- Provider settings screen and icon support
- Listed alongside other providers in the backend picker

### Nightly Dev Releases

Due to popular demand, a new release lane builds nightly from the `dev` branch and publishes new dev releases for the app, CLI, Docker images, relay server, and more.

Dev should **not** be treated as stable — it can break at any time and may contain partial commits or breaking changes.

The recommended way to run Happier is using the preview releases, which will now have a much more frequent release cycle.

## Version 1 - 2026-02-15

Welcome to Happier - your secure, encrypted mobile companion for Claude Code. This inaugural release establishes the foundation for private, powerful AI interactions on the go.

- Implemented end-to-end encrypted session management ensuring complete privacy
- Integrated intelligent voice assistant with natural conversation capabilities
- Added experimental file manager with syntax highlighting and tree navigation
- Built seamless real-time synchronization across all your devices
- Established native support for iOS, Android, and responsive web interfaces
