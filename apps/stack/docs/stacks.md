# Stacks (multiple local Happier instances)

`hstack` supports running **multiple stacks** in parallel on the same machine.

A “stack” is just:

- a dedicated **server port**
- isolated directories for **UI build output**, **CLI home**, and **logs**
- a repo checkout pin (point at a specific worktree/checkout)
- (when using `happier-server`) isolated **infra** (Postgres/Redis) managed per-stack

Stacks are configured via a plain env file stored under:

```
~/.happier/stacks/<name>/env
```

## Create a stack

Non-interactive (explicitly disable the TTY wizard):

```bash
hstack stack new exp1 --port=3010 --server=happier-server-light --non-interactive
```

Use an ephemeral port (selected when the stack starts):

```bash
hstack stack new exp2 --non-interactive
```

## Create a PR test stack (copy/paste friendly)

If you want maintainers to be able to try your PR quickly, you can give them a single command that:

- creates an isolated stack
- checks out PR(s) into worktrees
- pins those worktrees to the stack
- optionally seeds auth
- optionally starts the stack in dev mode

Example (most common):

```bash
hstack stack pr pr123 \
  --repo=https://github.com/happier-dev/happier/pull/123 \
  --seed-auth --copy-auth-from=dev-auth --link-auth \
  --dev
```

Notes:

- `--remote` (default `upstream`) controls which Git remote is used to fetch `refs/pull/<n>/head`.
- `--seed-auth` uses `hstack stack auth <stack> copy-from <source>` under the hood, which also best-effort seeds DB Account rows (avoids FK errors like Prisma `P2003`).
- `--link-auth` symlinks auth files instead of copying them (keeps credentials in sync, but reduces isolation).
- For full-server stacks (`happier-server`), seeding may require Docker infra to be running.

## Auth seeding (recommended: dev-auth)

Create the `dev-auth` seed stack once, authenticate once, then reuse it when creating new stacks:

```bash
hstack auth seed
```

Interactive wizard (TTY only):

```bash
hstack stack new --interactive
```

The wizard lets you:

- pick the server type (`happier-server-light` or `happier-server`)
- pick or create a repo worktree for the Happier monorepo
- choose which Git remote to base newly-created worktrees on (defaults to `upstream`)

When creating `--server=happier-server` stacks, hstack will also reserve additional ports and persist
the stack-scoped infra config in the stack env file (so restarts are stable):

- `HAPPIER_STACK_SERVER_BACKEND_PORT`
- `HAPPIER_STACK_PG_PORT`
- `HAPPIER_STACK_REDIS_PORT`
- `DATABASE_URL`, `REDIS_URL`

In dev mode, the Home's public port is a small proxy and the server itself listens on an internal port.
The search for that internal port starts at `HAPPIER_STACK_SERVER_BACKEND_PORT` when it is set, and at the
server port + 1 otherwise, skipping every `*_PORT` the stack env names. If the server port lies inside the OS's
ephemeral port range (Linux defaults to 32768–60999), other programs can take the next port before the server
binds it; set `HAPPIER_STACK_SERVER_BACKEND_PORT` below that range to avoid this.

Files use the stack’s local disk by default. Set `HAPPIER_FILES_BACKEND=s3`
and provide the `S3_*` settings to use an external S3-compatible service.

## Run a stack

In 0.3 development, controlled QA stacks (`HAPPIER_STACK_RUNTIME_MODE=source-snapshot`)
keep starting Sessions from their captured daemon/runner closure until an explicit reload.
Changes to the shared checkout's dependency publication are reported as capture drift;
they do not refuse a QA launch. Moving-source development keeps its dependency checks.
Daemon status reads report capture drift as information and remain available.

For a stack with a persisted remote server placement, start source with `--runtime=source`.
If the remote placement is unavailable or target execution is disabled, startup refuses before
preparing a local server. To move retained server data, use the explicit server placement move.

Dev mode:

```bash
hstack stack dev exp1
```

Production-like mode:

```bash
hstack stack start exp1
```

### Compute a lane's source overlay (0.3 development)

Run `hstack overlay compute --paths-from lane-a.md lane-b.md` from the
controller checkout. It prints a comma-separated value for `--overlay`; add
`--json` for the observed HEAD revision and path array. Repeated `--paths-from`
flags are also accepted. This reads Git and reports without changing the
checkout, shared index, or running stack.

Reports identify tracked changes with fenced `diff` or `patch` blocks, or
Markdown links to `.patch` files resolved relative to the report. Record patches
against HEAD (for example, `git diff HEAD -- path/to/file`). Every current hunk
of a selected tracked file must match report evidence; otherwise the command
refuses and names the file. Refresh evidence when a patch no longer applies to
HEAD. Reports may jointly declare separate hunks of one file; adjacent changes
that Git merges into one hunk need the combined hunk in their evidence.

Declare whole untracked files with repository-relative backtick bullets in an
explicit section:

```markdown
## Overlay paths
- `apps/stack/scripts/new_module.mjs`
```

A bare tracked path supplies no hunk ownership. Directories are refused; list
their files. Clean tracked paths are omitted. Commit or separate foreign hunks
before using a refused file in an overlay.

For a local background start, the starter owns the runner until readiness
hands off ownership or the command returns a pending runner. Losing the starter
during that interval interrupts its runner. A background runner keeps running
after handoff.

When a background launch requests a daemon against an external Home, it
waits for the runner to publish the daemon placement. A placed daemon that
needs credentials reports `readiness=sign-in-required` and remains available
for sign-in. `stack dev --background` exits nonzero when the runner fails or
readiness stays pending. A pending runner continues in the background.

Build UI for a stack (server-light serving):

```bash
hstack stack build exp1
```

Doctor:

```bash
hstack stack doctor exp1
```

### Development port allocation (0.3 development)

Fresh remote targets choose deterministic server/daemon ports in 10000–17999
and Expo ports in 21000–28999. Fresh repo-local servers use 30005–32004 by
default. These pools avoid the supported platforms' default ephemeral ranges
and the local Expo pool at 18081–20080.

Server/daemon pins and retained runtime ports keep their endpoints when defaults
change. Explicit server port-range overrides retain their selection precedence.
A failed fresh server/daemon forward can select another candidate through the
existing target retry; retained routes stay fixed. Expo has no separate
port-collision reallocation path.

In 0.3 development, a stack remembers its automatically chosen controller port
and each server host's chosen private port in `stack.runtime.json`, including
after Stop. Startup reuses a remembered port when free, after the stack's own
teardown completes. A foreign listener is left running; an automatically chosen
port moves to a free alternative and `stack info --json` reports the previous
and current ports with reason `previous-port-occupied` under
`runtime.portAllocations.controller` and `runtime.portAllocations.servers.<target>`.
Explicit port pins and auxiliary infrastructure ports still fail closed when occupied.
When availability of an automatically chosen port is inconclusive, startup
looks for a confirmed free alternative. A remembered allocation alone is not a
running service or a verified endpoint.

`hstack dev <name> --no-server --server-url=<url>` uses the supplied Home and
starts without selecting a local server port.
In 0.3 development, a placed daemon connects directly to an external Home,
so its worker must be able to reach that URL.
Archiving a Stack on its execution host releases its service port reservations.
Any listener still bound on that host continues to occupy its port.


In 0.3 development, a requested local server that fails during startup makes the
dev runner exit with a failure before starting the daemon. Restore unavailable
database or object-storage dependencies, then start the stack again. Startup
does not classify a generic server or migration exit as a transient dependency
failure and retry it automatically. Stop and restart can retire a daemon that
never published its HTTP control port; it has no daemon-held Sessions to clean.

One Session's or browser host's incomplete cleanup is reported as a typed,
retryable warning and does not refuse the whole stop or restart. Browser hosts
are swept again at the next cleanup boundary. A remote Session cleanup refusal
retains the existing target retirement record for the next boundary; local
Session retirement retains the daemon's Session markers for startup/reconnect
recovery. Invalid browser confirmation remains visibly incomplete. Core Stack
process ownership and shutdown confirmation still govern finalization.

QA must read the current controller URL from `urls.internalServerUrl` in
`hstack stack info <stack> --json` before a run, including after a restart.
Use that published URL rather than a remembered port, the remote host's private
service port, or an inferred localhost alias. A stopped stack has no live
controller URL. The stack's owner performs restarts and confirms readiness.

### Source stack reload (0.3 development)

Source CLI and daemon launches use their retained runtime's installed dependency
closure. A completed UI-only dependency refresh leaves them usable when that
closure is unchanged. Changed runtime dependencies and unfinished or failed
dependency publications still require recovery through the dependency owner.

`hstack stack dev <stack> --restart` prepares the current daemon source before
replacing it through the daemon lifecycle owner. When restarting the build
authority, the command waits for the active source producer to release its
publication lease before retiring the running stack. On Linux, a source build
can release its compute reservation while it still holds the lease to finish
publishing. A `publication-blocked` waiter can therefore appear alongside
zero active reservations. Ordinary startup and recovery continue to use the
retained source generation.

In 0.3 development, the repository development daemon captures the checkout
once per source build. Its build holds the installed checkout inputs through
publication and bundles its runtime dependencies. Dependency installation can
stage a new generation alongside the build. Other readers can use the installed
generation until publication begins after the build releases the checkout. The
next normal daemon reload captures the newer inputs.

In 0.3 development, full reloads, retained source-capture adoption and dev
source-generation swaps refresh running named identity daemons after the default
daemon. Discovery uses the daemon host's identity homes as well as recorded
lifecycle intent, so a stale runtime file does not hide a running fixture identity.
The source run owner refreshes preserved identities using the selected daemon
launch, including when the healthy default daemon is adopted. Other full reloads
capture participants before retirement; dev swaps reuse the prepared daemon
launch. Source activation preserves named identity Session runners. Stopped
identities remain stopped, and an identity already on the selected source
entrypoint is reused. An identity restart failure is reported with a typed reason
and does not fail or retry the stack reload. Discovery reports a scoped or
unreachable identity as skipped and continues restoring the other eligible
identities independently. The final participant verification still reports
unavailable participants as `NOT_READY`.
Each discovered named identity emits one restore outcome: `restored`, `refused`
with its typed code/reason, or `skipped` with its eligibility reason. Source
reload status retains these diagnostics under
`runtime.sourceReload.identityRestore` in `stack info --json`, alongside the
existing preparation result. A non-starting daemon is never counted as restored.

In 0.3 development, a session-preserving source daemon restart projects the
Stack's current, validated `HAPPIER_IROH_RELAY_POLICY` and
`HAPPIER_IROH_RELAY_URLS` through the selected launch for both default and named
identities. Empty values clear the incumbent's prior relay settings. Older
incumbents that do not read these keys retain their settings until the next
ordinary restart; no version negotiation is performed.

Use `hstack stack start <stack> --runtime=source --restart --verify` for a
background reload followed by one `READY` or `NOT_READY` verdict. Verification
consumes Stack's selected/loaded identities and authenticated daemon-control
observation. When restart stopped the daemon and finished before authenticating
its replacement, the verdict carries `daemonRestart: "daemon_stopped_not_restarted"`
alongside the verification status. Verification checks the retained runtime's sign-in through `auth status`,
starts one real Agent Session through the daemon's Session host, runner and
attach (`session create` with no prompt, so no model turn), then stops and
archives it, and boots the current UI in the managed QA browser pool. A failed
start reports `check: "agent"` with only the owner's error codes. READY also
proves the QA environment is valid (owner 2026-11-18, QA train): this start's own
reload record carries a daemon capture of the server's revision (`daemon_tree`),
the key challenge that starts a QA sign-in answers 200 on the stack's canonical
server (`sign_in`), and the page the QA URL loads sends its API requests to the
server that URL names, its `server` parameter or else its own origin
(`api_origin`). A plain start that prepared nothing is therefore not READY; use
`--restart`. During the QA train canary these three checks refuse READY only on
Stacks with `HAPPIER_STACK_QA_TRAIN=1` in their env; elsewhere READY lists them
under `validity`. The browser loads after
the serving process has started; an old `Web Bundled` log line cannot satisfy
this check. Stacks with UI disabled skip the browser step. Borrowed Expo is
verified without restarting its producer. The checks after start run inside the
start's own readiness budget (`HAPPIER_STACK_STACK_BACKGROUND_READY_TIMEOUT_MS`,
600 s by default): a check that does not answer in it, such as a page that never
sends its first API request, reports NOT_READY at that check (`render` reports
`status: "timed_out"`).

**Green pointer.** QA reloads and fresh source starts resolve the producer-owned
`refs/happier/verified/v0.3` at selection time. The rolling cut flow and
`node apps/stack/scripts/stack/qa_green.mjs --show` read that same ref; they do not
mirror it into a second writable pointer. An explicit `--rev`, `--overlay`, or
controller revision descriptor wins. `--rev=HEAD` selects HEAD, and `stack dev`
continues capturing its source-dev tree.

Until the ref exists, one log line reports the fallback to the previous selection.
The legacy Board B `green-pointer: <full SHA>` ruling and
`<repository dev stack>/qa-green/green.json` remain that fallback for managed QA
and QA train stacks; other fresh starts use the latest built revision, else HEAD.
The train's READY checks remain scoped to cleared stacks.
The old fake-Claude bed is an explicit diagnostic (`qa_green.mjs
--legacy-bed`) whose state is under `qa-green/legacy-bed`.

A committed-revision reload selects dependencies from the revision it builds.
Revision trees reuse a matching published installation or prepare a frozen
installation for the selected inputs. A web export that captures a revision
without a tree can use the controller checkout only when its published installation
matches that revision. Mirrors retain the revision's own installation, obtained
through the controller's revision archive transport before runtime build admission;
runtime and web capture reuse it even if the mirror checkout's installation changes
while a build queues. Edits to the shared checkout's lockfile do not queue unrelated
revision reloads. Compiled server and daemon builds share matching component
inputs and can build distinct inputs independently within worker capacity.

Managed QA source Stacks run Server Light, the daemon and its Session Hosts from
authored source. Each Stack selects a commit and runs from its own clone of the
host's read-only revision base with only its declared overlay applied. A plain
reload uses the verified ref described above, retaining the previous selection
while that ref is absent.

```bash
hstack stack start exp1 --runtime=source --restart --verify                 # verified QA revision
hstack stack start exp1 --runtime=source --restart --verify --rev=HEAD      # exactly HEAD
hstack stack start exp1 --runtime=source --restart --verify --overlay=apps/cli/src/foo.ts,packages/protocol/src/bar
```

A plain `stack start` of a stopped Stack that names `--rev` or `--overlay`, or
that has never selected source (its first start), prepares the revision before
activation. The controller sends the revision description to execution hosts.
Authored activation requires a prepared selection. If you start a stopped Stack
that already recorded a selection, name a revision and overlay, request a
reload, or explicitly recover the retained runtime. An implicit start returns
`source_start_requires_explicit_selection`.

`--rev` takes any commit. `--overlay` (or `hstack stack env set
HAPPIER_STACK_SOURCE_OVERLAY=<paths>`) takes repository-relative files or
directories; they are layered on HEAD (or `--rev`), and only those paths keep
their checkout bytes. Declare every uncommitted file your change depends on,
including another lane's. An overlay build is keyed by the revision plus the
overlay's digest: other Stacks with the same overlay reuse it, and it never
becomes the latest built revision. The reload log names the selected revision,
and PREPARED prints `rev <component>=<sha>[+overlay:<digest>]` next to the
capture time and input identity.

Source modes (owner 2026-11-16). `live` (the default `stack dev` source mode)
runs the shared checkout, other lanes' uncommitted edits included. `committed` runs
exactly the same `stack dev` (Metro with HMR, server and daemon watchers, dependency
refresh) rooted at a stable committed worktree of that checkout, so only committed
code loads. Set it up once per host:
`git worktree add --detach <path> HEAD`, then
`hstack stack env <stack> set HAPPIER_STACK_REPO_DIR=<path> HAPPIER_STACK_RUNTIME_MODE=committed`
and restart the Stack's `stack dev`. Startup generates Protocol's embedded feature
policy from the selected commit before launching services. Repo-dev follows the
primary checkout's `origin/v0.3` reflog. Other committed stacks follow the primary
checkout's HEAD reflog. The follower checks out the selected commit in the detached
worktree, and Git rewrites only the changed files. When the policy inputs change, the follower also
refreshes the generated module. Metro observes the changed files directly. The
checkout follows new commits while runtime work is in flight, including in
background dev sessions. The reload coordinator finishes the active work and
coalesces intervening changes into a pass over the newest inputs. Local services
activate when their own preparation and readiness checks pass. Optional worker
publication proceeds independently, with failures reported in the Stack log.
The committed migration selection is republished when its migration inputs
change. For a watched server replacement, the Stack log identifies the selected
source generation and then reports its activation with the serving process PID.

With `--no-watch`, the checkout still advances and server and daemon refreshes
require an explicit restart. An unchanged daemon generation or a failed build
keeps the incumbent. Daemon recovery starts a daemon only when none is present
and keeps a live daemon whose control endpoint does not answer. A refused runtime
build or replacement is reported by the runtime reload coordinator, and subsequent
commits can still refresh the services.

`stack dev <stack> --restart` first moves the clean worktree to the followed
ref's newest commit, then prepares dependencies, Expo, bundles and migrations on
it while the incumbent serves. A preparation failure leaves the incumbent serving.
Keep the worktree clean. Local edits and untracked files outside Git's ignore
rules refuse startup or advance. A refused checkout advance keeps the previous
checkout revision and records `runtime.committedHead.phase = refused` in
`stack info`. With `HAPPIER_STACK_BOARD=<board path relative to the primary checkout>`,
it also posts one URGENT to Systemic and the committing lanes. Stack info shows
`runtime.sourceMode` (`live`/`committed`) and `runtime.committedHead` for the
checkout. Read the component runtime state to see what's serving. A checkout that is not a linked
worktree is refused, so committed mode never runs the shared checkout. Web exports
stay on demand, built from the same stable path.

For a moving edit loop, use `hstack dev --watch`. Metro hot-reloads the UI
and the existing service watchers refresh the compiled daemon and server from
your checkout. Revision-pinned QA reloads use authored TypeScript. Reload with
the desired revision and overlay, and reload again after editing the overlay.
Stacks starting with `qa-` or `agent-qa-` select this mode by default. To
measure the compiled source runtime on a perf Stack, set
`HAPPIER_STACK_SOURCE_TREES=0` before reloading. `--source-after` keeps the
Stack's selected runtime mode.
A shared compiled daemon build can reuse sealed files from its previous selected
bundle when content and permissions match. Each revision keeps its own directory
layout and relative symlinks, including its plugin authoring packages, guest
installer payload and captured dependencies. Reclaiming either revision releases
its own links. A detached Session can continue reading its original bundle.

With authored trees, each host keeps one read-only base tree per revision, built once from the
revision's Git objects (`git archive` on the controller; a mirror host without Git
objects asks the controller for that archive), never from a working tree. A reload at
a later commit reuses the newest compatible base and applies that commit's
changed files plus the Stack's `--overlay` files to the Stack's own hardlink
clone; a package manifest or lockfile change builds a new base. Every revision, tree or bundle, runs on its own
lockfile's installation (`build/source_revision_install.mjs`): the checkout's
installation when its published dependency identity is the revision's, otherwise one
installation per identity per host under `source-revision-trees/installs/`, which also
generates the revision's Prisma clients (an older revision's Prisma 6 schema never meets
the checkout's Prisma 7). A bundle-path mirror without Git objects receives the revision
archive for that installation from the controller, and the installation stays while a
retained bundle names it. Server and daemon
run that clone from source and take no compiler admission. When the commit or
overlay touches plugin inputs, only the bundled-plugin derivation reruns for that
Stack. That derivation also writes each plugin package's ignored
`.happier-plugin/plugin.json` from the tree's own plugin sources (a Git archive
carries only the committed ones), so Plugin UI preparation finds every
manifest; a change to the generator itself builds a new base. Each reload prepares a new tree beside the running one; `stack stop`
(including a restart's stop) releases every tree except the selected one, and a
base no Stack tree references is deleted (the newest base per host is kept). QA Stacks
use the shared Expo producer or adopt the shared web export for the named cut.

Native runtime support (packaged Provider runtime binaries, process-custody
helpers, the Iroh addon and Session holders) comes from the daemon support owner,
built from the tree's own sources once per support identity per host and
hardlinked into the tree's `apps/cli/tools/unpacked` and
`packages/iroh-native/native`. A base mounts a hardlink snapshot of the
checkout's installation (one per dependency identity per host), so a running
tree keeps its packages and keeps admitting Agent launches when HEAD moves or
the checkout reinstalls; it changes only when the Stack reloads. A base never
takes another lane's untracked authored file, even under a package's shipped
`files` directory. A locally
started server waits for readiness within the server readiness budget
(`HAPPIER_STACK_SERVER_READY_TIMEOUT_MS`, default 10 min), the owner `dev` and
remote placement also read: a cold tree server compiles its source on start.

A terminal `stack stop` releases the cancelled reload's rollback pin. A
replacement awaiting activation and running processes still retain their bundles.

The repository producer builds an unbuilt revision once. Cold revision and
checkout captures share its build lease through publication and retirement, so
their payloads cannot grow concurrently. Consumers adopt completed captures
with matching inputs without waiting for this lease. `--source-after=<ISO timestamp>` remains
accepted as an additional capture-time boundary. Preparation still
checks the replacement and the existing restart owner performs cutover. Startup
and verification still run after fast adoption.
Before cutover, daemon replacement admission requires its bundled-plugin
publication failures to be empty or unchanged from the incumbent. Missing or
malformed replacement evidence, or a changed failure list, refuses preparation
and retains the incumbent with the reason.
The replacement daemon's existing readiness wait also requires its new log to
show `Machine registered` without `registration unavailable`, and its loaded
Agent catalog count to be at least the incumbent's. A failed check reports
`NOT_READY` with the reason after cutover. Bundled plugin publication refusals name each failing plugin and diagnostic code, omitting diagnostic messages and paths. The lead re-adopts the previous green
capture; this does not provide automatic rollback or overlapping handover.
Execution hosts have no Git metadata: the controller ships a description of the
selected revision to each host's reload worker, which deletes it after use.

For shared QA, borrowed Expo serves the producer's committed checkout. To
verify an App change, have the producer load the commit that carries it, then
reopen the browser and verify the loaded App revision and the intended Home.

On 2026-12-22, signed Team Sessions and Machine Setup overlapped on Metro `5fb07b46af813cbc` while an unrelated dirty [Services manifest](../../cli/assets/bundled-plugin-manifests/machine-services.json) broke native Discovery.
Team Sessions cold-opened that bundle. Machine Setup hard-reopened on `c7dd8ac0ea6fad50` and still showed the archived preset.
The [QA board readbacks](../../../.project/plans/2026-10-26-implementation/BOARD.md) are at 13:57, 13:59, 14:01, and 14:02 UTC.

A source Stack using `--ui=export` adopts the shared export for its named cut
and matching overlay. The export reads the Stack's server tree, which keeps
its selected inputs while it waits for admission, including generated UI inputs
such as vendored `public/` assets.

Every verdict includes elapsed milliseconds. `NOT_READY` identifies the failing
check and its evidence; `READY` includes the component identities. Verification
compares the daemon host's managed CLI binary before and after reload when
a pre-reload identity is available. If the binary disappears or changes,
verification returns `NOT_READY`. A source stack with confirmed absence of
a managed CLI before and after reload can pass using its retained CLI. Other
stacks require an identified managed CLI after reload. A missing pre-reload
identity records `baseline: unavailable`. Selected and loaded runtime identities
must still match. Verification does not update that installation. A missing sign-in,
pending readiness, unavailable browser pool, or failed render returns
`NOT_READY` with a nonzero exit status and leaves the existing lifecycle owner
in control. Re-run after resolving the reported prerequisite. `--verify`
cannot be combined with the existing `--json` dry-run option.

For a server-only CPU profile in 0.3 development, run `hstack stack start <stack> --runtime=source --restart --server-cpu-prof`. Local and remote source servers receive `--cpu-prof --cpu-prof-interval=10000 --disable-sigusr1`; startup prints the serving host's output directory, `<stack-state-root>/logs/server-cpu-prof`. On POSIX, finish the capture with a normal `hstack stack stop <stack>` or the next normal restart: after shutdown hooks complete, the server exits normally so Node writes the `.cpuprofile`. Forced termination, including SIGKILL and Windows tree termination, does not guarantee a profile. This opt-in is not saved in the Stack env or runtime selection; pass it again for a later start. Daemon and CLI processes do not receive the Node flags. Native runtime snapshots do not support this switch.

`hstack stack start exp1 --runtime=source --ui=export --restart` prepares the
replacement server, daemon and web export while any running incumbent keeps serving.
The source selection owner checks the daemon command loader, boots the server
against scratch SQLite or PGlite data on an available loopback port, and checks
the export's entrypoint and referenced files. Preparation runs on each service
host under the existing resource admission policy. Use `--verify` to check
rendering in the browser after the replacement starts. Smoke uses only scratch
database storage.
For a light server backed by PostgreSQL, smoke starts a scratch PGlite database
served over the PostgreSQL wire protocol (the server's own framed socket server),
then runs the replacement's migration deploy and server boot against it with the
Stack's database credentials removed, and requires canonical `/health`. This
proves the replacement's driver, migrations and boot, not the Stack database's
connectivity or data.

When a module load or bundle fails, the existing refusal reports
`firstFailingModule`, `entryGraph` and `component`. A compiler or runtime probe's
module location takes precedence. If it has no location, preparation reuses that
component's `check:entry-loads` graph once after the failure. Successful reloads
do not run this additional diagnostic. The fields survive remote preparation
and appear in the one-line refusal, startup/reload log and
`stack info --json` under `runtime.sourceReload`.
The refusal retains the original failure code, including a loader code such as
`ERR_MODULE_NOT_FOUND` behind a preparation process's numeric exit status.
Later dependency drift does not replace a failed preparation's cause.

Before activating an SQLite or PostgreSQL server replacement, reload runs the
canonical migration deploy against that stack's own database. An explicit
reload performs this preflight even when ordinary-start migrations are disabled.
A deploy failure retains the incumbent and reports its refusal code and
`failedMigration` when the migration executor identifies the failed SQL. A
connection or setup failure is reported without guessing a failed migration.

A shared-database consumer only reads the source database's migration ledger.
Every pending migration appears in `missingMigrations`, alongside `sourceStack`
and code `ESHAREDDBMIGRATIONSMISSING`; unavailable ledger evidence reports
`ESHAREDDBMIGRATIONSTATUSUNAVAILABLE`. Ask the named source stack's owner to
deploy, then retry the consumer reload. A QA stack never deploys or repairs the
shared development database. PGlite keeps its existing exclusive migration path
after the incumbent releases the data-directory lock.

Only successful checks permit selection and the existing restart owner's
cutover. Startup then reuses the checked bundles and export. Failed or cancelled
preparation leaves cutover untouched. Build and smoke failures also preserve the
previous selection. A failed start identifies when there was no running
incumbent at startup. `stack info` reports `runtime.sourceReload`, including the
failure and its `run.reload.*.log` path. The reload retains diagnostics even if
the terminal output reader disconnects. For unattended starts under systemd,
direct output to the service journal and use `journalctl` to follow it
independently. Selection and loaded process identity remain separate facts.

A committed-cut reload waits while an undeclared `pnpm-lock.yaml` or
`pnpm-workspace.yaml` differs from HEAD in the controller checkout. The reload
names the changed file and resumes when the inputs match HEAD. Ctrl-C or a
terminal stop cancels the wait. If a dev-target mirror's only conflict is an
ignored `node_modules` under a removed package, preflight removes that artifact
and rechecks synchronization. It refuses repair when the replica directory
holds authored content or the controller still names the package.

A named Stack can set `HAPPIER_STACK_COMMITTED_TOOLING_REPO` to a
checkout with installed dependencies. Reload uses that checkout for the launcher
and its source loader. `HAPPIER_STACK_REPO_DIR` still selects the product source
and can point to a sparse checkout.

A placed `--rev` preparation runs Stack tooling from the controller's committed
revision. The `--rev` value selects the product source separately. Each execution
host reuses the exact published dependency installation for the tooling revision.
If it is missing, preparation reports the dependency identity and its publication
command before cutover. Run that command from the controller checkout. It
publishes the installation once on the selected execution host and checks the
requested identity against the committed inputs before invoking the installer.
The runtime selection retains that committed tooling with the server or daemon
it started. A placed rollback uses the incumbent selection's tooling, and a
named daemon start uses the selected daemon's tooling. Existing active and
rollback selections keep their tooling available through dependency refreshes.

The incumbent serves through dependency refresh and the sync flush of each
placed target. The cutover then retires the incumbent, starts the prepared
replacement, and waits for its readiness. Activation records the selection it
replaces (`source-runtime/rollback.json`), and retirement keeps that
revision's tree. If the replacement fails to start or become ready after
retirement, the controller's restart owner selects the incumbent revision
again (on each execution host too) and restarts it once. It reports
`ESOURCERELOADROLLEDBACK` after confirming readiness, or
`ESOURCERELOADROLLBACKFAILED` if the incumbent fails to reach readiness. If the
incumbent runner stays alive past its readiness budget, the failure carries
`ESTACKREADINESSPENDING` and the runner continues starting. A live replacement
that exhausts its readiness budget stays pending. A successful reload releases
the controller's rollback record. The controller and execution hosts retire
obsolete server and daemon trees once the replacement is ready. A tree stays
on disk while a Stack on the host selects it, a rollback record names it, or
a live process uses it. The execution host keeps its rollback record for the
previous revision until that Stack's next reload.

A successful source daemon start or Session-preserving restart clears a retained
daemon reload refusal after the loaded identity is confirmed. It preserves a
refusal for another component and any refusal whose selected daemon generation
has not loaded.

Finite web exports capture authored inputs and share installed dependencies.
Metro includes the real installed module roots, including workspace-local
dependencies mounted into the capture. A failed export counts as source drift
only when input bytes changed during that attempt; an unchanged-input failure
returns its diagnostic instead of waiting for source edits.

A remote runtime failure retries through this preparation path against the
synchronized current source. Readiness must come from the successor runtime
owner, even when it uses the same bundle. Remote workers launch the existing
background Stack owner and observe its runtime-state and log publications;
an SSH disconnect cannot terminate that owner. Transport-only SSH or tunnel
loss uses the existing reconnect path, verifies health and selected/loaded
identity, and reattaches without startup, retirement or source capture. If the
runtime is gone after SSH loss, recovery restarts its recorded source selection
with `--reuse-source-runtime`. Local source recovery also accepts this flag with
`--runtime=source --no-dev-targets`; the printed cleanup recovery command includes
these flags so it can reuse the retained capture after Stop clears runtime state.
Explicit Stop still retires the recorded owner,
and the owner-death watchdog still sweeps a runtime whose owner actually dies.

A source start superseded by a newer start is terminal for the older controller.
It closes its own SSH workers, forwards and owner-death watchdog without retiring
the replacement runtime or publishing another retry.

In 0.3 development, remote browser retirement runs the native process-ownership
helper without source-runtime bootstrap, mirror admission or dependency publication.
An unreachable host or missing retirement helper leaves cleanup unconfirmed with
`browser_cleanup_unreachable:<target>` and allows stop to proceed. The existing
sweep reclaims marked browsers on the next contact. A reachable helper's ownership
failure or invalid confirmation still prevents finalization; JSON and console
output retain its sanitized cause.

In 0.3 development, `stack info` observes remote relay runtime state through the
existing command transport without checking source-mirror readiness or forcing
a Mutagen flush. Browser start uses this same observation when resolving its
Stack URL. Relay preparation and source-consuming commands retain their source
freshness barrier.

Scan and transition problems block remote source-consuming dispatch, including `.project/` data
and captures. Refusals name the problem paths. Known transient races use the
existing fresh-scan recovery and require a clean result before dispatch; file
extensions and local file types cannot establish what a failed transition left
on the mirror. Excluded or malformed problem evidence, conflicts, disconnected
endpoints and incomplete synchronization cycles also remain blocking.

Write live or repeatedly rewritten captures to `.project/tmp/**`, a scratch
directory, or a Mutagen-ignored suffix under `plans/` (for example `.ndjson`,
`.jsonl`, `.png`, `.webm`, `.log`, `.trace` or `.har`). The existing ignore policy
also excludes `browser-diagnostics.json` and directories named `logs`,
`timelines`, `captures` or `tmp` anywhere under `.project/plans/`, regardless
of file extension. The source allowlist retains `.project/plans/`,
`.project/tasks/`, `.project/scripts/` and root `.project/*.md`; worker inputs
such as typecheck baselines, migration ledgers, briefs and lane configs remain
synchronized outside those excluded artifact directories. Status and dispatch
share one readiness policy. A missing staged file makes Mutagen schedule a
fresh cycle itself; the POSIX dispatch barrier continues these known transient
cycles until clean and remains cancellable. Candidate probes observe this
recoverable state without flushing unselected mirrors. Stopping the writer can therefore
restore readiness without a reset. If a source problem persists, `hstack dev-targets sync <target>` owns
the explicit fresh scan and still requires a clean result.

Use `local` placement for services on the controller. A separate mirror on the
same host must remain outside the authoritative checkout: the synchronization
producer rejects equal, nested or enclosing destinations before creating a mirror,
including symlink aliases. Identical paths on different hosts remain valid.

During preparation, source-stack health reports `runtime_preparing`; after
selection it reports `runtime_identity_pending` until the replacement identity
is loaded. A healthy response from the incumbent alone cannot confirm the
replacement. Lost remote daemon transport reports `daemon_unknown` and retains
the recorded loaded identity; its target lifecycle phase remains visible in
`stack info` until readiness or retirement is confirmed.

The daemon check runs `daemon --help` in an empty temporary CLI home: it takes no
daemon lock and registers no second Machine. It detects broken imports and
command loading, but cannot prove authenticated Machine registration or code
executed only after daemon startup. The `--verify` browser check covers initial rendering,
script delivery and boot exceptions, not later authenticated routes or tooltip
interactions. Full-server infrastructure and external PostgreSQL/MySQL smoke
databases are not provisioned by this path. Full-server and MySQL reloads fail
before retirement; light PostgreSQL reloads use the scratch PGlite health smoke.
The smoke reuses the real launch's existing master secret through its shared
database environment owner before replacing database and file paths with scratch
locations. It neither creates a secret nor passes source-database references to
the smoke server.
The complete named-Stack cutover remains a manual validation step for the
operator applying these development tooling changes.

### Daemon-only source reload (0.3 development)

To restart just the daemon on a running source-snapshot Stack, use this command.

```bash
node ./apps/stack/scripts/repo_local.mjs stack daemon exp1 restart --runtime=source --json
node ./apps/stack/scripts/repo_local.mjs stack info exp1 --json
```

On a revision-pinned Stack, both the default daemon and named identities
relaunch the selected source. Reload the Stack to change its revision or to
recover a missing authored selection.
On a live checkout, the daemon commands use the Stack's source runtime by
default. Start and restart prepare current daemon and plugin code. Status
uses the retained CLI, or reports from daemon state if the source bundle has
been reclaimed. Stop can use retained process custody in that case. Restart
follows the observed daemon host and uses authenticated `/restart` with an
empty body to preserve Session runners. The
server and UI keep running. Confirm daemon readiness and require its selected
and loaded identities to match. The incumbent needs the source-selection
resolver. Older loaded daemons need one owner-controlled initial load before
they can load newer source through `/restart`.

Source reload verification also reports `participants`: the default daemon and named CLI identities recorded by the Stack daemon lifecycle commands or observed running in its identity homes. Inactive homes without recorded lifecycle intent are omitted. Each running participant reports its loaded bundle identity and source-capture time. A different selected bundle yields `participant_source_stale`; missing bundle evidence yields `participant_source_unknown`; unavailable control yields `participant_unavailable`. These make the verdict `NOT_READY`. An identity deliberately stopped by its owner is exempt only when observed stopped; a still-running participant reports `daemon_stop_incomplete` with its loaded identity and source time. A refused stop retains its typed reason in the reload verdict.

Refresh a named participant with the same command and `--identity=<name>`, then verify the Stack again. In 0.3 development, named identity `start` and `restart` reuse the launch selected in the Stack runtime record, including with `--runtime=source`; a newer completed producer capture does not change that selection. The default daemon command continues to select a source capture. A standalone daemon started with a separate home outside Stack commands is not registered with the Stack; its QA owner must refresh it separately. The Stack does not discover external homes or assume their lifecycle ownership.

For an exported-UI-only change, use `node ./apps/stack/scripts/repo_local.mjs stack build exp1 --web --runtime=source --json`. This follows the observed server host and replaces its served export through the existing publication owner, keeping the server and daemons running. Reload the browser after publication. These component commands report their own results; they do not run the full reload READY verification. `stack runtime activate --web|--server|--daemon` selects native artifact snapshots and does not restart running source components.

Select `--ui=borrowed` at source startup to use the producer named by
`HAPPIER_STACK_EXPO_SOURCE_STACK`. Reopen the browser after the producer loads
a new App revision.

On a revision-tree source Stack, include `--managed-guest` on the reload when the daemon will install a source-built CLI into a managed guest. Ordinary daemon reloads skip the native guest payload. Source Homes configured to export guest CLI archives build them after they start: guest setup refuses with `guest_payload_missing` until the Server log shows `[guest-package] ready`.

Native development reloads check the served iOS and Android Metro JavaScript with the React Native installation’s pinned Hermes compiler before publishing readiness. A rejected bundle reports `EHERMESBUNDLE`, the platform and bundle position, and the original module when Metro supplies a matching source map.

### Move a web-only Shared Expo producer to an exact dev-target checkout

Use a clean detached checkout with the completed Stack dependency install for the
selected commit. Keep that checkout fixed while Metro serves it. On the target,
use the selected dev target's CLI home, the same name as the controller's target
registry, and an existing QA Home URL reachable from the target:

```bash
export HAPPIER_STACK_STORAGE_DIR="$TARGET_CLI_HOME/stack-state"
STACK="$PINNED_TREE/apps/stack/bin/hstack.mjs"
PRODUCER=shared-expo-next
"$STACK" stack new "$PRODUCER" --repo="$PINNED_TREE" --server=happier-server-light --db-provider=sqlite --no-copy-auth --non-interactive
"$STACK" stack env "$PRODUCER" set HAPPIER_STACK_RUNTIME_MODE=source \
  "HAPPIER_STACK_EXPO_PINNED_REVISION=$CUT_SHA" "HAPPIER_STACK_EXPO_DEV_PORT=$NL3_EXPO_PORT" HAPPIER_STACK_EXPO_HOST=localhost
"$STACK" stack dev "$PRODUCER" --background --no-server --server-url="$QA_HOME_URL" \
  --no-daemon --no-dev-targets --no-browser --no-watch
```

On a Linux or macOS controller, apply the exact producer to the running
web-only Shared Expo dev supervisor:

```bash
hstack dev-targets placement apply expo "nl3/$PRODUCER" --rev="$CUT_SHA" --stack="$SHARED_EXPO_STACK" --json
hstack stack info "$BORROWER" --json
```

Apply checks the worker's published revision and dependency install and waits
for Metro through the controller's loopback SSH forward before retiring the
previous owned Metro or tunnel. Existing borrowers keep the same producer
Stack name. Reopen browser routes that captured the previous port and verify
the actual Metro web bundle and the same QA Home. The returned port belongs to
the controller and the remote Metro port stays on the worker.

For a separate controller producer identity, start it with
`hstack stack dev "$STAGED_STACK" --background --expo-from="nl3/$PRODUCER" --expo-revision="$CUT_SHA" --no-server --server-url="$QA_HOME_URL" --no-daemon --no-browser --no-watch`.
New borrowers can select that Stack using `HAPPIER_STACK_EXPO_SOURCE_STACK`.

The live apply and retire commands require a controller supervisor started with
this tooling. A supervisor loaded before it was available reports
`EEXPOCONTROLUNAVAILABLE` through the placement request. The separately staged
producer remains available for a borrower rollout while the lifecycle owner
arranges the incumbent transition.

Run `hstack dev-targets placement retire expo --stack="$SHARED_EXPO_STACK" --json`
to retire only the current route. Retiring a forward leaves its independently
started target Metro available. Apply another staged producer to switch the
route again while the same controller supervisor remains running.

### Place QA browsers independently (0.3 development)

Set a browser pool without changing the stack's daemon placement:

```bash
node ./apps/stack/scripts/repo_local.mjs stack env exp1 set HAPPIER_STACK_QA_BROWSER_TARGETS=linux3,linux2
node ./apps/stack/scripts/repo_local.mjs dev-targets browser start qa1 --stack=exp1 --url=<qa-ui-url>
```

The browser selector compares current unreserved memory among those configured hosts for each browser lifetime. It writes no Machine pin and fails closed if no pool host is usable. When the browser setting is absent or empty, it retains the existing daemon-pool/default selection. Keep the foreground browser handle and interrupt it after QA to retire its browser, profile, and forwards. In 0.3 development, acquisition also requires a CDP WebSocket command response through the returned forward. A silent endpoint is retired after the default 30-second CDP attach window and replaced once before a handle is returned. Failed retirement stops acquisition; it never allocates a replacement beside an unconfirmed old browser. Loss of a managed browser's control channel also closes its browser and removes its owned temporary profile.

Browser IPC identities are bounded independently of the displayed lane name, so long lane names fit the macOS and Linux Unix socket limits. Launch and cleanup use the same internal identity. If both fail, the launch error remains primary and retains the cleanup error as its cause.

Host identity and memory observations run independently of heavyweight admission,
dependency preparation, and workspace synchronization. The exact read-only probes
use the executor's canonical observation policy; ordinary commands and browser
startup retain their source-readiness checks.

## Edit a stack (interactive)

To change server flavor, port, or repo worktree for an existing stack:

```bash
hstack stack edit exp1 --interactive
```

## Switch server flavor for a stack

You can change `happier-server-light` vs `happier-server` for an existing stack without re-running the full edit wizard:

```bash
hstack stack srv exp1 -- status
hstack stack srv exp1 -- use happier-server-light
hstack stack srv exp1 -- use happier-server
hstack stack srv exp1 -- use --interactive
```

## Switch repo worktree for a stack (`stack wt`)

If you want the **exact** same UX as `hstack wt`, but scoped to a stack env file:

```bash
hstack stack wt exp1 -- status
hstack stack wt exp1 -- use pr/my-ui-pr
hstack stack wt exp1 -- use default
```

This updates the stack env file (`~/.happier/stacks/<name>/env`), not repo `env.local` (legacy path still supported).

## Run the Happier CLI against a specific stack (`stack happier`)

If you want to run a `happier` CLI command against a specific stack (instead of whatever your current shell env points at), use:

```bash
hstack stack happier exp1 -- status
hstack stack happier exp1 -- daemon status
```

Stack shorthand also works:

```bash
hstack exp1 happier status
```

In 0.3 development, when the daemon is placed on a remote dev target, this
passthrough runs the CLI on that host with the target's stack identity and CLI
home. Output and exit status return to the caller. A recorded local daemon
placement takes precedence over a configured remote preference.

For routine commands on a source stack, use
`hstack stack happier <name> -- <args>`. To select the recorded source CLI
runtime explicitly, use `hstack stack happier <name> --runtime=source -- <args>`.
Bare `--runtime` selects source only when the daemon has a recorded loaded
source identity. Otherwise it requires a native runtime snapshot and can fail
while a source daemon is still reporting readiness. Use `--runtime=built`
to select a native runtime snapshot or `--source` to select checkout source
explicitly. Filesystem arguments to a remotely executed CLI refer to that
host's filesystem.

## Stack wrappers you can use

These commands run with the stack env file applied:

- `hstack stack dev <name>`
- `hstack stack start <name>`
- `hstack stack build <name>`
- `hstack stack doctor <name>`
- `hstack stack mobile <name>`
- `hstack stack eas <name> [subcommand...]`
- `hstack stack happier <name> [-- ...]`
- `hstack stack srv <name> -- status|use ...`
- `hstack stack wt <name> -- <wt args...>`
- `hstack stack tailscale:status|enable|disable|url <name>`
- `hstack stack service:* <name>`

Global/non-stack commands:

- `hstack setup-from-source` (recommended; installs shims/runtime and bootstraps the monorepo)
  - Deprecated alias: `hstack setup`
- (advanced) `hstack init` (plumbing: shims/runtime/pointer env)
- (advanced) `hstack bootstrap` (clone/install monorepo + deps)

## Services (autostart)

Each stack can have its own autostart service (so multiple stacks can start at login).

```bash
hstack stack service exp1 install
hstack stack service exp1 status
hstack stack service exp1 restart
hstack stack service exp1 logs
```

Implementation notes:

- Service name/label is stack-scoped:
  - `main` → `com.happier.stack`
  - `exp1` → `com.happier.stack.exp1`
- macOS: implemented via **launchd LaunchAgents**
- Linux: implemented via **systemd user services** (if available)
- The service persists `HAPPIER_STACK_ENV_FILE`, so you can edit the stack env file without reinstalling.

## Repo/worktree selection per stack

When creating a stack you can point the stack at a repo worktree:

```bash
  hstack stack new exp3 \\
  --repo=local/my-feature \\
  --server=happier-server
```

Worktree specs are interpreted relative to the workspace:

```
main                -> <workspace>/main
dev                 -> <workspace>/dev
pr/<...>            -> <workspace>/pr/<...>
local/<...>         -> <workspace>/local/<owner>/<...>
tmp/<...>           -> <workspace>/tmp/<owner>/<...>
```

So `--repo=pr/foo` maps to:

```
<workspace>/pr/foo
```

You can also pass an absolute path.

## Stack env + repo env precedence

On startup, `hstack` loads env in this order:

1. `~/.happier-stack/.env` (defaults)
2. `~/.happier-stack/env.local` (optional global overrides; prefer stack env for persistent config)
3. `HAPPIER_STACK_ENV_FILE` (stack env; highest precedence)

`hstack stack ...` sets `HAPPIER_STACK_ENV_FILE=~/.happier/stacks/<name>/env` and clears any already-exported `HAPPIER_STACK_*` variables so the stack env stays authoritative.

For a full explanation of the different folders/paths (`home` vs `workspace` vs `runtime` vs stack storage) and the exact env precedence rules, see: `[docs/paths-and-env.md](docs/paths-and-env.md)`.

Cloned-repo fallback (before you run `hstack init`):

1. `<repo>/.env` (defaults)
2. `<repo>/env.local` (optional overrides)
3. `HAPPIER_STACK_ENV_FILE` (stack env)

## Manage per-stack environment variables (including API keys)

To add/update environment variables in a stack env file from the CLI:

```bash
hstack stack env <stack> set KEY=VALUE [KEY2=VALUE2...]
```

In current development source, placed Stack starts send this stack env file's explicit entries, including secrets, through the SSH worker's standard input. Command arguments on the controller and worker carry no projected values. Inherited shell/global entries are excluded; target placement, identity, storage and ports are preserved. The controller file is authoritative for operator settings: deleting an entry, including deleting every entry, removes its worker projection at the next placed Stack start/restart. Arbitrary target-only hand edits are removed too. Tool-generated auth-seed policy, runtime selection and managed-infrastructure settings (including database and object-storage credentials) remain worker-local; the retained names are defined beside the projection in `scripts/utils/dev_targets/remote_commands.mjs`. Explicit projected values still update those defaults. Daemon-only commands retain the existing env. For placed source starts, the worker selects the committed tooling from its runtime selection. The controller and worker dotenv files cannot override that per-launch selection.

Set `HAPPIER_STACK_REMOTE_SERVER_ENV_FILE` or `HAPPIER_STACK_REMOTE_DAEMON_ENV_FILE` in the controller Stack env to reference an absolute dotenv path on the corresponding service host. Only the path travels to the worker. On each placed start or restart, that worker reads the file and merges its settings into its Stack env. Placement settings and entries already supplied by the controller take precedence. When a server and daemon share a worker Stack and both files supply an otherwise unset key, the daemon file takes precedence. Keep the referenced files readable by the worker account. An invalid, missing, or unreadable file refuses startup with `remote_stack_env_path_unavailable` and names the reference key.

SQLite `DATABASE_URL=file:...` values belong to the host that owns the retained database and are not projected from the controller. The target keeps its existing local database URL. Network database URLs, including PostgreSQL URLs, remain explicit operator settings and are projected.

Creating a placed Server Light Stack with PostgreSQL requires `DATABASE_URL` in the operator Stack env. The worker passes that projected value to Stack creation through standard input.

Known input-file settings (including `NODE_EXTRA_CA_CERTS`, scoped Git CA paths and `HAPPIER_MANAGED_NODE_BIN`) and `NODE_PATH` directories must be readable on the target; relative paths use its repository directory. Missing paths yield `remote_stack_env_path_unavailable` and stop lifecycle retries. A missing `HAPPIER_MANAGED_NODE_BIN` error names its configured target path and tells you to remove or correct the override in the controller stack env before starting again; it does not fall back to another runtime. Other file-setting failures name only the variable, keeping its value private. Provision files on the target and configure their target paths here; files are not copied.

To remove keys:

```bash
hstack stack env <stack> unset KEY [KEY2...]
```

To inspect:

```bash
hstack stack env <stack> get KEY
hstack stack env <stack> list
hstack stack env <stack> path
```

In 0.3 development, `hstack stack info <stack> --json` includes `database` with
`provider`, `sharedSource`, `sourceStack`, `filesBackend`, and `basis`. A provider
with basis `loaded-source-bundle` or `loaded-runtime-snapshot` comes from the
observed loaded server's metadata. Shared-source selection and file storage
remain configured facts, identified separately by `sourceStackBasis` and
`filesBackendBasis` when the provider is loaded.
Stopped stacks report `configured` identity through the runtime's shared-source
resolver on the server host. Missing metadata or an unreachable authority reports
`unavailable` and a null provider; it does not attest the raw consumer setting.

For shared-database consumers, `stack env <stack> list` keeps the saved provider
line and adds an adjacent note naming the source stack and its configured
effective provider. These identity projections never include database connection
strings or source-stack private environment values.

In 0.3 development, `stack info` also shows a `sharedDatabase` section for a
shared-database consumer or a source with configured consumers. It names the
`sourceStack`, this stack's `role` (`source` or `consumer`), and the other
running server `coWriters`. Each row includes `stackName`, `role`, `host`,
`loadedSourceIdentity` (or `loadedSnapshotId` for a native runtime),
`startedAt`, `sourceTime`, and `staleCoWriter`.

The section has basis `local-stack-state`: it reads the existing local stack
inventory and recorded remote service observations, without probing peer
servers or querying the database. Remote rows therefore reflect the last
locally recorded observation. `host` is the recorded server target, or the
local hostname; `startedAt` is the recorded runtime start time.
`sourceTime` comes from the matching immutable source-bundle record's
`sourceCapture.capturedAt`, or a native snapshot manifest's `createdAt`. Remote source
times travel with the target's existing runtime identity observation; a
controller's completion record never supplies a remote runtime's time. A pending
selection is never substituted for the loaded identity. `staleCoWriter` is
`true` only when a different loaded identity has an earlier known source time;
it is `false` for identical identities or a known equal/newer source time,
and `null` when the comparison cannot be established from local metadata.
These are informational observations and do not gate or restart a stack.
An own-database stack with no configured consumers has no such section.

In 0.3 development, successful source reload preparation prints one `PREPARED`
line with UTC `sourceTime` values, each component's `rev` (`<sha>[+overlay:<digest>]`, or
`checkout` for a capture without a revision) and captured `inputIdentity` values for the prepared
server, daemon and exported UI on that host. This confirms replacement preparation and selection; retirement and
runtime startup can still be pending. Use `stack info` to confirm healthy running
components and matching selected/loaded identities before replaying work.
The existing `source-runtime/reload.json` record retains those per-component
values as `sourceTimes` and `sourceCaptures` (including `revision` and `overlayDigest`). `stack info` shows the reload result and the currently
loaded components' times; JSON includes each available time under
`runtime.sourceRuntimeIdentities.<component>.sourceTime`. Split runtimes keep
their own times. The capture time is recorded when the authored input copy finishes,
before compilation; reuse preserves that original time and identity. A revision
can adopt a checkout bundle once its compiler inputs and dependencies match.
The reload reports the requested revision with the original capture time.
When a source start fails or is superseded, bundle retention runs after it
releases its preparation pins. Live processes and successor starts keep their
references. Later source edits belong to the next reload and do not invalidate
the captured build. Installed
dependencies remain shared and retain their dependency-publication checks. Older
completion records without capture metadata show an unknown capture time.
Retained remote observations produced by older tooling can still carry completion
times until the existing runtime observation is refreshed.

In 0.3 development, a shared-database consumer (SQLite or PostgreSQL) checks its
server's provider-specific migration catalog against the source database's completed,
non-rolled-back Prisma ledger before launching the server, including source reloads.
Missing migrations refuse startup with `ESHAREDDBMIGRATIONSMISSING`, the source stack
and missing names. The source stack's owner deploys them, or the migration author
reconciles retained development data under the repository's Compatibility rules;
the consumer never applies or repairs migrations. A source database ahead of the
consumer is accepted. Unavailable ledger/catalog access refuses with
`ESHAREDDBMIGRATIONSTATUSUNAVAILABLE`. This admission compares migration names,
not checksums or physical schema. Own-database stacks keep their existing migration
lifecycle. `stack info` remains an identity projection and does not query the ledger.

Notes:

- This is the recommended place for **provider API keys** the daemon needs (example: `OPENAI_API_KEY`).
- Changes apply on the **next start** of the stack/daemon. Restart to pick them up:
  - `main`: `hstack start --restart`
  - named stack: `hstack stack start <stack> -- --restart` (or `hstack stack dev <stack> -- --restart`)

Self-host shortcut (defaults to `main` when not running under a stack wrapper):

```bash
hstack env set OPENAI_API_KEY=sk-...
```

## Daemon auth + “no machine” on first run

In source development, the TUI keeps the server and Expo available while daemon credentials are missing, so its `a` login action can complete. The daemon waits for authentication before starting; the development runner checks again after credentials are created.

In 0.3 development, a remote source-snapshot or controlled daemon keeps its sign-in in the target's retained Stack home across controller restarts. A controller credential can seed that home, and an authenticated target keeps its own sign-in. If authentication is missing, `stack info` reports `sign-in required`. A Home profile refresh that the CLI refuses with `not_authenticated` settles the same way: the daemon is not started, its log keeps the typed refusal, and the server keeps serving. Sign in on the daemon host with `hstack stack happier <stack> -- auth login`. Readiness resumes without restarting the healthy services.

In 0.3 development, daemon readiness checkpoints continue while the start wrapper or daemon remains live, including before it writes its state file. Shutdown cancels and joins the owned start wrapper. A failed `hstack stack daemon <stack> start` or `restart` exits nonzero; a returned startup failure produces `ok: false` with its reason in JSON mode. The long-running TUI can remain available after the attempt fails.

On a **fresh machine** (or any new stack), the daemon may need to authenticate before it can register a “machine”.
If the UI shows “no machine” (or the daemon shows `auth_required`), it usually means the stack-specific CLI home
doesn’t have credentials yet:

- `~/.happier/stacks/<stack>/cli/access.key`

To check / authenticate a stack, run:

```bash
hstack stack auth <stack> status
hstack stack auth <stack> login
```

For a named daemon-only Stack, set `HAPPIER_SERVER_URL` in the Stack's `env`
file to use that Home for login before the daemon starts. If the Home's public
address differs, set `HAPPIER_PUBLIC_SERVER_URL` in the same file. A verified
running endpoint takes precedence.

Notes:
- You can run **multiple daemons for the same stack** on **different accounts** using `--identity=<name>`.
  - `default` (no flag): `~/.happier/stacks/<stack>/cli/...`
  - `--identity=account-b`: `~/.happier/stacks/<stack>/cli-identities/account-b/...`
- To authenticate an identity without auto-opening a browser, use `--no-open` (it prints the URL so you can open it
  in the browser profile/incognito window you want):

```bash
hstack stack auth <stack> login --identity=account-a --no-open
hstack stack auth <stack> login --identity=account-b --no-open
```

- To start/stop an identity’s daemon explicitly:

```bash
hstack stack daemon <stack> start --identity=account-a
hstack stack daemon <stack> stop  --identity=account-a
```

In 0.3 development, `hstack stack daemon <stack> stop` keeps that identity's
daemon stopped until an explicit `start` or `restart`. The stack's server and UI
keep running. Owner intent is retained in the existing `stack.runtime.json`,
so reinstalling the supervisor does not clear it. Unexpected daemon exits still
use normal crash recovery. `hstack stack info <stack>` reports
“daemon stopped by owner” for the default identity while it is stopped.
Commands follow the observed daemon host. Existing supervisors must load the
updated Stack tooling before this behavior is available.

A plain `stop` preserves Sessions across daemon downtime. To end the Sessions
the daemon hosts and stop a named fixture identity, use:

```bash
hstack stack daemon <stack> stop --identity=account-a --retire --json
```

The command starts the same identity if its daemon is offline so it can recover
its Sessions. The product daemon reports per-Session results and begins shutdown
after a complete drain. A non-zero exit means retirement is unconfirmed. If
Session cleanup is incomplete, the daemon stays running so the cleanup can be
retried. The `default` identity is excluded from retirement.

- For the **main** stack, use `<stack>=main` and the default `<port>=3005` (unless you changed it).
- If you use Tailscale Serve, `HAPPIER_WEBAPP_URL` should be your HTTPS URL (what you get from `hstack tailscale url`).
- Logs live under:
  - default identity: `~/.happier/stacks/<stack>/cli/logs/`
  - named identities: `~/.happier/stacks/<stack>/cli-identities/<identity>/logs/`

## Runner log disk budget (0.3 development)

Background `start` and `dev` runners watch their own `logs/run.<timestamp>.log`
or `logs/dev.<timestamp>.log`. The retention owner rotates when a file grows
past 64 MiB, half its existing 128 MiB historical-log budget. It saves the most
recent 64 MiB in `<runner>.log.1`, truncates the active file in place and writes
a `runner log rotated` marker. Existing inherited stdout/stderr descriptors and
`hstack logs --follow` keep the same file and inode.

The same retention owner counts rotated segments in its eight-file / 128 MiB
history budget, giving one active runner a 192 MiB steady-state disk budget.
Writes arriving before the filesystem notification is handled can temporarily
exceed the threshold. Copy/truncate is diagnostic best effort: output written
during the copy/truncate window can be lost. History is not a transcript or an
audit trail. Unrelated logs and explicitly preserved live runner files remain
outside this budget. The existing exception retaining one oversized newest
historical file still applies until bounded rotation produces newer history.

Rotation starts with newly launched runners; restarting existing stacks is an
operator decision. Watcher or rotation errors emit a warning and stop that
watcher rather than interrupting the Stack. Inspect the warning and resolve the
filesystem problem before the next launch.

Stack server logging defaults to `warn`, honors explicit logging overrides,
and uses the server's configured `HAPPIER_SERVER_LOG_FORMAT`. Enabling
`HAPPIER_WEB_LATENCY_TRACE=1` with debug logging retains request/Action summaries
and failed spans; successful database span detail requires `trace` logging.

## JSON mode

For programmatic usage:

```bash
hstack stack list --json
hstack stack new exp3 --json
hstack stack edit exp3 --interactive --json
```
