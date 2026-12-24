# Testing

This document records the repository-level test lane map and placement conventions. For workflow details, use the repo skill `.agents/skills/happier-testing` and the development guide at `apps/docs/content/docs/development/testing.mdx`.

## Top-level lanes

The development release admission runs at 00:17 UTC; full scheduled CI starts at
03:43 UTC, extended database tests at 04:00 UTC, and stress tests at 04:30 UTC.
The scheduled CI workflow remains the sole full UI E2E nightly owner; this timing
change does not change the selected nightly suites. Explicit release validation
uses the existing all-lane CI summary; 0.3 has no separate `unit-summary` jobs.

Canonical lanes:

- `pnpm run test` — fast unit lane across apps.
- `pnpm run test:import-cycles` — CLI runtime import-cycle guard, also enforced by the CLI unit lane.
- `pnpm run test:integration` — orchestration-heavy app integration lane.
- `pnpm run test:e2e:core:fast` — default local core e2e loop.
- `pnpm run test:e2e:core:slow` — long orchestration core e2e.
- `pnpm run test:e2e:ui` — Playwright UI/browser e2e exercising real UI + server + CLI/daemon flows.
- `pnpm run test:affected -- <files> | --commit <sha>` — the core-e2e, ui-e2e, contract and owner unit tests whose import graph (Vitest related mode) reaches the named files, run through each suite's runner. v0.3 CI runs the same selection per push (`e2e-core`, `journey-ui`, `journey-agents`, `journey-providers`); agent files use `test:agents`, while provider matrix entries carry explicit scenarios and the canonical stub PRESET/TIER. The selector bridges spawned CLI/daemon/server and fixture executable paths that Vitest cannot import, deriving scenario IDs from the existing stub registries. CI also runs the core journeys (`CORE_JOURNEYS`: sign in, connect a computer, send and read a reply, reconnect) for every product change. Vendor-backed presets remain opt-in; the full suites run nightly on v0.3, dispatched by the default branch's schedule.
- `pnpm run test:agents` — executable Agent runtime contracts; opt-in/flag-driven. The historical script name is retained for runner compatibility and does not refer to first-class model Providers.
- `pnpm run test:db-contract:docker` — server DB contract via Docker.
- `pnpm run test:plugin-platform:source` — current-source Plugin Platform owner contracts and public-only external-author/runtime fixtures. It never packs or installs an SDK, UI, CLI, or plugin archive.

Use the smallest relevant subset during RED/GREEN loops. Before handoff, run the touched package typecheck/build-enforcing lane and at least one broader relevant lane when shared contracts are touched.

In 0.3 development, `createLightSqliteHarness` and process-based server-light
tests share the migrated-template owner in
`packages/tests/src/testkit/process/serverLightTemplateCache.mjs`. Its typed
JavaScript boundary supports the Server compiler's package root. Each harness
copies a template into its own disposable directory before opening Prisma;
Account rows, auth initialization and file storage remain local to that harness.
Schema and migration contents determine the template key, including an explicitly
selected predecessor migration directory. The existing
`HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR` override also applies to in-process
harnesses; failure-path tests that need to run migrations use a fresh cache root.
For timed tests that start multiple migrated SQLite copies, [warm the template
inside the exact-tree phase](#warm-sqlite-templates-for-timed-exact-tests).

Build fixtures at the producer boundary. For a read-only historical quota check,
use a row created by the released quota writer and pass it to the current reader
without rewriting it. For a signed pairing fixture, use the existing
recovery-backed pairing flow to produce the signed evidence. For an endpoint
lookup, publish the descriptor through the real owner and read that descriptor
through the path under test.

Cross-component composition tests that import another app's source use the existing `.composed.` filename segment. Preserve the lane suffix around that segment: for example, `feature.composed.test.ts` remains in a unit lane, while `feature.composed.integration.spec.ts` remains in an integration lane. Composition-only support modules use the same segment. Package TypeScript projects exclude `**/*.composed.*` so a package compile does not absorb another app's source graph; Vitest configs continue to select the files by their unit, integration, or database-contract suffix. Shared non-test contracts belong in a shared package instead of using the composition-test exclusion.

In 0.3 development, the shared finite compiler partition owner also includes
imported authored JavaScript sidecars when the package enables `allowJs`.
Dependency runtime JavaScript stays outside authored emission roots, including
ambient declarations that self-reference their package's runtime subpaths.
The public check derives these inputs without rewriting tracked membership lists.

In 0.3 development, an explicit single-source-file `--noEmit` check through
`scripts/workspaces/runTypeScriptCli.mjs` uses the existing `runtime-build`
admission class for one imported graph. It does not use a focused-test
reservation: one source file can import a large graph. Package/project checks
and multiple-source-file requests retain their existing classes.

The public UI typecheck generates typed routes with the installed Expo generator and
Metro exclusions into `.project/tmp/typecheck-declarations/projects/apps/ui/tsc/router.d.ts`. All finite
partitions, including CLI's referenced UI declarations, consume this compiler-owned
input; Expo's live `.expo/types/router.d.ts` remains the editor/watcher's output.
This also lets these checks run without an Expo server or a synchronized
`.expo` directory.

The SDK's native API-surface suites can run from source with
`./apps/stack/bin/hstack-exec -- node --import tsx --conditions=happier-source --test packages/plugin-sdk/scripts/apiSurfaceCli.test.mjs packages/plugin-sdk/scripts/apiSurface.test.mjs`.
That explicit source condition skips workspace package-dist preparation while
retaining compilation admission for the suites' real TypeScript programs.
Their publication fixtures prepare their own scratch-package declarations.

In 0.3 development, `pnpm --filter @happier-dev/cli run test:unit src/api/artifacts/accountArtifactStore.test.ts` forwards the file selection through the routed script chain and runs it once. Explicit runner arguments, including file and test-name filters, bypass automatic sharding and the unit lane's unrelated native checks. An unfiltered unit run retains its shard/CI-part selection, native script tests and import-cycle guard. CLI unit aliases use source-test preparation. Explicit requests for up to ten existing test files use `focused-validation-cli` (2 GiB, the recorded single-file peak); the complete lane uses the existing compilation envelope because it executes real compiler owners. Focused compiler-consuming requests use the explicit compilation-class wrapper inside a routed outer `hstack-exec` command, never a controller-local admission implementation.

The UI aggregate `test:local` rejects file arguments before starting the suite. From `apps/ui`, run `../stack/bin/hstack-exec -- pnpm exec vitest run <files>` for focused Vitest tests or `../stack/bin/hstack-exec -- node --test <files>` for native Node tests.

From `apps/server`, run `../stack/bin/hstack-exec --script=vitest:local run --config vitest.config.ts <files>` for focused Server Vitest tests. This uses the Server source test preparation and forwards the file paths to Vitest. The aggregate `test:local` runs the full unit suite and its native checks. Its shell chain forwards trailing arguments to the native checks.

Stack unit tests also accept explicit files: `pnpm --dir apps/stack run test:unit scripts/utils/test/test_collection.test.mjs`. Paths are relative to the Stack package, or absolute. The selection uses the normal preparation, serial Node runner and isolated Stack environment; missing files, directories and integration-test files fail rather than falling back to the full suite. With no files, the command keeps its complete unit-test collection.

From the repository root, `pnpm run test:unit apps/stack/scripts/utils/test/test_collection.test.mjs` routes repository-relative or absolute files to their owning unit-test workspaces. It forwards each workspace's files to its existing test command and retains that command's build/check prerequisites. A selection of Server Vitest unit files uses the focused Server command above. Unselected workspaces are skipped and duplicate paths run once. The root command rejects missing files, directories and paths outside its unit-test workspace inventory before dispatch. With no files, it retains the complete root unit-test lane.

Source-test tool requirements come from the selected package's optional
`package.json#happierSourceTestTools` array of executable names, for both direct
Vitest and package-manager requests. An absent declaration adds no prerequisite;
a malformed present declaration fails visibly. Current CLI source declares Go.
Routed `packages/tests` Vitest source tests that opt into the CLI source
entrypoint also consume the CLI's tool declaration and prepare its host custody
executables before the test runner starts.
For focused runs, a suite whose fixture launches the CLI from source can declare
this dependency with `// @happier-test-preparation host-native` on its first
line. Pass the suite's file path in the Vitest command after `--` in
`hstack-exec` or the exact-tree runner. For a broader selection through `vitest.core.config.ts`,
use `env HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1` when it runs source
daemons.

From the coordinating checkout, route a literal suite from a sparse lane with
this command.

```bash
./apps/stack/bin/hstack-exec --repo="$lane_path" --cwd=packages/tests -- \
  node scripts/run-vitest-with-heartbeat.mjs --config vitest.core.slow.config.ts \
  suites/core-e2e/databaseWorkbench.managed.F4.composed.slow.e2e.test.ts
```

The heartbeat wrapper retains its composed validation class and keeps the
worker's writer through global setup. A suite that needs an additional host
executable declares it on its first line, for example
`// @happier-test-required-tools docker`. Put the tool declaration after the
preparation declaration when the suite uses both.

On POSIX, public source-test preparation (`prepareNativeCustody` in
`apps/cli/src/test-setup.ts`) makes this Machine's Go process-custody helper and
Rust Session holder current, each keyed on its recorded input identity and output
digest. It logs one line per artifact, `[native-custody] <artifact> current|rebuilt
<ms>ms`, where the time includes the build's `native-custody` admission wait. A Session
holder build runs under its publication lock, so concurrent preparations of
one checkout build stale inputs once and the others then find them current. The
Session target artifacts (the Linux musl holders and target custody helpers, two
cross builds each) are prepared only when the Vitest selection can include a
placed-Session test (`SESSION_TARGET_TEST_FILES` in
`apps/stack/scripts/utils/dev_targets/compiler_test_suites.mjs`; whole-suite,
directory and name-only selections include them). This includes the slow core
Docker Sandbox journeys when they launch a source daemon. Such a test calls
`assertSessionTargetArtifactsCurrent` and refuses stale artifacts itself. Source
global setup only consumes this Machine's prepared executables and fails visibly
if one is missing or stale; it does not compile again. Windows source global
setup retains native preparation because its public wrapper has no preflight.
Artifact-consuming CLI Vitest validation retains its payload lease; source unit
runs still do not build full CLI `dist`. Generator-only checks do not acquire this CLI lease.
`createProcessCustodyFixture` copies that prepared executable rather than
starting another compiler inside a test body or hook.

In 0.3 development, package-manager workspace aliases resolve their component
through the selected workspace manifest before preparation and payload admission.
`HAPPIER_EXEC_CONFIG_PATH` is an explicit execution-policy override and must be
absolute. In 0.3 development, `hstack dev-targets path`, `show`, and configuration
mutations (including `placement set`) use that same file. An explicit `--stack`
combined with the override is rejected before reading or writing configuration;
unset the override to select a named stack. An inherited `HAPPIER_STACK_STACK`
only supplies the default stack and does not displace the override.
When selecting command execution policy, POSIX native and JavaScript
dispatch validate that file through the canonical configuration loader; a relative, missing, unreadable
or invalid override fails without default discovery, even with a warm projection.
The cached native projection must name that same canonical absolute configuration
path; a neighboring file's projection is regenerated, not borrowed. Valid explicit
configuration keeps its own remote/local fallback policy and does not require
default-discovery HOME/storage settings. Ordinary
discovery without an override retains the warm native path. Runtime/service
placement continues to read its selected Stack's configuration.
Implicit discovery also honors source-path provenance when present; older implicit
projections without that field keep their existing warm behavior until refreshed.
For example, a root `pnpm --filter @happier-dev/server run build` prepares Server's
workspace prerequisites before reserving the build's compilation capacity.
Manifest traversal follows repository-local `--cwd` and workspace references,
including lifecycle hooks: Server's prebuild and Plugin UI's public SDK
toolchain check finish before the canonical TypeScript leaf admits compilation.
Unresolved, cyclic or outside-repository script graphs retain conservative
outer admission instead of assuming that a leaf owns it.
An authenticated inherited workspace publication lease cannot wait for capacity
or a foreign producer while holding that resource. Native and in-process
preparation use the existing custody owner to
enforce this ordering. Simulated independent workers in tests use
`buildNativeAdmissionFixtureEnv` so the containing suite's real custody does not
cross their physical-worker boundary.

## Choose checks by the changed contract

### Fresh entry graph loads (0.3 development)

Run `pnpm run check:entry-loads` from the root
to load daemon, CLI, Server, UI catalog, SDK browser, Stack browser-start preflight
and cycle-sensitive Protocol schema graphs in separate fresh processes through hstack-exec AUTO. Each JSON line names the graph, source entry,
status, elapsed milliseconds and, on failure, the first module location and typed
loader error. Any failed graph makes the command exit nonzero; other graphs still run.
The existing root-script equivalent is `pnpm run exec -- node apps/stack/scripts/perf/entry-load.mjs`.
The command reads current source without rebuilding shared outputs. It reuses the
CLI source preload, Server's import-only startup path, the UI catalog's platform
harness, and the import-only phase of the SDK's browser bundle/evaluation validator. It does not start Stack
services or request a shared Metro bundle. The browser-start graph runs the real
`repo_local.mjs dev-targets browser start` wrapper with `--dry-run`, covering its
startup imports without launching Chromium. The source-plugin UI producer graph imports
`apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs` under its production
`happier-source` condition without invoking its artifact-writing main. Protocol graphs enter service placement
and managed credential delivery directly so alternate import orders remain covered.
UI catalog coverage includes the harness's
native-platform substitutions; it is not device rendering proof. Separate process
module maps are cold on every run; repeated timings can still benefit from OS caches.
The SDK's separate Action/cancellation/cleanup scenario still runs in its existing
validator suite. Existing package import-order, semantic and performance tests remain necessary for
their narrower contracts.

After publication, the rolling verifier selects affected runtime entries from
the newest committed tree. It checks generated outputs and dependency graphs
on that tree and attributes a confirmed regression to the introducing commit.
The runtime entry log prints the failing graph and its diagnostic on the first
RED. A worker that cannot complete the check reports `not run`.

On `v0.3`, the private-index publisher publishes authored source after its quick
checks, without rendering the registered generated files. The rolling writer
regenerates them for everything that landed, so the newest commits can carry
outdated generated files for some minutes. The SQLite and MySQL schemas are the
exception: installs refuse a stale copy, so run `schema:sync` and commit them with
the `schema.prisma` change. A packet that imports a generated
module that doesn't exist yet is rendered before it publishes. The writer renders bundled manifests before the website Action catalog so the catalog
can read their declarations in the same captured tree.

When publishing to another ref, include refreshed generated files in the packet.
The publisher checks freshness on the tree it would publish, including after a
concurrent update to the ref. If it refuses the packet, regenerate the reported
outputs against the new parent and retry.

### Routed development worktrees

Keep one detached sparse worktree per writer and reuse it across fixes, retries
and reviews. Hold a second one only when it lets independent work proceed. To
advance an existing lane, fetch `origin/v0.3`, then run
`node scripts/workspaces/laneWorktree.mjs refresh <lane-or-path>` from the
coordinating checkout. Refresh keeps unlanded edits, drops edits already on
origin, and reports conflicts before advancing. For a new lane, include the
additional folders your work needs.

```bash
node scripts/workspaces/laneWorktree.mjs create <lane> \
  --sparse=apps/ui/sources/components/sessions/export --sparse=scripts/testing --sparse=apps/stack
```

Without a directory selection the command creates a sparse tool-only lane with
`scripts/testing`, `apps/stack` and the required preparation inputs. Add the
directories you plan to edit. On the controller, choose leaf directories.
The command rejects whole `apps`, `apps/ui`, `apps/cli`, `apps/server` and
`packages` sparse selections.
The lane includes the tracked inputs used by dependency and validation
preparation, including the bundled plugin tooling used by UI and CLI checks.
Keep the checkout scoped to the files you edit. See [choose a focused run or an
exact tree](#choose-a-focused-run-or-an-exact-tree) for the execution route.

The command reports the checkout path and its committed base. Keep your edits
and patches there. Ask peers for prerequisite patches when needed. Packets
already under way in the shared checkout finish there.

On a Linux controller, a named tooling self-test allowed with
`--local --allow-local-test=<reason>` can use a linked sparse checkout.
If it needs dependencies, the launcher uses the checkout's existing installation
or temporarily mounts a matching publication from the primary checkout or
shared installation store. The sparse checkout keeps its own workspace sources.
If no installation matches, the launcher exits 75 with `HSTACK_WORKER_REQUIRED`.
Use the exact-tree runner below with your patch. The launcher leaves the
controller's installations unchanged.

Run ordinary focused checks from the coordinating checkout with explicit test
paths relative to the package root.

```bash
./apps/stack/bin/hstack-exec --repo="$lane_path" --cwd=apps/ui -- \
  pnpm exec vitest run sources/path/to/spec.test.tsx
```

The Protocol type check takes the same quick slots. It compiles your lane's
tree and, only when that has errors, its base. Errors that the base already
has don't fail it. Exit 0 means no added errors, 1 means your change adds
errors, and 75 means the check did not run.

```bash
./apps/stack/bin/hstack-exec --repo="$lane_path" --cwd=packages/protocol -- \
  pnpm run typecheck
```

It doesn't check whether generated files are current; the rolling writer owns
those. The coordinating checkout keeps the scheduled route, because it holds
everybody's edits.

On a Linux controller with automatic worker routing, a direct, read-only
Vitest run from a sparse lane takes the lane's committed base and its current
tracked and unignored edits. The worker has the full source tree and can reuse
a compatible prepared installation. A missing named test fails before worker
placement.
For live previews use the next shared cut or an approved test bed with your
declared lane overlay.

On Linux rotational workers, a directly routed finite Vitest run using the
prepared installation yields its writer turn after workspace preparation and
before starting the test. This includes pnpm scripts in the prepared package
whose entire command is `vitest` or `vitest run` with no pre or post hooks.
A plain `npx vitest run` from `apps/ui` can use the
prepared workspace executable and yield at the same point. If that executable
is missing or the command selects an npm package explicitly, the npm launcher
keeps the write turn. The directly routed `packages/tests` Vitest heartbeat
wrapper yields at the first test module, after global setup has built its
dependencies. The routed UI unit script yields before the first shard, after
browser bundle preparation and test discovery. The broker still reserves disk space, memory and CPU
through test exit. Watchers, explicit snapshot updates, and download launchers
keep the write turn.

Submit the tested GREEN patch with `node scripts/git/commitFromPrivateIndex.mjs
--message-file <file> --patch-file <green.patch>` in its own systemd user unit
from the coordinating checkout. Verify the commit on origin, then continue with
your next change. When your work ends, run
`node scripts/workspaces/laneWorktree.mjs release "$lane_path"`. After three
days without a landing, park the patch before releasing the checkout.

On `v0.3`, run the same command with `--dry-run` when preparing a READY
packet. Include both `Lane: <board name>` and `Security-Review: <status>`
as Git trailers in the message file. Missing trailers stop the dry run
before it checks the candidate's source.

The trailer `Migration-Consolidation: approved` is only for a merge of the
unreleased migrations that the owner has approved for that one commit. No other
work may use it. It lets the commit remove whole migration folders, only when
all three provider roots lose old folders and gain new ones together. A changed
or partly removed folder stays refused, and so does a folder released in 0.2.
The newest stable `server-v0.2.*` tag must be present locally.

Ordinary commit packets can prepare against the current ref while earlier
tickets wait for preparation. The gate checks a prepared packet against
the current parent and publishes through one ref lock. It reuses verified
outputs when their inputs still match and prepares affected outputs again
when they change. A full render that needs another pass reserves the next
full preparation opening while ordinary packets can still publish.

Routed commit preparation also watches its SSH session for worker output,
including observed compiler CPU progress. After the measured preparation
silence window, the gate reports an infrastructure refusal, closes that
session's custody pipe, and retries the frozen packet at its original arrival.

On Linux, a queued writer records its own PID, process start time, PID
namespace, and stage in its ticket's `heartbeat` file. The gate uses the
maximum recorded duration for that stage as its expiry threshold. When a
stage has no recorded duration, the heartbeat still identifies the writer.
When an identified writer's heartbeat expires, its supervisor reserves the
same arrival, ends its own stalled worker, and retries the frozen packet.
If its ref update already succeeded, recovery verifies that commit and
finishes reconciling its index.

When the active controller disk policy permits a full lane checkout, create it
through `laneWorktree.mjs` with `--allow-full-reason=<reason>`. Broad lane
checkouts include every workspace and omit archived lane12 screenshots and
three legacy GitHub banner images. To work on the archived captures, select
their directory with `--sparse=.happier/design-lab/lane12-final/live`. Add
`--with-install` when an approved broad checkout needs its own tools. It
installs the frozen lockfile offline with hard links to the
existing host pnpm store, including development dependencies. It skips lifecycle
scripts and builds. If the store is missing a locked package, creation reports
the install failure and preserves the registered checkout.

Running `node scripts/workspaces/laneWorktree.mjs sweep` also posts a board
inventory of unregistered worktrees older than three hours with no observed
open file descriptor or working directory. Removal of any unregistered
worktree requires a separate orchestrator ruling.

After the lane relinquishes the checkout and all users have exited, run
`remove <path>` from outside it for immediate closeout or `release <path>` to
allow a later pressure sweep. The lane owner or coordinating maintainer must make that
release decision. Age and the absence of open files never confer release.
An explicit release and the background sweep check for open handles outside
the registry lock, then confirm the same release and recheck handles under the
lock before removal. The sweep yields between checkouts when a lane waits for
the registry.
Closeout keeps the HEAD, tracked changes and staged changes in the Git common
directory's `p03-lane-archives/`. It can copy ordinary Markdown and text
evidence or patches from the released checkout's `.project/tmp/`.
Clean tracked fixtures are reproducible from HEAD. Closeout discards ignored
dependency and build outputs in recognized locations. For protected files
under ignored `node_modules`, only generated pnpm task journals and files
that share an inode with the corresponding controller dependency are eligible.
Closeout confirms the opened path for hard-linked dependencies.
Processes using the same dependency from outside the lane can keep running.

Closeout can unlink a borrowed root `node_modules` that points directly to
the primary checkout’s real `node_modules` directory. An ignored top-level
package link whose name resembles scratch data, such as `log-symbols`, is
eligible only when it points to the matching primary entry or its current
dependency generation and both resolve to the same installed package with a
regular `package.json`. The targets stay in place. Dangling or escaped links
in either case hold the checkout.

Untracked or changed protected files, unclassified content, mounts and
unavailable handle observations hold the checkout for the lane owner.
`list` omits trees already removed from Git's worktree list, and `sweep` clears
their registry entries.

### Primary workload standby preparation (0.3 development)

`host.mjs` owns `hstack dev-vm primary status` and
`hstack dev-vm primary switch TARGET --dry-run`. The inspection projects the
existing execution-host profile and canonical dev-target configuration through
`utils/execution_host/primary.mjs`; it writes no primary registry or assignment.
An active Mac profile reads the mounted guest configuration through the existing
workspace-mount owner and refuses to substitute the Mac copy when that view is
unavailable. Server placement is a separate fact, never whole-workload authority.
Unknown standby lag and database replica time remain explicitly unverified.

`primary sync TARGET --source=SOURCE --home=HOME` extends the existing
`dev_targets/sync_project.mjs` owner and shared Mutagen daemon/lock. Portable
home state uses one-way-safe synchronization; generated online SQLite backups
use a non-overlapping one-way-replica session in the same project. Raw Agent
SQLite/WAL, ephemeral homes, build outputs, host-local daemon settings and
incoming SSH authorized keys are excluded. Capture does not install snapshots
over a running target's provider databases. The owner source loop is
`.project/plans/2026-09-28-systemic-deep-audit/scripts/primary-switch/owner.test.mjs`;
it exercises real Python SQLite online backup with a committed WAL writer and
the real sync owner through OS/process boundaries.

Non-dry-run switches fail before any transport or state change, even with
`--force`. SSH primary delegation, both stacks' database replication, writer
quiescence, role movement, and restore-test execution remain unimplemented. Do not
use worker-source sync readiness as proof of complete standby freshness: worker
mirrors exclude Git metadata and do not snapshot Agent SQLite databases.
The composed completion check must switch between two lane-owned throwaway
targets, preserve dirty/untracked work, move sessions through canonical handoff
between distinct Machine identities, keep the source daemon accepting new work, restore both stacks' databases
and boot its server, resume Claude Code and Codex sessions, then run the dry-run
against the real topology. It must not switch the owner's current primary.
The real work-session authority currently lives in the read-only 0.2 sibling;
its public handoff and current permission-mode/machine projection gaps require
owner authorization before the composed switch can be implemented. See the
[operator guide](../apps/docs/content/docs/hstack/dev-vm.mdx#move-the-primary).

| Change | Focused loop | Integration boundary |
| --- | --- | --- |
| Package behavior | Existing owner test through real internal logic | Package typecheck and the affected unit/integration lane |
| Shared schema, catalog, or testkit | Shared owner tests plus an affected consumer | Relevant consumer lanes; producer-only green is insufficient |
| UI flow, layout mode, or selector | Relevant component test | Existing Playwright scenario with explicit viewport, mode, and permissions |
| Process, port, daemon, or session lifecycle | Existing process/testkit test | Owning integration lane; ephemeral ports and observed readiness, not fixed sleeps |
| CI selection, sharding, or root commands | Workflow/runner contracts and selected-file inventory | Prove complete, non-overlapping coverage and a failing final result when any required check fails |
| Installer, packaging, or release control | Canonical source contracts | Candidate-dependent smoke/update and publication checks after the actual artifact exists |

Use shared boundary fixtures and real internal owners. A changed internal export is not a reason to expand a local mock; inventory its callers and update the owning fixture once. Assert stable outcomes rather than old implementation spelling. Remove redundant or obsolete assertions only after identifying the behavior they formerly protected.

Root unit and integration commands collect failures across independent workspaces instead of stopping at the first red package. Package preparation remains a prerequisite; aggregate failure collection cannot expose behavior behind an unavailable build, database, or candidate. Do not call an unexecuted lane successful.

The development push Gate runs each non-UI partition through `pnpm run test:gate-unit cli protocol server plugins` (or its selected subset). One Vitest instance composes the existing package-owned projects, retaining aliases, setup, exclusions and package working directories. Non-Vitest prerequisites and post-suite checks remain package-owned `test:unit:prepare` and `test:unit:checks` scripts shared with standalone commands; their failures fail the partition. `pnpm run test:plugin-workspaces` uses the same project runner. UI partitions retain their existing public wrapper and file selection. Focused Gate reruns accept `--filter=<file substring>`; they do not establish full-partition coverage.

In 0.3 development, runtime worker bootstrap, runtime validation preparation, local `hstack` bundled-workspace preflight and the Stack unit runner prepare emitted workspace prerequisites in `source-dev` mode by default. Their package compilers use the existing `package-dist` envelope, reusing an authenticated parent admission when present. Explicit strict mode and public packing/publication still check semantics. Both UI patch stages request patch-package's `--error-on-fail`, so a mixed previously patched tree reaches the existing dependency owner's pristine re-extraction and retry rather than being admitted as ready.

The development Linux heavyweight broker samples resources when an arrival has
no existing memory-waiting demand, on slot releases, after disk reclamation and
on shared recovery ticks. Further arrivals
share that observation while memory demand is queued; withdrawing an unreserved
waiter does not resample capacity. Placement and status reuse the same sample.
Named placement and acquisition use the same class history, emergency level
and outstanding grants. A host whose physical capacity can satisfy a request
stays eligible during a temporary shortage. The broker queues the work.
Queued clients block on sockets; they do not start their own process-tree census, filesystem
waiter record or catch-up poll. Relevant workspace-resource changes wake only
blocked demand that consumes those resources. Replacing the launcher affects new
invocations; already-running shells retain their parsed code.

In 0.3 development, finite daemon Plugin UI preparation during a source reload
uses `source-reload` admission at producer priority, ahead of validation, focused
tests and typechecks. The broker uses the destination's observed memory peaks
and CPU history. With no history, preparation starts with a 7.5 GiB memory
reservation and a three-worker ceiling. Under CPU pressure the broker can grant
fewer workers, and the esbuild Go service receives exactly the reserved count
through `GOMAXPROCS`. Priority never preempts active work. Reload coordinators
still delegate admission to finite producers.
Before a placed source reload asks for admission, the target prepares tools
from the committed Stack revision. It reuses a matching dependency publication
or publishes the revision's frozen dependencies under the worker's existing
per-identity lock. Operators can also prepublish an exact identity with
`source_stack_control.mjs --publish-dependencies`. A mismatched explicit
identity is refused.

For reloads approved to go first, add `--queue-first` to the source reload
command. It places its finite source preparation ahead of waiting work on the
target, subject to resource admission. Already queued reloads retain their
submitted priority.
The repo-dev producer's own current-checkout server and default-daemon startups
inherit that precedence with their existing `source-bundle` resource envelope.
A queued client retains its submitted class: relaunch it to adopt a changed
classification. A long-lived broker must adopt updated priority policy too.

A cold revision base that needs the daemon Plugin UI compiler waits for source-reload admission before taking the revision lock to build. A server-only reload may prepare the same revision during that wait. Once admitted, the daemon rechecks the base marker under the revision lock before upgrading or cloning it.

In 0.3 development, public package typechecks resolve first-party workspace
exports to their TypeScript source through `happier-source`. The shared compiler
runner uses the canonical workspace source-export mapping, including when an
installed workspace copy is stale. Source consumers do not build dependency package-dist
outputs or acquire their publication leases. A consumer can explicitly map a workspace
export to `.d.ts`, `.d.mts` or `.d.cts` targets in its authored `paths`; these declaration
boundaries take precedence over source mappings and use the existing workspace declaration
preparation owner before compilation. The server uses this boundary for plugin-ui because
its bundled React renderer consumes a package with its own JSX compiler environment.
Other TypeScript dependency bodies are checked under
the consumer's compiler options and ambient environment; their diagnostics are
reported without filtering. JavaScript exports retain their authored source
declarations, such as `.d.mts` sidecars, rather than generated dist declarations.
Generated sources, including UI typed routes and
Server clients, remain prerequisites. Builds, shipped declarations and release
validation keep their existing compiler and publication paths.
Direct `--declaration --emitDeclarationOnly` invocations also retain their
authored package output boundary and ordered, current dependency preparation;
they are genuine emitters, not source-only checks.
Cached emitter configs resolve package self-imports through the authored source
export map, so declaration output never becomes its own input during replacement.
Authored UI/CLI compiler partitions and CLI-to-UI private-alias composition
retain their existing declaration preparation and emitted-this-invocation guard;
they do not restore package-owned environments for shared dependency bodies.

Genuine staged plugin `build:ui` prerequisites use the UI artifact compiler's
same workspace-source resolver and `happier-source` export condition. Node's
source preload alone does not select the bundler's imports. These repository
builds therefore do not require a dependency's dist to be current; the SDK's
public installed-package UI build command is unchanged.

The development-only `remote_validation_preparation.mjs --typecheck-batch`
command explicitly prepares and reads on one selected worker. Repeat
`--component-relative-dir=PATH` for consuming components, then supply `--` and
the reader command. It uses the same canonical producer transaction, collecting
the union of producer resources before native admission when publication is
needed. It publishes strict prerequisites sequentially using authenticated
inherited custody, completes each consuming component's bundled
sync, then releases publication custody before independently admitting the reader
on that same worker. A long-lived or watch reader therefore retains no producer
publication locks, and a reader failure does not retry producer preparation.
Queued controllers that still delegate a reader to the publication worker fail
before publication and must be rerun from current source.
Graph changes during preparation unwind admission before the existing
single trailing pass recollects resources. This explicit validation command is
also available for explicit multi-component validation.

In 0.3 development, `runTypeScriptCli.mjs` records each completed finite
typecheck (including its declaration-only partitions) in the ignored package-local
`node_modules/.cache/typecheck/diagnostics.json`. It prints `N new in touched
paths` against the previous completed invocation with the same authored project
set. If that local snapshot is missing, malformed or has a different project set,
it reads `.project/plans/2026-10-17-coordination/qa/baselines/<pkg>.json` in the
same snapshot format. `<pkg>` is the package directory name (for example `ui`,
`cli`, or `plugin-sdk`), or `root` for the repository root. The reference must
match the authored project set too; a usable local snapshot takes precedence.
The delta notice names `local` or `reference <path>`. Touched paths include staged
and unstaged Git changes plus untracked files under the package. Diagnostic identity is the repository-relative path, line,
column and TypeScript code; shared locations across project partitions count
once. If neither snapshot is usable it reports `baseline unavailable`.
Interrupted, partial or unrecognized compiler results retain the previous
snapshot; build, watch and introspection commands do not replace it. Snapshot
failures are reported and preserve the compiler verdict. The same diagnostic
header parser serves this observation and the root compiler-baseline check.

Referenced declaration producers may finish with ordinary diagnostics without
stopping the consumer partitions. The declaration preparation owner permits
this only when the compiler's emitted-file inventory and completed input
inventory prove that every expected declaration, including transitive inputs,
was written by that invocation and still exists. Existing files
alone do not establish freshness: missing, stale or partial output stops the
batch, as do crashes, signals and cancellation. A warm incremental pass that
reuses declarations does not meet this rule, even when every output exists;
producer diagnostics can therefore leave the previous snapshot unchanged.
A completed consumer snapshot
includes the producer diagnostics at their original locations and is labeled
`complete with producer diagnostics`. Any failed partition still makes the
command exit nonzero; an incomplete batch preserves the previous snapshot.

This delta supports lane attribution; the compiler exit status and the existing
Systemic integration owner's responsibility for package green remain unchanged.
It neither grants a diagnostic allowance nor changes the root compiler-baseline
policy. Snapshots belong to the execution host and describe its moving source
view; they do not establish freshness of consumed declarations.

After a failed emitting compilation outside the source-typecheck path, the reader checks producer records in dependency
order and appends one hint line after the compiler diagnostics for the first
noncurrent producer, with one explicit rebuild command to run from the repository
root. This runs on the worker and reaches the caller through `hstack-exec`, and
preserves the compiler's diagnostics and exit status. It checks the preparation's
build mode, so fresh unchecked development output is not mistaken for stale
content. The hint does not establish
that stale declarations caused the failure; passing checks do not run this
diagnostic or certify producer freshness. The hint itself never rebuilds or
retries. Source-consuming typechecks do not inspect dist freshness or
suggest rebuilding dependency declarations after a compiler failure.
For explicit declaration-consuming checks, the preparation command can
be used for producer repair. Typical symptoms are a missing export or property that
exists in the producer's source, and `node_modules/.cache` names in consumed
declarations. Rebuild in dependency order: Protocol, then plugin-sdk, then
plugin-ui (`pnpm --dir packages/<name> run build`, or the `--typecheck-batch`
command above on the worker that runs the reader).

Expo dev/mobile startup is source-first: its canonical UI preflight compiles only
plugin UI assets and publishes the app-owned inventory through the existing
generator. It neither waits for SDK dist publication nor consumes the CLI's
shared-dependency readiness stamp. A retained inventory permits immediate Metro
startup while that source preparation refreshes in the background. Cold startup
waits only for its source asset preparation and dependency admission. Explicit
`ensure:workspace:built --artifact` still owns package preparation.

In current 0.3 development, the Stack Expo supervisor recovers from an actual
child exit and retries failed dependency preparation, cold source preparation
and initial launches with its existing capped exponential backoff while the
Stack is running. Explicitly disabling supervision or setting its restart
attempt control to zero still disables recovery. A replacement waits for the
previous child's process completion; failed PID publication has one retry
owner. Closing the supervisor cancels replacement admission if it is still
waiting for a dependency writer. Each automatic relaunch logs
`dev Expo restarted (auto)`.
A slow Metro HTTP response does not terminate the live process:
bundling can delay `/status` under load. A live process that remains wedged
needs intervention by its lifecycle owner. Dependency reload and the existing
heap policy retain their own triggers.

In current 0.3 development, managed Expo launches request one near-limit heap
snapshot with `--heapsnapshot-near-heap-limit=1` and direct it to the owning
Stack's `logs` directory through `--diagnostic-dir`. This leaves the configured
old-space limit unchanged. The capture takes effect after the owning Stack
runner is reloaded; it does not enable an inspector or restart a running Metro.
With transformer worker threads, Node's
[memoryUsage contract](https://nodejs.org/download/release/v24.21.0/docs/api/process.html#processmemoryusage)
makes RSS process-wide while `heapUsed`, `external` and `arrayBuffers` cover only
the calling isolate. A flat main-isolate
heap therefore does not establish that transformer heaps are flat.

Managed Stack Expo children carry the explicitly selected Stack name, env-file
binding and infrastructure process kind, even when launched from a coding
session. Self-restarts publish their current PID and process-instance identity
through the existing Expo state file. Replacement uses that record and keeps a
stable port pinned; missing listener identity never grants permission to reuse
an occupied port. A failed stop reports its actual reason and any signal sent,
rather than treating every retirement failure as an ownership refusal.
When recovery is explicitly disabled or a failure is non-retryable, startup
reports a terminal stop with the failure code, observation reason and recovery
disposition; it does not schedule another admission probe.
Source edits to this supervisor take effect when its owning Stack runner is
reloaded; replacing only the Expo child leaves the parent's imported code in use.

Metro 0.83.5 passes `resolver.blockList` to its file-map crawler and watcher.
The UI config excludes package-manager shims and `.pnpm-task-run-state-v1`
directories themselves, including transient lock children, while retaining
ordinary dependency-store files. Stack runs keep Watchman disabled; Metro's
native watcher is macOS-only, so Linux uses FallbackWatcher. The root dependency
watch roots remain needed for resolved dependency files and their SHA-1 hashes.

The owner-death watchdog observes the runtime JSON without importing lifecycle
or dependency-preparation modules. Cleanup loads the canonical stop owner only
after owner death, avoiding a mix of an earlier cached dependency module and a
newly edited cleanup caller. The stop owner still authorizes the recorded owner
incarnation before terminating any process.

Package-artifact publication admits its selected plugin compiler outputs through the existing
workspace dependency build owner before the generator consumes them. This also prepares missing
`dist` on a cold AUTO replica; check-only projections and compiler-input generation do not compile
plugin packages. Existing optional-build isolation and required-plugin failure policy still apply.
Cold bundled-plugin UI builds prepare the SDK's serialized manifest input through the same
canonical manifest writer before package compilation. The existing package-input fingerprint
also binds that preparation to the admitted live or captured source basis; a changed basis uses
the existing single trailing pass instead of admitting a new manifest with an old UI graph.

Package builds compile captured inputs in every mode. The output record identifies those
inputs, and a later request checks whether newer edits require a build. Declaration preparation
uses the command checkout's source and its mounted dependencies, including when a routed
worktree borrows an install. If the capture differs from the shared output lookup key, the build
publishes to the command checkout using the captured identity and skips the shared entry for
that request. The package graph and dependency publication still have their own drift checks.

Development package startup separately admits intact last-green output through
`scripts/workspaces/ensureWorkspacePackagesBuilt.mjs`. In 0.3 development,
live source server and daemon starts resolve current inputs through
`buildSourceRuntimeBundle` and its existing producer. Completed captures are
reused when their inputs still match; source and installed dependency changes
prepare a replacement before launch. Controlled QA keeps its explicit revision
and declared overlay selection. Daemon runtime probes and Expo's source
inventory feed the package startup policy. Refresh failures preserve
availability; cold, damaged, dependency-incoherent, and strict/artifact preparation
still block. Test startup availability separately from successful refresh and
the lifecycle owner's adoption of the next build. Recovery watches derive transitive package inputs from the same
workspace graph as build admission, including compiler dependencies. Compiler
and missing-source diagnostics can wait for those corrections; wrapped Expo
errors retain their component target, and OS/configuration exits fail fast.
An explicit development-server restart deploys FINAL migrations from the current server checkout before retiring the
incumbent. It never deploys the older retained catalog. Shared-database consumers
check that current catalog against their source ledger without deploying; a
failed deploy or missing migration refuses the restart. PGlite keeps its existing
exclusive-lock restart lifecycle.
Finite publication workers stream package start/done events through the
existing process transport before their terminal result, so CLI progress and
active-package failure reporting observe compilation while it is running.
Finite source QA has no
workspace-dist gate and retains its explicit restart boundary. In 0.3 development,
unchanged source web starts share a completed, validated export through the existing
source-products publisher. Owner tests distinguish a completed hit from repeated
Plugin UI/SDK preparation, Metro export and precompression, and exercise captured
membership, effective build options, damaged output, pending retention and independent
Stack serving paths. Explicit executable app-local configuration outside the captured
workspace uses private preparation rather than shared reuse.
The source-export owner also checks repeated finite exports in one context:
unchanged modules reuse persisted Metro transforms, one changed module transforms
again, and recaptured routes remain rooted in the current captured tree. The
project-root cache partition remains required because Router transforms embed it.

The Stack unit runner isolates product state and caches without dropping its executor placement or authenticated admission identity. Tests simulating a different worker isolate that worker's OS admission state and package-manager executable paths through the canonical boundary fixtures instead of sharing the real host's reservations.

A dependency or tooling upgrade that adds a persistent cache (a module, compile,
browser or tool cache) names that cache's location and lifecycle owner in the same
change. On workers the owner is `scripts/workspaces/reclaimToolCaches.mjs`, which
applies the size or age bound; a per-worktree cache is never acceptable.

In 0.3 development, `dependency_refresh.mjs` owns dependency readiness for remote
bootstrap, Stack startup, development reload and local validation. A mismatch
runs `pnpm install --frozen-lockfile` in place under one exclusive writer lock,
then checks and repairs mandatory outputs. A second writer waits and rechecks
freshness before installing. Starting commands and source CLI selection wait for
an active installer. On remote execution, finite import scopes and source launch
waits also refresh a previously admitted pnpm tree when synced dependency inputs
have changed. They use the same frozen installer before taking reader custody;
an inconsistent lockfile fails with the existing typed installation error and
is never relocked remotely. Concurrent consumers share a failed attempt too;
the failure records its input identity, so unchanged inputs keep the typed
refusal while a later synced correction can install. Cold trees retain explicit
bootstrap, and refresh-disable flags remain effective.
On Linux workers, dependency installation and UI repairs that may restore
package bytes acquire `dependency-install` admission before taking the writer.
If another validation took the command replica while a cold basis install was
queued for capacity, the install releases its grant before waiting for that
replica writer. It can reuse a newly prepared basis or readmit at its original
arrival. A cold install inside an admitted exact phase reuses the compute grant
and requests space for the install. When live reservations block that request,
the broker finishes any ongoing scratch measurement so checkout blocks already
counted in filesystem usage are credited. If space is still short, it refuses
the install without waiting for another grant to exit. Healthy dependency
readiness takes no installer admission.
On Linux, ordinary private source tests and shell-wrapped Playwright UI
commands release their temporary dependency view before waiting for compute
so another command can use the replica. The broker grants the replica writer
and compute together, and the test remounts the prepared installation.
A missing prepared installation requires fresh preparation. CLI and
`packages/tests` source tests with borrowed
dependencies prepare their current native and source outputs under this
grant, then run the test. The worker's dependency view and admission client
must support this setup operation. A worker with older tooling stops before
validation admission. Server and other browser tests retain their prepared view.
Command admission and long-lived source CLI execution hold
no dependency reader lease. Each entry-load graph takes the owner's shared reader
scope for its actual imports, releases it when the graph finishes, and checks
publication again before the next graph. Both
remote command entry points finish dependency preparation before reserving the
payload's heavyweight admission envelope. Workspace preparation that runs
before the payload grant keeps the compiler leaves' own admission. Existing
refresh-disable flags and resource admission remain in effect.

Native Node tests derive workspace preparation from their reachable authored
imports through `nativeTestInputs.mjs`, rather than the containing app's full
dependency closure. Installed third-party imports retain dependency readiness
and ordinary validation admission without preparing unrelated workspace dist.
Built-in/source-only tests retain their smaller measured envelope; subprocess
helpers retain ordinary validation admission. First-party package imports,
including installed copies, emitted imports, incomplete graphs and opaque
module loaders retain component preparation. Local execution reports the pending
workspace-preparation phase before payload admission, then reports readiness.

Prepare dependency-input changes as one apply step. In an isolated sibling
checkout with its own dependencies, edit the workspace configuration, manifests
and patches, then run `hstack-exec --local "--local-reason=updates the authoritative lockfile" -- pnpm install --lockfile-only`
(or `pnpm i --lockfile-only`; add `--no-frozen-lockfile` when CI requires it).
Finish and validate the lockfile there before publishing any of those inputs.
The dependency applier publishes the complete workspace/manifest/patch and
lockfile change together at one synchronization boundary, before workers can
sync or start jobs; never publish the configuration first and regenerate the
lockfile in the shared checkout afterward. Keep source synchronization paused
for that apply if it could run between the file replacements, and resume it
only after the complete input set is present. Scope synchronization operations
to the intended checkout; scratch release operations must explicitly set
`HAPPIER_STACK_SYNC_SOURCE_DIR` to the scratch source.

Lockfile-only pnpm installs are dependency-input writers: they run on the
source authority under the existing exclusive dependency writer lock, without
first preparing installed dependencies. Ordinary installs, including frozen
installs, retain their dependency bootstrap. The writer does not mark the
installed tree ready; the next dependency preparation validates the new input
set through the unchanged frozen install owner.

Install lifecycle commands default `HAPPIER_INSTALL_SCOPE` to `cli` unless the
caller chooses a scope; owners prepare other component outputs explicitly.
Native admission decisions reclaim dead owners and owner directories with an
unreadable or incomplete process identity under the existing capacity lock;
read-only memory samples do not mutate those records.

Install identity covers the lockfile, workspace YAML, registered patches,
manifest dependency fields and install lifecycle scripts, `packageManager`,
`engines`/`os`/`cpu`, and the Node ABI, platform and architecture. Unrelated
manifest fields, UI build-tool source and Prisma schemas do not trigger an
install. UI `installFreshnessInputs` belong to task-specific postinstall output
freshness: changing one reruns the affected output task. Prisma output freshness
belongs to the server's generated-client producer.

Every worker role completes UI's canonical `postinstall:real` after an install,
including forced package repairs. Readiness verifies applicable UI patches in
hoisted and app-local copies, enriched-markdown's JavaScript/WASM outputs and
mandatory postinstall assets before publishing the readiness marker. Worker
installs also prepare server-generated clients for every role before publishing
readiness. Local preparation repairs Prisma outputs when the consuming
component needs them; source server preparation does so before capture.
Healthy warm preparation only reads dependency bytes; missing
outputs use the existing output repair owners. Missing markdown artifacts are
repaired through the postinstall patch owner before its strict all-package
patch pass, without re-extracting healthy dependencies. A failed frozen install leaves
the readiness marker unchanged and raises a typed error naming the pnpm cause.
Frozen validation errors for inconsistent lockfile importers or patch
configuration leave the existing tree intact. A later linking or lifecycle
failure may already have changed installed files; correct the cause and rerun
preparation. The refresh owner never deletes or renames `node_modules`.

A checkout can switch to dependency generations (owner ruling 2026-11-17,
"Atomic dependency installs"; development tooling only). `adoptDependencyGenerations`
in `apps/stack/scripts/utils/proc/dependency_refresh.mjs` runs once per host as an
ordinary writer on a current tree. It moves every project's `node_modules` into
`.happier/deps/node_modules/<generation>/` (ignored by Git and every Mutagen session) and leaves a relative symlink at each path.
The root `node_modules` stays a real directory: pnpm 12 keeps its task-run state
there and refuses `pnpm run`/`pnpm exec` when it is a link. Only its pnpm entries
(`.bin`, `.modules.yaml`, `.pnpm`, the workspace state, every package or scope)
move, each leaving a symlink. Caches, pnpm's task-run state and Happier's markers
stay real there and survive every switch, as they did in-place installs. The
`.happier-dependency-generation` link names the current generation.
From then on, a refresh installs into a new generation. Its shadow workspace
copies each project's `package.json` and links the source files. pnpm checks
that a locked workspace link's manifest resolves inside the install workspace.
Readers keep entering throughout the install. When it succeeds, the owner points workspace
links at the real projects and closes reader entry. It then marks the mutation
and switches each project link, then each root entry, then the current-generation
link (one rename per path, so every path always names a complete generation).
Root entries of older generations that the new one lacks are removed. A real
entry a hand-run `pnpm install` wrote over a link moves aside into the
container's trash and is replaced. Output
preparation runs on the new generation as before. A remote installer that
reports `ERR_PNPM_FETCH_503` can retry once under the same writer before the
generation switches. If the install still fails, the live tree and its marker
stay as they were. The failure is recorded with `liveTreeIntact`, so consumers
don't retry the same inputs. The
replaced generation stays while any reader registered before the switch is
alive, and while any Stack process running on this checkout at the switch is
alive (a server or daemon loads modules lazily without custody; Node caches the
real paths it resolved, so it would fail once its generation is gone). A Stack
or Expo process counts only when the runtime lifecycle owner trusts it (its
recorded start witness and the Stack's launch binding); a recycled PID left in a
stale state file is not a running Stack and pins nothing. Reader
records carry the generation they entered on; the switch writes a retention
record per live Stack process, which writers never drain. The writer prunes
after it releases, and every reader of a generation-managed tree prunes on exit
(one directory read when nothing is retired).
A plain `pnpm install` would rewrite the live tree in place (and write through
root links into the current generation), so forced repairs (UI patch restore,
pkgroll) install into a generation too.
The borrowed-tree detector in `dependency_refresh.mjs` also recognizes a real
`node_modules` containing scope symlinks into another checkout. Such copies
cannot acquire a dependency writer: they receive
`HAPPIER_DEPENDENCIES_BORROWED` before installation. Use the owning checkout or
an independent installation. pnpm imports pristine scoped packages before its
workspace-link step; a failure there can otherwise leave the lender's published
generation without its patch overlays.
`pnpm install --lockfile-only` still works. Windows directory junctions can't
be replaced atomically, so adoption refuses on Windows.

Agent hooks protect primary-checkout patch files and `patchedDependencies`; prepare changes in an outside worktree and hand the diff to Systemic.
Only the dependency applier sets `HAPPIER_DEPENDENCY_APPLIER=1` in its hook environment when applying the complete validated change.

In 0.3 development source, the primary dependency refresh owner can recover an
escaped edit to an already registered patch after a frozen install reports
`ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`. It substitutes the locked patch digests into
its existing readiness identity to prove that registrations, manifests, runtime
and lockfile are unchanged. Each changed file must start with `diff --git`, and
`pnpm patch` must apply it to the pristine locked package before the owner runs
one script-free lockfile-only install and retries the frozen install once under
the same writer lock. The owner logs the patch paths and publishes
`patchHashRelock: { patches, at }` in the dependency generation state. Missing
admission evidence, unsupported lockfile shapes, changed dependency inputs and
invalid patches retain the ordinary failure path. Remote bootstrap and remote
installers never self-relock; they receive the primary lockfile through Mutagen
and retain their existing retry behavior. The literal edit hook remains a
preventive guard, and deliberate dependency changes still follow the applier
procedure above.

Refresh reports `stacksNeedingRestart` for running Stacks; their owners restart
them at the next boundary. Development Expo retains its Metro process and
observes dependency writes through Metro's watcher. Package metadata and link
changes recheck existing graph resolutions; they do not invalidate every
transform. Changed source files still use normal incremental transformation.
Metro's file-map batches, graph construction, dependency queries and HMR
updates share the refresh owner's finite dependency reader boundary, so they
wait while an installer changes packages. DeltaCalculator admits each executing
graph read after its current-build wait; queued HMR requests hold no reader lock.
The active read retains exclusion until it settles, then releases it before the
next queued read is admitted. The file map reconciles each changed
path from the completed tree and keeps unchanged contents out of graph updates.
The Node fallback watcher renews directory handles when installation replaces
their filesystem identities, preserving later package-file notifications.
The watcher and `/status` remain available during that wait. A failed installation
leaves its generation unpublished; new readers report the refresh owner's typed
installation or readiness failure until a successful repair.
Queued file-map work waits for the owner's next publication, including a repair
that writes no package files; it holds no dependency reader while waiting.
Already admitted readers and the installer's own prerequisite work reuse their existing
admission. Pending starts and foreign Expo processes do not veto installation.

Finite source bundles, web exports and captures compare dependency marker
identity and writer activity before construction and before publication. If the
identity changed or a writer ran between those checks, the producer discards
the candidate and rebuilds once. This protects cached artifacts without keeping
a dependency reader lock through capture or compilation. Component-owned output
preparation and package publication/resource admission retain their own owners.

JSON lock holders and waiters publish complete owner records atomically.
Wait observation ignores unrelated directory writes and existing-ticket
heartbeats; ticket joins/removals, holder changes and the existing catch-up
still drive admission and departed-owner recovery. When a queued writer blocks
a free lock, the wait diagnostic identifies that queued owner explicitly.

In current 0.3 development, Linux worker admission uses live host
`MemAvailable`. Each grant must leave the smaller of 10 GB (9,765,625 KiB) and 15% of `MemTotal`
after its own measured peak and the remaining need of every active grant that
has not yet reached its peak (owner 2026-12-21, r277). Live available memory
already accounts for resident pages. The broker holds only the positive
difference between each grant and its current working set, and nothing once the
slot's peak working set has reached its grant.
An open QA browser whose CPU stays below 1% of a core for a one-minute sample
counts only with its current working set. It holds room for its class peak
again at the first busy sample.
`MemTotal` bounds physical capacity. The jobs slice's `memory.high` and
`memory.max` are kernel crash guards. They do not reduce the admission budget.
Existing broker processes load this change only on replacement through the
client-owned socket succession path.

On Linux, callers in the per-user systemd slice start a cold broker as a
user-manager service outside `happier-jobs.slice`. Cancelling a job or ending
its login session leaves the broker available while the user manager runs. The
service reports ready after the broker adopts retained slots and records its
initial resource observation. The admission root's startup lock and socket
arbitrate concurrent starts. Linux callers outside the per-user slice use the
direct launch path.

On managed workers, point the OS account's `~/.happier-stack/admission-broker-v3.mjs`
symlink at `apps/stack/scripts/utils/proc/admission_broker.mjs` in the worker's
executor mirror. Only a cold start of the shared host broker reads this link.
A missing link keeps local startup for unconfigured hosts. A broken or invalid
link reports broker unavailability instead of starting the requesting replica's
version. Repair the link or mirror to resume. Older clients without this lookup
must drain before relying on the binding across all replicas.

On a rotational worker an exact run holds the writer turn while it checks out
and prepares its tree. It gives the turn back before a test suite runs, in
every resource class. The App's `test:unit` script gives it back once it has
prepared its browser bundles, also when it runs through a nested `hstack-exec`.
Installs, builds, typechecks and suites that write by design keep it.

An hourly clean-up on the controller starts `worker_disk_reclaim.mjs` on a Linux
worker with less than 100 GB free, at idle I/O priority. It removes run folders
older than seven days from the mirror's `.project/logs/e2e`, then unreferenced
source bundles, revision bases and installations, oldest first, until 200 GB is
free or nothing more is removable. The controller passes its retained QA cuts in
`HAPPIER_STACK_RETAINED_QA_CUTS`. Without them the sweep removes nothing.
Admission never starts a sweep.

The worker broker shares disk reservations per filesystem across the OS
account's checkouts. A finite producer with a measured disk footprint can
pass its additional write budget to `runHostAdmittedTask` and hold the grant
until its callback settles.

On rotational Linux workers, a Home or paired App Seat stays queued with its
original arrival while the shared source producer is busy at the time of the
offer. An App-only seat can still start. The detached Home service acquires
the publication lock itself. Once granted, the seat keeps its writer turn
and disk reservation through startup, including any later lock contention.

In current 0.3 development, the Linux host admission broker owns capacity and
arrival order within each priority tier, with head-floor reservation and backfill. CPU reservations share
that queue and each slot's lifetime with memory. The broker reads the OS's
available logical-core count once at startup. Each offer pass subtracts held
reservations and the host's busy cores outside admitted job scopes. Busy cores
come from `/proc/stat` and each scope's `cpu.stat` over the last complete
one-second window of the existing capacity catch-up. An instant run-queue count
is not used: nl3 read 69-236 runnable threads within 10 s on 2026-12-14 while
46% of its cores idled. Until the broker's first window completes, the whole
host counts as busy. This counts work outside admission, such as database and
stack activity. The queue head can ignore outside
CPU pressure when the host has no active slot or the head has waited through its
reservation delay. It still needs enough unreserved memory and physical cores.
When an aged head fits memory, it has priority for the next CPU release that can
fit it. Each host allows one pressure-exempt offer or active slot at a time.
That slot reserves memory and CPU immediately, and the exemption survives broker
succession on the existing lifetime socket. Other offers count outside pressure.
When a protected head must wait for a compiler whose release estimate is
missing or has elapsed, a follower can use only the memory and cores that will
remain after the compiler exits and the head starts. The broker charges
pending launches and checks live host memory
and the CPU budget. Outside memory growth can consume that surplus. Per-scope
limits still apply.
Broker status exposes `headWait` with the capacity check and its observed
threshold. It identifies a blocking slot and its lifecycle phase when that
slot alone accounts for the shortfall. `completed-slot-memory.jsonl` records
the job cgroup's lifetime `memory.peak` as `cgroupMemoryPeakBytes`, including
on failed completion when the scope is still readable. An unavailable peak
is `null`. Existing sampled RSS and working-set fields keep their own units
and sampling semantics.
A completed job sampled at least every two seconds records its peak working set
as its price: anonymous, shared and unreclaimable kernel memory. A job with a
larger gap records the cgroup's lifetime peak, which includes page cache.
Working-set prices use measured completions only once a class has one: a run that finished on its own, test failures included (exit below 128). Runs stopped by a signal, an OOM kill or cancellation stay in the log and price the class only while it has no measured sample.

In 0.3 development, `completedAt` records when the slot was released. Join
memory rows to grant provenance by host and `executionId`. When `admittedAt`
and `terminalObservedAt` are both known and in order, their difference in
milliseconds measures grant to broker-observed completion, including launch
setup and any delay delivering the completion frame. `exitCode` comes from
that frame. A missing frame or missing recovery metadata leaves the
corresponding values unknown. Use grant provenance to count grants even when
a slot has no memory row.

Shared source bundle workers release their own slots after all requested graphs
are emitted and probed. Payload sharing and publication continue under the
producer and fingerprint leases. An inherited slot stays with its admitting job.
Existing slot and resource events wake CPU waiters. The resource catch-up also
checks external CPU pressure while it blocks a waiter and refreshes memory before
making an offer.
A request larger than the host receives
`HSTACK_CPU_CAPACITY`; a nonwaiting request without current room receives
`HSTACK_CPU_BUSY`.

For duplicate-demand measurement, run the native admission client with
`--root=<host-admission-root> --queue-snapshot` on a Linux execution host.
The sample includes waiting entries and terminal completions observed in the
last 15 minutes of this broker's lifetime. `observedSince` and `sampledAt`
describe the covered interval. For each local waiter this opt-in sample
includes its arrival, resource class, queue position, and the last observed
admission check (`waitCheck`). The waiting runner logs its rank and estimated
start when its rank changes. `expectedStartMs` is milliseconds from the sample,
using the host's CPU and memory projection. It is null when duration evidence
is missing or a disk wait prevents a forecast.
Controller-only waits are outside this sample. A point observation does
not establish how long a job could have run on another worker.
A complete key uses one of an entry's Git
`treeIds` and its `commandDigest`. The digest covers the command, working
directory, and selected inputs without publishing their names.
Exact-tree compiler workers and commit-gate steps supply the Git tree IDs
they judge. Ordinary registrations use the checkout's HEAD tree. The launcher
carries that baseline to Git-free mirrors. It identifies the committed revision
and can group runs whose working trees have different uncommitted contents.
A Git-free command with no source baseline or an older client can still report
an empty `treeIds` array. Count those entries as unknown. Admission continues
to schedule each request independently.

A nested Linux command uses the parent's grant when it retains the admission
environment. If it sends a new acquire request, the broker checks the
requesting PID's ancestry against its live and recovered slots and refuses with
`HSTACK_ADMISSION_INHERITANCE_REQUIRED` before it enters the queue. An acquire
connection that repeatedly ends before an answer waits for a socket change,
with the existing catch-up interval covering abrupt broker death. The original
arrival survives a reconnect. Succession loads the broker check for retained
clients. The reconnect change takes effect when a client process starts.

Every admission class declares a finite cold worker count. A destination with
successful CPU history for the exact command and project selection uses its
nearest-rank p95 with 50% headroom, rounded up to a whole core and capped by
destination capacity. Each sample divides the payload's cgroup CPU usage
delta by its elapsed run time. For a new command, focused validation and native
source/custody start at one worker, a source-bundle producer starts at two, and
validation and entry loads start at three. Parallel TypeScript starts at six
workers, or seventeen for Rust UI. Explicit single-threaded TypeScript uses a
two-core limit. The admitted count controls TypeScript 7, Go, esbuild, Bun,
pnpm child concurrency, Node's test runner, and Vitest. Expo export and reload
preparation can launch with fewer workers when that makes their request fit.

On succession, the broker adopts live slot charges before offering capacity to
reconnecting waiters. A zero or absent legacy charge uses the largest cold class
cost until the retained client provides a known class identity. The recovered
slot keeps its original start time. If the client supplied no duration, both
placement and backfill use that slot's recorded identity duration. The
launcher does not restart a live broker, stack or daemon.

In current 0.3 development, the Linux broker protects a waiter's turn once it
has waited 22m24s. That bound is the nearest-rank p95 of 63,482 successful
targeted-validation wrapper durations measured on 2026-11-13, including both
preparation and admission. Overdue waiters are served in arrival order across
classes, after named queue-first submissions. While an achievable head
lacks its minimum memory, a later job may use the free memory only if its
recorded duration ends before the head's projected start. Shared runtime
producers keep their full hold. Open QA browsers have no projected end, so
memory that only a browser can free doesn't hold back such jobs. The broker can also use
surplus that fits both now and alongside a protected head after a required release.
This applies to started payloads as well as compiler reservations. The running
slot's admitted floor must preclude coexistence with the head.
When the slice fits and the head waits for physical host memory or a protected
non-producer waits for CPU, a later job can backfill if it fits current
capacity and its recorded duration fits before the head's projected start.
An unknown or elapsed release estimate contributes no backfill time.

Every class above achievable capacity keeps its queue age and waits for
capacity to recover. It pledges no capacity in that interval. While a head
waits on a workspace lock, other eligible requests can use available capacity.
Once eligible, a head retains its place through the admission handshake.
Requests larger than the host's capacity are refused.

A run carries one arrival through every admission it takes: a commit packet's
original arrival, else its Git worker or remote dispatch time, else its first
admission's. Its preparation steps, its main step and the commands it starts
queue at that arrival (`HAPPIER_COMMIT_GATE_ARRIVED_AT`, the packet's
historical name), so a run that must install dependencies first does not queue
again for its main step. On 2026-12-14 a compile run's install waited at
position 138 on nl1 and would have rejoined the back of the queue for its
compile.

The broker considers achievable capacity when choosing which waiter can
reserve. Subsequent slot releases contribute to the head's pledge.
The waiting client sends its arrival time, acknowledged order within that
millisecond and held capacity when it reconnects to a successor broker. Status
and read-only admission checks apply the same overdue rule. The sample exposes head age, `reservationDelayMs`,
`reservationActive` and `reservationKiB`.

On Linux, the exact-tree entry-load subprocess and its descendants run in a
user-systemd governor scope with a 6 GiB hard limit. This is twice the measured
2.672 GiB peak process-tree RSS, rounded up to a GiB. A scope launch failure or
cgroup memory exhaustion makes the check unavailable. Exhaustion names the
active graph or the group running at that point.
The TypeScript launcher refuses package compilation in commit-triggered entry
loads. The rolling worker owns package typechecks.

The 0.3 rolling scheduler compiles affected packages, including directly
changed plugins, at the newest HEAD when their turn starts. It probes
intermediate revisions only to attribute new diagnostics. The runtime entry
check and its first-parent attribution use a separate rolling lock and worker
worktree, sharing the worker's Git object store and existing `gate-entry-loads`
admission. Attribution reuses judgments for identical Git trees. The board
reports a pass that leaves its previous verdict in place and reports pending
runtime attribution. Only a green runtime verdict can advance the QA green
check. The broad entry,
bundle, and export report compares HEAD with its last checked revision. It
records the HEAD verdict before probing for the introducing commit. Attribution
requires a matching failure against that commit's exact parent. If a probe
cannot complete, the report names the checked HEAD and leaves the culprit open.

The rolling verifier checks the current integrated HEAD and retains exact-tree verdicts for reuse.
During a batch, each free compiler scope follows the latest relevant HEAD while other scopes finish.
Before the next batch starts, the follower lets conflicting turns finish and selects the newest HEAD
so continuing landings cannot starve the combined verdict. It reports new diagnostics for each
workspace as soon as its exact comparison is available, even when a sibling comparison is incomplete.
Only a complete green comparison across all required scopes for one exact tree advances the verified ref.
On `v0.3`, the `--rolling-generated` verifier has its own lock and publishes
website Action data, Plugin SDK Action DTO types, API documentation, workflow
starters, and bundled plugin manifest assets in one follow-up commit. It renders from the newest committed
tree. If the branch advances without changing any generator input, the writer
applies the finished projections to the newer parent. If an input changed, it
lands the proven copies on the current tree, except files that changed there, and
renders again. It leaves the branch alone when the projections are current. Its
expanded checkpoint starts with a full verification. Ordinary source packets
leave these paths to the writer unless a source change needs a matching generated
module to pass the import check.

The writer also owns the generated files that run in the product: the Action
runtime allowlist, family tables, RPC registration table, SDK browser barrel,
public toolchain metadata and Protocol package exports. Generator and
publication failures appear on the board and in `verdicts.log`. Healthy families
can land during a failed batch, while the checkpoint waits for the failed families.
The proof checks the rendered outputs and the files that
import them. Broken imports elsewhere stay with the ordinary checks and do not
hold back `refs/p03/generated-current`. An import failure names the importing file. A changed failure posts a new RED.
Successful rechecks log `ROLLING-GENERATED-GREEN`, and follow-up publications log
`ROLLING-GENERATED-LANDED`.
A complete compiler and broad verdict on integrated HEAD covers its landed
first-parent history. The rolling owners retire covered exact-report requests
using verdicts already recorded, including narrower coverage when only some
scopes have completed. Unavailable verdicts stay explicit in `verdicts.log`;
requests still missing coverage remain pending. Withdrawn or off-chain
requests are adjudicated once without running checks. Intermediate revisions
are checked only to attribute a red observed at HEAD when the existing
report owner needs to identify the landing commit.
When a full verdict rotation leaves a pending scope's checkpoint unchanged,
the verifier logs `ROLLING-STALE` and alerts the configured coordination recipients once for that
checkpoint. A deferred scope uses its next eligible recovery turn to check the
latest HEAD. If recovery fails, the verifier logs `ROLLING-STALLED` and keeps the
last judged checkpoint. The verifier withholds the verdict if a compiler
diagnostic cites a repository path absent from the judged tree. Installed
dependency diagnostics count toward the verdict and identify the matching
`pnpm-lock.yaml` Git blob. A worker installation with a different lockfile
produces an incomplete result for its scope. When SSH times out connecting
to a dedicated rolling worker, the verifier logs the transport error and
tries one eligible worker using its existing rolling worktree. If the
alternate fails, that scope remains incomplete.
Exact-tree row workers report dependency preparation, compiler admission and
the active project in the default verifier log. During quiet compilation or
preparation, a worker samples CPU for its own descendants at the admission
broker's cadence. A turn with no reported progress for the broker's idle
window closes that worker's SSH custody lifeline and records
`worker-progress-stalled` as incomplete. The scheduler can retry the unfinished rolling scope on its next eligible turn.

Waiters that have waited past their class’s longest recorded successful run
are served first in arrival order. A waiter must be eligible to hold capacity
before its age can block smaller admissions. Waiters above achievable memory
keep their queue age and floor while eligible jobs use free capacity. Classes
with no recorded duration use the existing head-reservation rules.
The broker accounts for a managed compiler's reservation alongside other
pending launches. A compiler waiting for memory keeps
its arrival while fitting work can pass. A reservation that cannot fit above
the emergency level on an empty host receives a capacity refusal.
Before recording the compiler grant,
the broker rechecks host headroom. If headroom fell after the offer, a waiting
request releases the offer and keeps its queue age. A non-waiting request gets
a busy result. The compiler's dedicated scope still enforces its memory cap.
The `gate-entry-loads` class has a two-core share for one entry load.
Additional entry loads can use ordinary CPU and memory when their recorded
run time fits the existing backfill window for a non-gate head. Waiting entry
loads beyond the share cannot reserve capacity as head.
The shared runtime producer (`source-bundle` running
`apps/stack/scripts/build/build_source_runtime.mjs`) and the shared web export
(`source-web-export` running `apps/stack/scripts/build/build_source_web_ui.mjs`)
are served before ordinary waiters. For a pnpm revision on a Linux source
mirror, the revision installer checks for a completed installation with
matching inputs before requesting a `dependency-install` grant. The remote
producer pins that installation through the compiler wait, runtime publication,
and any web export it was asked to publish. Managed runtime publications,
exact validation admission and dependency mounts, and routed replica readers
share the selected worker target's `cliHomeDir/stack-state` revision install
store. A missing or incomplete
installation requests the cold-install grant. After getting the grant, the
installer checks for a completed match again before fetching the archive or
installing dependencies.
The runtime producer reuses a completed exact bundle before seeking build
capacity. A new revision capture stages only its requested components and
their required inputs. A daemon-only capture skips Home's Prisma generation.

The rolling HEAD typecheck
(`scripts/workspaces/commitPackageTypecheck.mjs`) requests priority admission for
its shared baseline. Each batch starts from the newest HEAD and keeps that exact
revision through the verdict. Concurrent scopes prefer separate worker
worktrees, including while they transfer the Git objects.

#### Publishing a partial commit

Use the private-index writer for the exact hunks you own.

```bash
node scripts/git/commitFromPrivateIndex.mjs --message-file message.txt --patch-file change.patch
```

Reserve `--queue-first` for a designated fleet repair blocking other publishers.
It puts a new render ticket ahead of ordinary waiters. It does not interrupt an
admitted head, change a running ticket, or skip any checks.

Generate your patch with Git diff context. Pass `--base <sha>` when the patch
was authored against an earlier ancestor of HEAD. Use `--dry` to validate and
print the candidate SHA without moving HEAD, pushing, or reconciling the
checkout. Exact repository-relative paths after `--` include all working-tree
changes in those files. Use patch mode for files shared with other lanes.
Packets exclude `.project` and require one `Lane: <board name>` trailer on v0.3.

The writer checks syntax, missing names and local import closure through the
committed gate, along with applicable lockfile and migration checks. Committed
gate imports come from the tooling revision. Develop gate edits privately.
A tooling change can require replay with the updated launcher.

The writer waits for a preparation seat before rendering and checking. When an
active dependency refresh blocks a render, the writer keeps that seat, waits
for the refresh outside the publication lock, and retries preparation. The
wait notice includes the dependency writer's systemd unit or invocation when
available. The writer takes
one publication lock after preparation. If the parent moves, it
replays against the new parent and reuses checks only while their inputs still
match. The import check repeats only the imports that the landed files can
change, or every import when module resolution can change. A source packet with no generated changes carries no generated entries
into replay. The gate can reuse that work when the writers can account for the
parent's changes from their recorded inputs. When a full render has to repeat,
the gate reserves the next full
opening until publication settles or preparation waits for disk or dependency
refresh. Already running renders and quick publications can continue.
During a multi-plugin retry, new scoped plugin edits wait for its reservation
to clear before borrowing a quick seat. Other scoped work can continue.
When both the patch and its new parent modify a generated file owned by a
registered publication renderer, the gate can regenerate that file from the
merged source. An unresolved conflict returns `stale_base`. Refresh the patch
and resubmit it.
The first corrected submission can reuse the refused packet's preparation
position on v0.3. Keep the same Lane trailer, commit subject and authored
paths when refreshing the patch. A refusal during preflight before admission
has no queue position. Existing preparation seat holders keep their seats.
Merge packets require their original first parent. On v0.3 the gate pushes
fast-forward only before updating the local ref by compare-and-swap. It can
fetch and fast-forward to a competing publication if local work permits it.
The writer logs the recovery command before moving the checked-out ref and
reconciles the checkout and shared index after publication. Send dependency
reconciliation conflicts to the dependency refresh owner.

After publication the private-index writer applies landed changes, including
deletions, when the live file still has the exact parent bytes and the shared
index carries the landed entry. For unstaged text drafts the writer also
applies disjoint edits when the three-way merge adds exactly the missing
landed hunks at their translated positions. It preserves staged changes,
competing edits and unproven deletions. A landed commit with held
paths emits a `checkout-reconciliation` publication segment with verdict
`landed-with-checkout-holds` and the path and reason for each hold. Nobody
merges held files by hand: the checkout keeps its version, and a later landing of
a held file is refused while it would undo the landed lines. `--sync-commit` realigns
only the shared index.

Source lands first; the rolling writer then derives every registered generated
file, including those that run in the product. Cold entry-load
workers release their admission and exact checkout lease between stages, and
the first execution arrival survives dependency preparation.

Each landing starts `--rolling-types` unless one is already running. It compares
the TypeScript files changed since its last completed verdict, and their direct
importers, at one exact HEAD. Commits that land during a comparison share the
next one, which runs in a new process with the current tooling. A new error goes
to the lane that last changed the file in that range, or to P03 ORCH if the
range left the file alone. `ROLLING-TYPES` lines in `verdicts.log` name the
base and HEAD. An `INCOMPLETE` line means the comparison did not finish, and its
range stays in the next one. Importers reached only through a barrel are left
to the complete package and app check below, which can take hours.

The rolling verifier checks the newest committed HEAD for package and app
type errors, entry-load failures, producer closure, stale generated outputs,
and bundled plugin failures. A new HEAD is picked up on the next pass. For a
regression, the verifier uses prior green evidence to locate the introducing
commit and routes a fix-forward request to its `Lane:` owner. An unavailable
check remains incomplete. The package and app compiler verdict pins one landed
HEAD. Worker checkouts materialize the corresponding Git tree. The verifier
withholds the batch if a compiler or declaration diagnostic cites a file absent
from that tree. The verified ref advances after a complete green batch. Red compiler
attribution uses the recorded batch bounds. The executor ranks eligible hosts
using available capacity and expected admission. Apps publish their accepted
compiler results as their scopes finish. Package completion ages independently
from the whole-HEAD verdict. The rolling coordinator stays active between commits,
restarts between batches when `scripts/workspaces` or the installed compiler changed,
and posts one board HOLD when a package reaches three hours without a completed
result. Disk advisories run after publication.

A HEAD repair closes its finding when the reporting check passes on a HEAD
containing the repair. Run the exact command on that HEAD or in a worktree
created from it with its own install.

In v0.3 development, the post-commit follower also sends added or changed
tests to an execution worker. A single pending test-changing commit is checked
on its own Git tree, even if later source-only commits have landed. When several
test-changing commits accumulate, the worker checks the changed tests that still
exist at the newest HEAD. The verdict records the checked tree. A coalesced
failure is routed to a test author only if it also fails on that author's exact
test-changing commit. If HEAD moves, the follower finishes any comparison
already in progress and checks the newer revision next. Failures without
a completed comparison stay RED on the checked revision without an author
assignment. Worker refusals and configuration, collection, and
suite setup failures are reported as INCOMPLETE with the worker identified.
A batch can report both RED test outcomes and INCOMPLETE worker checks. The
worker checks each Vitest file through its owning config and project.
The controller streams the selected paths. The worker passes the selection file
to admission and to the replay process.

For Protocol and Plugin SDK declarations, the controller admits the original
comparison, materializing one exact Git tree at a time. The dispatcher removes
the scratch, including compiler emit output, after success, failure or
cancellation. It links workspace packages from each judged tree. A newly added
package has no parent diagnostics. The controller can reuse the published
installation when its pnpm lockfile supplies the selected packages' external
dependency closure. Workspace changes and unrelated importers can reuse that
installation. When the external closure differs, the report uses the exact-tree
worker's dependency preparation. One finite worker dispatch receives the
judged Git objects and committed tooling. It prepares each tree's dependencies
in the dependency-install class before taking that tree's compiler admission.
The compiler grant ends with the tree's verdict. Only the on-disk worktree is
kept between dispatches. A busy worker yields to the next worker. If no worker
can judge, the report returns `declaration-comparison-incomplete`.

Once the declaration comparison is admitted on Linux, the broker stops it
after five consecutive minutes without observed process-tree CPU progress or
twice the longest successful duration recorded for that command identity on
the host. Queue time is excluded. A stall logs measured elapsed and CPU values and any
recorded duration and peak, releases the admitted job and returns typed
incomplete to the report.
Priority waiters keep arrival order within their rank. An eligible priority
head pledges releases immediately. A managed compiler below its memory
requirement keeps its arrival and waits without a pledge. Fitting work does not need a duration estimate
to pass this waiter. When that compiler is queue-first, no later waiter pledges
memory ahead of it, including an overdue one.
The Expo dev-startup web UI build also ranks as a shared producer because
borrowed-UI lanes wait on its output. Waiting clients reconnect to a successor
with their original arrival and first acknowledged order within that
millisecond. Focused test runs (the `focusedTest` classes in `command_resources.mjs`:
an explicit selection of up to ten existing test files, owner ruling 2026-11-16) rank
between the producers and the commit gate compiler, so a routed focused run starts at the
next free slot. A preparation step (`native-custody`, `package-dist`, `source-asset`,
`dependency-install`) is a prerequisite of every run waiting on its output, so it takes
the highest class rank among the runs currently waiting on it, or its own rank when
higher: the routed body exports the run's admission class to its
bootstrap and preparation as `HAPPIER_ADMISSION_PREPARES_CLASS`, the client sends it as
`preparesClass`, and the broker takes the maximum over waiting requests for the same
step (same class and publication locks, or the same command identity without locks).
Other classes ignore the field. The broker serves overdue waiters in arrival
order. After an overdue grant, one fresh focused test can run before the next
overdue waiter if it fits. This reserves no capacity and leaves queue-first
preparation ahead of both. Ordinary focused work from a sparse worktree gets
the first fitting turn ahead of explicit exact validation. After a focused
grant, an aged exact request gets its existing opportunity to run. A failed
offer does not spend either turn. Named queue-first work and ready retained
turns keep their priority. Within the 22m24s bound, QA reload preparation
(`source-reload`) and learned wait durations can precede rank. The overdue rule
prevents sustained ranked arrivals from starving rank-0 work
(in one November 2026 measurement, package-dist and
native-custody waited 2.5 h while focused runs and producers kept heading the queue).
A publication-blocked waiter keeps its original arrival time. It holds no
capacity reservation and other eligible requests can start while it waits.
The sample's `head.headPriority` is the head's rank (0 = ordinary).
Each admitted client retains a pathname socket listener
for its payload's lifetime; closure of the broker's peer connection releases its reservation
and removes that slot's pathname, so a killed holder leaves no socket file behind.
Count held slots from the broker sample (`activeCount`, `reservedMemoryKiB`), never from
`slot-*` files or holder PIDs. Queued notices print the floor the broker reserves (the
identity's recorded peak), not the client's class floor.
Waiting clients block on their control sockets without polling or process walks.
Admission uses no owner/waiter files, PID reaper, separate backfill allowance or fixed
job-count ceiling. Process and scratch custody retain their separate lifecycle owners.

In current 0.3 development, dispatchers derive each admitted command's nearest-rank
p99 from the compact per-class projection `duration-projection.json` (the 200 most
recent successful run times per class), never from the append-only
`provenance.jsonl` audit log. Run time is the admitted payload's duration reported
by the worker's admission client (`HSTACK_ADMISSION_RUN_MS:<id>:<ms>`), so worker
queue wait is excluded; commands without admission record their wall time. That
class p99 describes the run's own payload admission only: preparation steps and
producers inside the payload do not inherit it (windows2-linux 2026-11-18: a 1 h 50 min
plugin batch carried its run's 404 s p99 and disabled backfill). The broker instead
gives a request without a duration the nearest-rank p99 of its command identity's
successful admitted run times (`identity-durations.json`, 200 per identity). A
zero exit teaches the current broker even when it adopted the slot from a
previous broker. Duration starts at the original admission time. An identity
without a recorded success has no duration. Past one p99, an existing resource observation can replace the
slot's floor with its current dedicated-scope working set. That memory is already
charged to the host. The original floor still applies if a valid scope sample
is unavailable. The broker reports an `overruns` entry once a running slot passes
four times its worker identity's learned p99, or four times its own class's
learned p99 when identity history is unavailable. The validation class accepts
its established targeted and full validation history labels. A slot without an
applicable estimate contributes to `durationHistoryUnavailableCount`. The
existing Load Sentinel publishes one Board notice per worker and slot when
work is queued, including the observed waiting count and the sanitized
launcher identity if available. The broker pushes the threshold crossing and
subsequent queue changes. Cancellation stays with the command owner.

The `provenance.jsonl` audit log is the active segment of the current UTC day. The
first row written on a later day seals it as `provenance.<first-row-ms>.<inode>.jsonl`
(hstack-exec checks the first line and delegates to `execution_provenance.mjs`), and a
sealed segment is deleted once all of its rows are older than seven days, the longest
window queue and incident audits compare. Sealing and expiry print one
`[execution-provenance]` line. Read the latest rows with `tail -n`; for a time window
across segments use `node apps/stack/scripts/utils/dev_targets/execution_provenance.mjs
--since <ms|ISO time> <stack>/dev-target-command-load-native`. Never load a segment whole.
Ordinary sparse focused tests write `routed-focused` arrival, grant and terminal
records to this same audit. While a request is attached, the controller writes one
`offer-refused` row per worker for each distinct result code and capacity reason.
Join these rows and grants by `executionId` and `target` to see which workers
received offers. Older controllers omit refusals, so missing rows alone cannot
prove a worker was skipped. For fixed arrival windows, count the original
arrivals and use controller monotonic elapsed time for offers, grants and outcomes.
Compatible Linux workers also report `test-start` when the exact Vitest reporter
initializes, before test collection. The row carries controller elapsed time to
receipt and worker elapsed time from checkout start to reporter initialization.
Older carriers can settle without an observed start.
Count a typed worker verdict as test evidence. A failed setup, pending request,
legacy opaque exit or grant alone provides no assertion verdict.
The existing load sentinel watches one broker stream per configured POSIX target
and posts each overrun slot once per sentinel lifetime. Slot changes and one
broker-derived threshold wake push updates without polling or rerunning source
graphs. Current clients re-advertise duration metadata through their existing slot
socket on succession; older clients retain capacity reservations without duration
attribution. Existing brokers and the sentinel adopt this through normal succession
and reload; dispatchers do not restart them.

In current 0.3 development, the controller alone holds the dispatch reservation
lifetime lock; transport and control children close their inherited descriptor.
The existing custody sweep can therefore retire a remote execution after its
controller dies. The remote wrapper publishes its custody record before starting
the worker. Before executing the payload, the worker atomically adds its process
group and kernel start identity to that same record. If the wrapper crashes,
explicit cancellation and the orphan sweep use the surviving worker's recorded
identity; a missing wrapper alone no longer discards custody. Legacy records
without a worker start identity retain their existing live-wrapper cancellation.
Native custody can leave an unconsumed cancellation marker after a 255 exit or a Stop before delivery. The orphan scan skips it, and it affects only that execution ID.
Workspace captures use the same owner-stamped allocation and
abandoned-staging reaper as publication staging. The next capture reclaims
captures whose recorded owner has departed; live, uncertain and foreign-host
owners are retained. Capture scans do not apply legacy staging rules to other
OS-temp directories. Older unstamped capture directories require explicit cleanup.
Owned foreground cancellation keeps the custody group leader alive while the
existing termination owner escalates signals and stops remaining workers. The
command result crosses the existing IPC channel and is returned after custody
closes; AbortSignal errors also settle after cleanup. SIGHUP retains its signal
identity through this termination path.

In current 0.3 development, finite workspace publishers declare their existing
package/publication leases to `workspace_build_admission.mjs`; the broker
coordinates capacity with each client's nonblocking resource acquisition.
Plain and workspace demand share one broker queue. AUTO reroutes pre-dispatch capacity refusals through the eligible
pool once, then uses the existing candidate ranking to join one healthy worker's
queue. Each abandoned attempt keeps the native refusal reason visible in stderr.
An active dependency publication during preparation waits on the selected worker
through the refresh owner's completion signal, without preparing the remaining pool.
The read-only host admission sample carries the broker's cached
queued class floors across controllers. Heavy AUTO scoring includes that queued
demand against unreserved memory, using each request's canonical class floor.
Preparation-only composite commands use the same placement class and headroom
scoring without reserving capacity for their parent shell. Available CPU and
queued CPU demand travel in the existing cached broker sample; placement adds
no CPU probe or cache refresh to obtain them. Older samples without CPU fields
retain their memory ranking until the existing cache owner refreshes them.
Workers with no headroom retain their existing last-place pressure, scaled by
queued demand against total physical memory. Lightweight placement ignores it;
a later heavy command refreshes an incomplete light sample through the same
cache owner. Prerequisites, requested runtime capabilities and host load share
one SSH observation. AUTO calls with the same command, cwd and capability
requirements reuse a completed observation for the existing load-probe TTL;
explicit targets and eligible pinned-compiler requests observe afresh. The
configured unavailable-probe TTL still owns actual admission, synchronization
and pre-session SSH refusals. Older positive cache records without prerequisite
identity refresh through the same probe. Warm compiler
affinity does not override queued demand. Queue waiting retains its custody, FIFO ordering and
cancellation without repeating selection, synchronization or bootstrap. Busy
workers receive no failure TTL and do not justify local fallback. Runtime-control
alternative probes remain nonblocking while their original waiter retains custody.
For commands that require dependency preparation, the same cached host sample
also observes the canonical dependency writer. AUTO considers ready peers before
a worker whose installation is being refreshed, and logs that deferral. An
explicit target retains its wait; an entirely busy pool remains eligible for
the existing worker queue. This observation adds no failover timer or deadline.
After a capacity offer, a publisher tries its leases without waiting;
a busy attempt releases every new lease and its offered capacity while retaining
its demand and original queue order. Relevant resource changes wake blocked
demand. Only a ready lease transaction is admitted. The
generic compiler, CLI-common, SDK prepared-script, CLI readiness
and source-bundle publishers use this path; prerequisites finish outside their
publication transaction. Completed source-bundle lookup, recovery and selection
use short publication custody directly. Standalone and in-process publishers
try all declared resources without waiting, release partial acquisitions before
an event wait, and never retry an error from an entered publisher.
Package-manifest and exact-entry facts preserve placement and effective compiler
class while letting finite publishers reserve their own envelope. A lifecycle
containing a finite publisher can also defer to its canonical TypeScript leaf
after prerequisite publication. Source-typecheck runners admit their compiler
leaves without dependency publication. Raw compiler binaries and scripts
without phase-owning publishers retain outer admission with reentrant leaf
validation. Explicit command environment/cwd overrides participate
in that same policy. No second class table, admission budget or deadline is added.

Typecheck placement retains the envelope of its declared producer graph; each
compiler phase acquires its own admission. A CLI test project that references UI source therefore includes the UI
declaration producer's envelope; narrower CLI projects retain their own class.
Nested native commands reuse their containing job's socket-backed reservation.
The parent declares the composed workload's floor before it starts. A larger
nested request returns `HSTACK_NESTED_ADMISSION_CAPACITY` rather than enlarging
the parent's floor, waiting for extra capacity or creating a second slot. Joint
publication workers require their containing admission instead of creating a
second holder when the communicated identity is invalid.

Package input fingerprints use the actual package workspace's compiler-owner
scripts, not a different checkout selected by the running Stack's environment.
Explicit captured-origin remapping remains supported. A compiler-owner change
invalidates that workspace's cached output through the existing build owner;
an unrelated runtime checkout's script change does not.

Finite package captures also contain the public `hstack-exec` launcher used by
self-dispatching build scripts. Its physical repository root must remain the
captured root so manifest lookup preserves the package's declared admission
class. The public build and its lifecycle hooks still run unchanged.

The same publisher's `.happier-build-inputs.json` record can retain worker-local
output verification alongside its content digests: size, device, inode, and
nanosecond modification/change times. Matching every field reuses the recorded
digest. When only timestamps change, a matching content digest lets the reader
reuse the output without publisher admission. Membership checks remain active,
including retained live outputs. Old or copied records verify once before the
publisher persists proof under its publication lease. Proof is captured from final
published paths and written atomically last; it does not change semantic output
identity or establish artifact authenticity.

Warm pnpm bootstrap checks the live pinned version before fetching an archive.
Cold archive verification and installation acquire the existing dependency-install
reservation before dependency-writer custody; the installer inherits that
reservation. UI source-test renderer compilation similarly acquires the existing
source-bundle reservation before invoking its esbuild generator. Preparation's
reservation ends before the later payload acquires its own envelope.

In 0.3 development, queued admission clients retain socket control while the
broker observes relevant workspace-resource releases. Waiting adds no per-client
custody worker, process census or catch-up timer. While resource-blocked requests
exist, one broker catch-up uses the workspace watcher's one-second cadence to
observe canonical owner status, including death without a filesystem release.
Unchanged snapshots neither reoffer work nor resample capacity; the catch-up
stops when no request is resource-blocked. JSON dependency/publication locks
reuse the workspace lock's notification mechanics while retaining their own
owner recovery and FIFO rules; heartbeat-only writes do not rescan healthy
contention. They share the workspace watcher's one-second catch-up default,
bounded by their existing acquisition and stale-owner budgets; legacy 125/250 ms
poll settings do not keep healthy owners on periodic scans.

Dependency-contention tests use fixture-owned installations and worker repository
roots. An isolated test home does not isolate a checkout-rooted dependency gate:
holding the real checkout's gate can block every other validation publisher.
Resolve the tested gate before acquiring it and keep it inside the fixture.
Captured-installation tests retain the canonical alias to that fixture-owned
installation rather than locking the shared checkout or mocking a busy bit.

The broker's workspace-resource watches filter shared lock directories to the
leases and publication-priority entries consumed by blocked requests. A
resource-busy attempt releases its partial leases and offered capacity, retaining
its original queue order. An unrelated arrival does not reoffer unchanged blocked
demand; the relevant resource change makes it runnable again. Capacity waiting
uses the broker's shared capacity observation, slot-release events and recovery
loop, without a per-waiter observer or resource walk.

In current 0.3 development, joint resource attempts and ordinary waiting
publishers share the bundle-lock owner's publication preference. A group keeps
its original age across publication contention without retaining actual leases
or capacity. The admission client retains that same scope across busy resource
attempts and withdraws it on acquisition, cancellation or exit. Dependency
blockage or capacity denial suspends its preference and retrying restores the
same age. The host broker orders its own offers. Its granted client may use the
first eligible publication preference on a contested path when the broker
observed that preference and its owner is still queued there. The broker holds
that path's turn through the provisional offer until the client is ready or the
offer returns. Other paths, including available alternatives, remain usable.
An earlier independent publisher keeps its turn. Existing priority claims
retain their handoff and the bundle-lock owner still acquires the actual lease.
A group blocked by another scope's publication lease yields its free sibling
resources to newer work. Its original age remains on the contested resource,
and resource-change observation restores preference when that blocker releases.
The group's own partial leases do not make it ineligible.
An authenticated holder of a resource needed by an older group may acquire a
free prerequisite to finish and release that resource, but may not wait while
holding it. Invalid soft-preference records grant no ordering authority and do
not make live records reapable. Observers exclude their own preference changes;
they still observe other participants and real resource changes. Already-loaded
publishers do not adopt this ordering until a new invocation loads current code.
Capacity denial is pushed from the host admission broker to the waiting client's
existing priority scope. Tooling updates to this path require a new broker process
and new queued client invocations; restarting only the broker cannot update a
client's loaded code. Admitted payloads retain their reservation across broker
replacement and are not replayed. Busy publication diagnostics identify the
blocking lease, priority claim or priority predecessor, even when the base lease
is absent.

`hstack-exec --cwd=REPO_RELATIVE_PATH -- COMMAND ...` also works with AUTO
placement. The selected target resolves the path against its repository; AUTO
retries retain it, and configured local fallback resolves it against the local
repository. Absolute paths and parent traversal are rejected. `--env` and `--tty`
still require an explicit target.

Admission refusals preserve the broker's typed reason. `dev-targets status`
consumes cached available, reserved and queued memory with active/waiting counts.
Queued commands block on sockets and can be observed through that status,
without a deciding-head PID or a per-decision kernel mutex.

Authenticated descendants may reenter their own leases and envelope. In current
0.3 development, native joint admission can wait for foreign publication resources
when the descendant retains no inherited publication lease. Each busy attempt
releases every partial acquisition before observing resource changes and reuses
the containing reservation. A descendant retaining an
inherited publication lease still refuses a foreign wait with
`HSTACK_WORKSPACE_ADMISSION_ORDER`. Raw lock-only consumers remain nonwaiting
beneath charged admission; resource-aware waits belong to native joint admission.
An inherited lease cannot queue a larger compiler or capacity request either. Declare
that producer's complete resources through joint admission before entering it.
Local prerequisite preparation likewise precedes admission. Ordinary Linux CI
keeps its compiler-admission exemption; non-Linux retains its existing execution
policy and canonical workspace leases. These changes do not replace already
loaded launchers; a stranded old invocation requires owner-controlled retirement
and reinvocation, never an unrelated Stack restart.

In 0.3 development, routed Linux commands get a unique disk-backed `/var/tmp/hstack-*` lifetime root before admission, preparation and payload execution, exported as `HAPPIER_REMOTE_EXEC_COMMAND_TEMP`. It supplies the default `TMPDIR`; an explicit `TMPDIR` stays unchanged and caller-owned. The 22-byte default path leaves room for the 45-byte Chromium singleton socket suffix within Linux's 107-byte Unix socket path limit. After the payload group stops, custody reuses its process-binding inventory to remove that command's scratch, including package-manager scratch and killed test fixtures. A surviving group, inherited command-root/`TMPDIR`/test-root binding or unavailable newer-process observation retains it. Worker disk maintenance sweeps `/var/tmp` and the former target CLI home's `tmp` using the same retention rules. Non-Linux commands still default to shared disk-backed `tmp` under the configured worker CLI home.

For scoped exact offers without external readiness probes, Linux custody can
reserve the default scratch path and register it at launch. A definitive
pre-grant refusal releases the empty directory directly. Admitted payloads
still require the full live-reference check, as do nonempty directories.

In current 0.3 development, the POSIX remote custody owner emits `[preferred-execution] custody_signal ` followed by one JSON object for each TERM/KILL it attempts. Find these lines in command stderr or the controller log that already captures it, including successful explicit cancellation through either dispatcher. The event carries UTC time sampled immediately before the signal, execution id, teardown reason (`completed`, `lifeline_eof`, `signal`, `orphan`), signal, target PID/PGID, the collected PID/start-token members and the actual syscall result (`0` for success). It is written as one complete line immediately after the syscall, with no argv or environment. Completion with no signal attempt emits no signal event. These records establish this owner's attempted signals; their absence does not identify an external signal sender or explain a historical daemon exit.

In current 0.3 development, explicit routed cancellation asks the worker to
end the recorded command tree. POSIX custody captures descendants that left
the command's group before signaling and checks their process birth identities
again before forcing termination. Linux custody stops a per-command systemd
scope when that execution owns one. The admission client releases its slot
when its lifetime connection closes. Windows custody reports the result of
tree termination for the recorded PowerShell process.

For broad local collection, inspect `node scripts/pipeline/run.mjs checks --profile fast --dry-run` first. For a focused rerun, use a workspace command or `checks --profile custom --custom-checks integration,typecheck --install-deps false`. Custom selection is exact, not an implicit full baseline. The checks owner collects independent failures and returns nonzero; install failure still stops dependent checks.

Local and hosted profiles share selection policy ownership in `scripts/pipeline/checks/lib/checks-profile.mjs`, but are not interchangeable matrices: local profiles preserve local toolchain coverage; hosted profiles include platform/runner jobs. Read the current command help or workflow inputs instead of assuming a local `fast` result certifies hosted `release` coverage. In 0.3, route these commands through `hstack-exec`; its public test scripts already do so.

In 0.3 development, a direct `hstack-exec` invocation from a configured Mac workspace delegates to its active primary execution host through the existing execution-host bridge. The authoritative host's native dispatcher then selects a worker using its own current configuration. Package working directories, launcher flags, explicit environment arguments and exit results survive that handoff. Explicit `--local`, already-placed children, CI and sandbox invocations retain their local paths; candidate profiles do not activate delegation.

In current 0.3 development, active execution-host delegation retains a running guest when only capacity or toolchain updates are pending. It warns with the pending update instead of requiring provisioning or a VM restart before Stack control and command execution, including 0.2 commands using the 0.3 controller. Each guest command still enforces its own tool requirements. Doctor continues to report full provisioning compliance; candidate execution, unavailable guest session management, creation identity drift and security configuration drift remain blocking. The existing known legacy Lima service-forward cutover exception remains transport-specific. Delegation does not apply updates or restart the guest.

The development launcher also accepts `--repo=/absolute/sibling/checkout` before its other options. That checkout has a separate command placement policy and mirror on the configured command-placement subset; change the subset through `dev-targets placement set commands ... --repo=...`. Its Mutagen project uses the same ignore policy and `no-watch` at both ends for targets without service placements, including unused targets. These targets synchronize at explicit sync or command-admission barriers. Templated Mutagen monitors select owned names in the template so temporary session absence during project replacement does not terminate observation. Service placements retain their configured hosts and roles, with source watching for service targets, but each destination uses the sibling checkout's name under that host's configured mirror parent. Linked Git worktrees can share a Stack identity; inheriting its service placement never grants two alphas the same destination. Hosts excluded by the command policy remain available only through their supported explicit placements. The project seeds each new session once, then crosses the existing selected-target synchronization barrier on dispatch. Admission, AUTO retries, custody and dependency freshness remain 0.3-owned. When a routed command needs dependencies or workspace preparation, the selected worker checks the synchronized Protocol exports after dependency setup. This applies to the primary checkout and to siblings. Dispatch leaves authored files unchanged on both machines. If the check reports stale exports, run `pnpm --filter @happier-dev/protocol generate:exports` in the source checkout and rerun the command. External Protocol preparation holds replacement custody on the sibling checkout; it borrows lender read custody only while mounting tools. The finite preparation uses the shared build-input publication check, so a dependency refresh can proceed during the build and a successful preparation spanning changed dependencies is rejected with `BUILD_INPUTS_CHANGED` for a visible rerun. Routed dependency readers borrow the worker's current dependency publication with matching install inputs for the duration of the command, including native tests, typechecks and opaque readers. The existing shared installation owner prepares different dependency inputs once; publishers and dependency writers keep their own preparation. The replica owns its source links, runner caches and generated outputs. A command-owned replica with an older private installation holds its module views aside while it uses shared tools, then restores the original paths without installing into them. View staging stays on the replica filesystem; command scratch supplies its lifetime even on a different filesystem. Its next preparation retires interrupted mounts after command scratch custody releases them. Abrupt termination can leave original module views in the holder until replica retirement; their installation data is preserved, rather than promising restoration after a crash. A direct routed reader on a command replica can share its mounted revision installation with another reader that requests the same inputs. The replica writer publishes the links, then each command holds a checkout reader and pins that exact installation while it runs. A replacement of the same checkout waits for its readers. A separate replica can use a different installation concurrently. Native or generated-client preparation that writes dependency outputs keeps its existing writer custody. When the last dispatch reservation on a worker settles, completion retires the marked command replica at that destination. Collect needed workspace files during the command or write them to an explicitly retained output path. An unknown remote outcome keeps its reservation until custody settles. Later sibling dispatches also sweep replicas whose source disappeared or whose admission and completion are older than the one-day recovery window. Per-source lifecycle custody serializes reservation publication with retirement. An offline worker leaves its replica pending, including when that worker is outside the AUTO pool. When a host leaves the controller’s target configuration, the historical sweep releases its controller state without contacting that host. The historical sweep releases the global Mutagen project lock before worker transport. Completion holds that lock while it pauses the exact session and removes the replica. A single process census per worker batch retains replicas used by running commands, including commands that changed directory; unavailable process visibility retains the batch. From 0.2, the optional thin `apps/stack/bin/hstack-exec` delegates when its executable 0.3 sibling exists. Without that sibling, or with `HAPPIER_ROUTED_EXECUTOR=0`, it executes locally with native stdio, exit and signal behavior. Ordinary 0.2 package scripts are not automatically rewritten; invoke them through the wrapper.

The lane worktree `release` command also retires the current project's command-only
Mutagen sessions by exact identifier, including those still watching. It retains
the project if the checkout has a routed reservation or another project is still
syncing that checkout. A later dispatch prepares the project again.

In 0.3 development, the POSIX launcher refuses an implicit command checkout
when you invoke it from inside a different Git checkout. Run that checkout's
launcher or pass `--repo=/absolute/sibling/checkout` to the shared launcher.
`--cwd` selects a directory within the command checkout.

For a 0.2 Yarn checkout, run the 0.3 executor from the linked checkout root,
for example `../0.3/apps/stack/bin/hstack-exec --repo="$PWD" --cwd=apps/ui -- yarn typecheck`.
The selected worker runs that checkout's Yarn bootstrap. When a command
requires that bootstrap, explicit local placement and local fallback exit 75
with `HSTACK_WORKER_REQUIRED` before installation.

Routed Playwright commands prepare the default headless Chromium shell from the
`@playwright/test` installation visible to the command. This includes command
replicas that borrow an installation with a different browser revision. The
worker uses Playwright's user cache or the explicit `PLAYWRIGHT_BROWSERS_PATH`
override, which test Home isolation preserves. A cached executable skips the
installer. A download failure emits `HSTACK_PLAYWRIGHT_BROWSER_INSTALL_FAILED`
and leaves the command's exit status to the runner.

In current 0.3 development, each preparation inherits the executor checkout's
current command policy and fallback for sibling commands. The inherited pool uses
eligible POSIX command workers. The sibling's service placement is configured
separately. Only `dev-targets placement set commands --repo=ABSOLUTE_SIBLING`
marks a saved sibling policy as explicit (`commandExecutionExplicit: true`).
Preparation refreshes unmarked policies. A removed target in an explicit policy
reports an unknown-target error rather than silently rerouting.

In current 0.3 development, sibling commands prepare only their selected target's replica root and retain existing producer-owned mirrors, including service watchers. Extending the project restores previously active peers without probing or bootstrapping them. Placement observes worker tools and resources through the established executor checkout; the selected source barrier then admits the replica root, seeds a new session, and flushes current source before starting the payload from the sibling's working directory. AUTO reports each selected replica-root bootstrap failure and tries another eligible target, including when a previous load probe was healthy. Root failures retain `DEV_TARGET_REPLICA_BOOTSTRAP_FAILED`; cold creation below the target's configured disk floor carries the worker's typed `WORKER_DISK_FLOOR_NOT_MET` reason, floor and free bytes through that failure. Existing ready replicas skip the creation check. Exhausted placement reports every attempted target. A failed selected-target flush excludes that worker with `reason=sync` and AUTO tries the next eligible worker. Explicit pins stay on their requested target. An unrelated unreachable peer receives no replica-root probe and does not block a healthy selection.

Development command placement uses the native `apps/stack/bin/hstack-exec` owner, including POSIX commands launched through `dev-targets exec auto`. CPU load and used/available memory rank reachable targets. For a command that enters a Linux worker's admission broker, that broker supplies the CPU and queue facts: its unreserved CPU and its projected start for this command, counting only the waiters its class rank puts ahead and using the floor the broker would reserve. Only commands without admission are excluded from a Linux worker whose run queue exceeds its cores. `remote_commands.mjs` classifies workloads using the memory envelopes in `command_resources.mjs`. Its generated `native_command_policy.sh` is consumed by selection, Linux/WSL admission, and explicit local execution. The cold `package-dist` envelope is 7 GiB, rounded from a 7,290,444 KiB dedicated working-set observation for a dependency build on windows2-linux. Canonical runtime worker requests use `runtime-build` with an 18 GiB envelope: a successful full daemon build on Linux x64 peaked at 16,442,992 KiB of aggregate process-tree RSS. Adding its legacy 1,608,848 KiB unmeasured margin and rounding up to whole GiB gives 18 GiB.

Two sequential public TS7 app checks on Linux ARM64 on 2026-10-09 observed
maximum process-tree metrics of 18,909,772 KiB for UI and 13,688,852 KiB for CLI.
Adding headroom gave the cold catalog values `compilation-ui` 20 GiB and `compilation-cli` 15 GiB.
These measurements used incomplete import graphs and remain estimates.
On 2026-12-20 the U11 Home compiler on mac3-linux reached 20,447,236 KiB
in its job cgroup before the kernel killed it. Rounding this lower bound up
to whole GiB gives `compilation-server` a 20 GiB floor. A cold Home check books
that value without added headroom; a measured one books its measured peak.

Unscoped and mixed-package checks, commit finalizers, and unmeasured builds start with a 17 GiB cold `compilation` reservation. The 2026-11-19 controller maximum was 11,364,896 KiB of dedicated-cgroup working set across four completed compilation identities. The cold value rounds that maximum × 1.5 up to a whole GiB. Each broker learns independently from its local completed scopes. Serial projects within one package retain their package class. For UI typechecks, `resolveTypeScriptCliInvocation.mjs` selects the compiler once and the resource catalog consumes that selection: Microsoft retains `compilation-ui` at 20 GiB, while tsrs uses `compilation-ui-tsrs` at 12 GiB. The 2026-11-27 UI replay on a Linux build worker reached 10,678,538,240 bytes of cgroup `memory.peak` during declaration preparation, which includes the Node wrapper and concurrent dependency builds. Adding 20% and rounding up to whole GiB yields 12 GiB. The worker checks host availability for its configured floor plus the scope cap before starting the compiler workload. The cap and the Node heap budget apply to the admitted scope.


Cold app compiler requests use their declared class envelope until the broker
has a working-set sample for the same class and command identity. A prior
focused run or a different command targeting the same project cannot reduce
that first reservation.

In 0.3 development, run routed Vitest with a relative `--config` path from the
package working directory. Keep custom configs in the synchronized checkout so
the worker can read them. Worker source sync excludes `.project`, including
`.project/tmp`. The dispatcher uses the selected config's source resolver and
global setup to decide whether the run needs workspace dist preparation. A setup
that names no workspace package and starts no process doesn't need it.

In current 0.3 development, successful sampled peaks are rounded up to whole GiB without that margin. An explicit selection of up to ten existing Vitest files (owner ruling 2026-11-16) uses its package's focused class after the compiler-suite owner excludes compiler consumers and compiler setup: `focused-validation` at 1 GiB, `focused-validation-ui` at 3 GiB and `focused-validation-cli` at 2 GiB (recorded single-file peaks). Directory, missing-file, option-only, larger and whole-suite selections retain their existing class. A focused run placed on the invoking machine (`hstack-exec --local`) and its source-test preparation start without the shared admission queue, inside the jobs slice, with the one-worker grant its class would get when admitted; routed workers and explicit `--heavyweight-admission` wrappers keep admission (at focused rank), and routed focused UI assets still prepare inline. Remote Server source tests build the public profile and share renderers under the existing package build admission. Native routed Server source-test preparation verifies the target checkout’s Protocol exports before either renderer under that same grant. Ordinary remote preparation acquires the grant and its dependency reader together, after dependency bootstrap or mounting the borrowed dependency view. An exact phase reuses its own slot for renderer preparation. Prepared UI source assets (`apps/ui/scripts/prepareSourceUiAssets.mjs`) are keyed by their own compiler's input list (the bundler metafile or generator inputs, the compiler module, and each owning package's `package.json` and `tsconfig.json`), so edits outside an asset's import closure reuse it; a dependency refresh still rebuilds every asset. Invalid Vitest options also retain the broader class; the payload reports their parsing error. Loaded Linux UI/CLI/server/package samples peaked below 1 GiB; repeated entry-loads exceeded 2 GiB and now use their own `entry-loads` class at 3 GiB. Ordinary `validation` remains 2 GiB (the measured deployment-protocol suite fits that envelope). The retained evidence is `.project/tmp/validation-floor-sizing-1104/measurements.json`. `dependency-install` uses 3 GiB (larger of two fresh canonical installs: 2,374,684 KiB); `native-source-test` uses 1 GiB (103,824 KiB); and `native-custody` uses 1 GiB (366,000 KiB, including the cold Go build). These sampled Linux peaks are not certified maxima or cross-platform calibration. Existing larger compilation envelopes remain unchanged.

In 0.3 development, direct UI Node tests and Vitest runs using the default UI
unit configuration prepare the generated source imports those tests load.
Browser validation also prepares public worker files. A UI package script that
runs the browser bundle producer supplies that step itself.

Admission resource metadata is defined once in `apps/stack/scripts/utils/dev_targets/command_resources.mjs` and re-exported by the command-policy owner, `remote_commands.mjs`. Both its generated native memory policy and the disk owner consume this catalog; every resource class declares its disk shape. The lightweight catalog keeps placement disk checks independent of dependency bootstrap. Controller and worker admission use the same class floor, with no additional controller minimum. Existing queued requests keep the floor supplied when they were created; policy changes do not bypass queue fairness or resize admitted work.

The broker reserves a recorded job identity at the nearest-rank p95 of its last
20 completed working-set samples, rounded up to 0.5 GiB. The resource class,
repository-relative component, command entry, and sorted project set identify a
job independently of its argument list. On Linux, the broker samples a dedicated
`happier-jobs-*.scope` during existing resource observations, and the outermost
admission client sends a final sample on the slot socket. The largest observed
sum of cgroup `memory.stat` anon, shmem and kernel charges describes that run.
Reclaimable file cache is excluded. Samples can miss spikes between observations.
A shared scope does not provide an attributable measurement. Sampled tree RSS
remains diagnostic.

The broker sample lists `stalledJobs` with PID, resource class, admitted age and
requester command identity. On its one-minute observation, it uses the last
30 minutes of attributable Linux job-scope CPU. Below 1% of one core is idle.
When duration history is available, the job must also be older than twice the
greatest retained duration for its identity. Jobs without identity history use
the class maximum. A job with missing CPU data needs a fresh full
window of attributable observations. Every transition into the stalled list
appends to the private broker root's `stalled-slot-cpu.jsonl`, even with no
snapshot consumer.

A noninteractive focused-test launcher or an ordinary validation launcher for a
direct finite Vitest run receives a terminal stall signal on its existing admission socket. Settlement requires a learned class maximum and
no test output or active CPU samples for longer than twice that maximum, with
at least the full 30-minute attributable idle window. Each one-minute CPU
sample uses the same 1% progress rule. The launcher prints
`HSTACK_ADMISSION_STALLED` on stderr, terminates its owned process tree and
returns exit 124. Admission releases the reservation when the launcher closes
its slot after payload completion. Missing history, missing scope measurements
and older launchers leave only the diagnostic path.

An exact run becomes eligible for terminal settlement after transfer delivers
its launch. When the launcher's stdout or stderr is blocked, draining the
output starts a fresh idle window. The broker still reports CPU idleness for
the admitted scope during these waits.

Until the class has scope peak history, a new identity uses a median
of related identities' typical working sets. Matching
command entries with a containing project set come first, followed by the command
family, the same project set, and the resource class. Each identity contributes
one median regardless of how often it ran. The caller's requested floor or
dynamic export options apply when the class has no history. A queued request
is resized when a completed sample updates history for its resource class.

A routed dispatch admits its `bash -c` wrapper on the worker, so the
dispatcher forwards the command's own argv and cwd (`--identity-arg=`/`--identity-cwd=`)
and the identity is the command's, not the wrapper text, which embedded the file list
and never repeated (2026-11-17: routed validation reserved 3.5-6.5 GiB p50 against
recorded peaks of 1.1-1.7 GiB). The identity names the program that runs: `env
NAME=value …` and `pnpm|npm|yarn exec`/`npx` launchers are peeled; a package manager
keeps its script (`pnpm run test`), a script runner (`node`, `tsx`, `bash`) its file,
and any other program is identified by its name alone, so `pnpm exec vitest run
<files>` is `apps/ui` + `vitest` whatever the file list.

The broker keeps up to 20 measured job-scope peak readings (exit below 128) per resource
class in `identity-kernel-peaks.json`, alongside its working-set and CPU
history. A reading is the scope's peak working set when no gap between samples
exceeded twice the catch-up interval, and the cgroup `memory.peak` otherwise.
Rows written under the earlier `memory.peak` key held page cache (nl3
2026-12-23: compilation 15.4 GiB against an 8.6 GiB working set) and are dropped
when the history loads. The broker reserves the largest retained class peak,
rounded up to KiB, with no headroom or class minimum (owner 2026-12-21, r277).
Generic, CLI and UI focused validation use the largest successful scope peak for the
same component and command identity once available. Until then they keep the
class estimate. This separates package checks from multi-process end-to-end
tests without lowering the estimate for an unmeasured command.
When a completion changes the estimate, the broker updates both queued jobs
and parked offers before deciding which callers to wake.
Full commit type comparisons reuse scope peaks only for the same project set,
regardless of order. A smaller comparison cannot size a larger one.
Until a matching reading exists, the comparison books its own identity's p95
working set, and without one its class catalog value.
Explicit compiler measurement runs still request their full measurement
budget. An offered job keeps its reservation through launcher setup.
The client reports payload start on its existing slot connection. For older
clients, the existing stall observer can also establish CPU progress between
scope readings. A successor measures running scopes when it adopts them.
Starting a payload does not release its memory commitment. Until it exits, a
running slot owes the larger of its booking and its observed peak, minus what
it uses now, so a dip after the peak does not free room for another job. Missing
measurements retain the full grant. The broker records peaks for future grants.
A run the kernel kills for memory sends no exit status, so it is not an ordinary
measurement, but its scope peak still enters the class's recorded peaks as a
lower bound and ages out with them.
Before each subsequent fitting offer, the
broker samples memory again. Waiters that cannot fit still
share the same observation.

Load policy and broker catalog changes together when adding a class: an already-running broker caches its disk owner and can refuse an unfamiliar class before payload start. Use the identity-checked broker reload owner, which preserves active slots. Changing only a numeric memory floor does not need that reload because each admission request supplies its floor.

The `source-web-export` model also rounds its recorded peaks without a blanket margin: 8 GiB at one worker, 13 GiB at eight workers and 32 GiB at 47 workers. An unspecified worker count retains the 32 GiB envelope, derived from the same recorded parallel peak. A complete finite export on Linux x64 on 2026-10-30 peaked at 11,316,692 KiB tree RSS and 11,723,928 KiB live-tree VmHWM across 105,073 samples with no unreadable processes; the larger recorded worker-count peaks remain in the model. The existing interpolation and inverse worker selection use those peaks directly through [the command policy owner](../apps/stack/scripts/utils/dev_targets/remote_commands.mjs). These estimates are not certified maxima. Source/runtime/compilation classes and `package-dist` retain their historical envelopes and unmeasured margin pending successful class calibration.

In current 0.3 development, the evidenced compiler-invoking test suites are the
exception to the focused-validation envelope. Their parent payload reserves the
existing `compilation` class when running the whole suite, when a focused
selection includes a compiler-invoking file, or when global setup compiles.
Other focused selections retain `validation`. Canonical compiler leaves reuse
the parent reservation. The suite configs and compiler-file inventory live in
[compiler_test_suites.mjs](../apps/stack/scripts/utils/dev_targets/compiler_test_suites.mjs);
plain validation suites retain `validation`, and explicit admission wrappers
retain their declared class. Package-script and declaration-wrapper expansion preserve the
prepared test target's demand, including SDK `test:source:prepared`.

Successful public typecheck measurements on Linux x64 on 2026-10-09 peaked at
10,420,624 KiB of aggregate live-tree VmHWM for Protocol and 2,777,992 KiB for
cli-common. Adding the same 1,608,848 KiB headroom gives minimum rounded
envelopes of 12 and 5 GiB. Their public scripts and compiler invocations reuse
the existing fitting classes: `runtime-build` (18 GiB) for Protocol and
`package-dist` (6 GiB) for cli-common. Plugin SDK also uses `package-dist`:
both public compiler programs ran, peaking at 4,428,896 KiB, and reported
eight TS2322 diagnostics rather than missing dependencies. Docs `types:check`
and its compiler also use `package-dist`; two runs with fresh incremental-state
files peaked at 439,544 KiB. Mixed-package and unknown checks retain
`compilation`. Dependency preparation still admits its own compiler workloads.
Canonical per-package `buildTypeScriptPackageDist.mjs -p tsconfig.json` strict
builds reuse `package-dist`, including Protocol and SDK. Successful isolated
Linux x64 strict builds on 2026-11-08 peaked at 4,732,356 and 4,358,944 KiB of
sampled tree RSS respectively, within the existing 6 GiB envelope. Their public
typechecks keep their independent classifications. Emit-only builds retain
`package-dist`. Root and cross-package project builds retain `compilation`.
Successful default-project checks for Agents, Brand, Connection Supervisor,
Peer Mediation, Peer Transport and Support also reuse `package-dist`: the
largest isolated sampled tree RSS was 4,877,652 KiB (Agents). This assignment
requires exactly one `tsconfig.json` project; alternative or combined projects
keep their existing class. Nine other package checks stopped at source
diagnostics and do not establish successful calibration peaks.
The `source-bundle` envelope is 12 GiB after a successful isolated server source
bundle on 2026-11-08 sampled 11,856,864 KiB of tree RSS, rounded up without
margin. The isolated daemon bundle also succeeded, peaking at 8,412,264 KiB.
These measurements do not recalibrate the distinct full-runtime worker.
Privacy-kit's canonical pkgroll entry, `packages/privacy-kit/scripts/build.mjs`,
also uses `package-dist`: its successful 2026-11-08 sampled tree RSS was
496,368 KiB. The same measurement sweep completed 23 package dist builds;
the largest successful peak was 3,808,016 KiB (Plugin SDK), within the existing
6 GiB envelope. Cli-common's strict run stopped at source TypeScript diagnostics
and is not a successful full-build calibration. Raw measurements are retained
under `.project/tmp/admission-floor-classes-1108/`. Unknown build entries retain
their existing class. Commit coherence uses the calibrated general compilation floor until the host has working-set history.

Development synchronization uses the OpenSSH control socket selected by the synchronization owner’s generated configuration (`sync_project.mjs#prepareDevTargetOpenSsh`). Generated defaults use `ControlMaster auto` and ten idle minutes of persistence; explicit guest socket paths remain in place. In current 0.3 development, native payload execution and `buildSshWorkerArgs` use dedicated connections (`ControlMaster=no`, `ControlPath=none`), so a shared master’s keepalive expiry cannot terminate unrelated admitted payloads. Admitted payloads and `buildSshWorkerArgs` sessions use the canonical long-lived keepalive (`ssh_liveness.mjs#LONG_LIVED_SSH_SERVER_ALIVE`, 30 s × 6, shared with managed guest configs) through the generated command policy. OpenSSH probes only after inbound silence, so a quiet payload on a live worker never expires, and stalls shorter than the budget survive (the earlier 15 s × 3 budget expired 57 payloads in one controller-wide stall on 2026-11-04). A dead or rebooted worker ends the payload with exit 255; `hstack-exec` names it `target unreachable (keepalive)` and records the worker unavailable for AUTO placement, and the started command is never replayed. With keepalive off, payloads to a rebooted worker stayed established for hours (2026-11-17). Connection setup policy stays configured; real transport loss still closes the custody lifeline, cancels the owned process tree and fails reload before readiness. Native dispatch creates no master, control directory or creation lock. Stack and browser forwards also remain dedicated because their owner must remove its listeners on stop without killing another session’s master. Their canonical forward builders (`buildSshForwardArgs`, `buildSshTunnelArgs`) use the same `LONG_LIVED_SSH_SERVER_ALIVE` budget, so a forward to a dead or rebooted host exits instead of holding dead listeners forever; actual transport loss and explicit owner stop retain cancellation. Synchronization and short probes keep their separate policies. Enrollment and controller-key verification use independent handshakes rather than treating an already-authenticated master as proof of the configured key. The opt-in Linux host policies and their removal are documented in `apps/docs/content/docs/hstack/dev-targets.mdx`; neither enrollment nor ordinary dispatch applies them.

In current 0.3 development, supervisor bootstrap, readiness and worker channels use the dedicated transport from `buildSshWorkerArgs`. Stack service retirement keeps independent control transport so saturated session channels cannot block cleanup. The browser owner restores a disconnected SSH forward while its worker is alive, preserving its CDP port and reverse SOCKS binding. Failed replacements use the supervisor's existing growing retry delay and report their canonical SSH unavailability reason; authentication refusals settle without retry. Cancellation interrupts the wait and closes the owned worker and listeners. It does not restart a Stack. If an admitted worker exits cleanly without controller cancellation, the session fails with `qa-browser-worker-exited`; acquire a new browser because listener recovery cannot preserve an exited worker. `dev-targets host prepare NAME --inspect-ssh [--ssh-log-since=TIME]` is a read-only inspection mode at the same privileged host-preparation owner: it prints effective sshd limits and aggregate journal counts, without printing authentication identities or keys. Run it separately from host-setting changes; it requires existing noninteractive root/sudo access.

In current 0.3 development, a selected-target synchronization failure or an SSH-owned refusal before remote session acceptance marks that target unavailable for the configured unavailable-probe TTL. AUTO excludes it from the current command and uses the existing placement path to try another eligible target. Explicit pins stay on their requested target. Exhausted placement with `fallback=error`, and synchronization failures, return `HSTACK_EXEC_DISPATCH_REFUSED` with each attempted target and its refusal reason. Configured unreachable-only local fallback retains its existing policy. A disconnect that may follow payload execution is authoritative and is never replayed; an absent custody PID file cannot prove that work never started.

Source-replica readiness shares one known-transition-race policy between JSON consumers and native placement. A staged-file relocation collision requests the existing causal flush. The native barrier can admit a cycle with only visible beta staging ENOENTs when each missing stage key carries a scanned digest that differs from the current regular file under the local alpha endpoint. Those files may be one cycle behind and the barrier names them on stderr. Permission failures, missing or unchanged alpha files, unknown errors and excluded evidence still block admission. The flush acknowledges one cycle triggered after the request; later source edits do not require a quiet period. An unresolved scan or transition problem settles as `HSTACK_SYNC_PROBLEM` with its path instead of restarting that barrier indefinitely. A subsequent command requests a new cycle. Placement surfaces the recovery diagnostics, while flush progress stays on stderr rather than contaminating its health record. Translation declaration tests keep their fixture and declaration output in private OS temporary storage, outside the synchronized source tree.

In 0.3 development, `provision.mjs` owns first-contact enrollment and explicit Linux host
preparation. Enrollment accepts missing Node/npm and prints the exact
`host prepare NAME --toolchain` next step; commands still need that toolchain. Explicit
`--toolchain` consumes the Ubuntu worker provision profile's NodeSource Node 24, npm,
Go and ripgrep setup. It verifies these tools and skips installation when they
are already usable. `--create-user=NAME [--home=/absolute/path]` installs the dedicated public key, enables
general passwordless sudo for the account, and switches the existing target's SSH user. The
default home is `/home/NAME`; `--create-user=leeroy.guest --home=/home/leeroy.guest` provides path
parity. This account policy is distinct from the existing narrow power/browser sudo grants.
Its sudoers filename uses the hex-encoded account name without dots, and the candidate connection
must pass both master-free key login and `sudo -n true` before the target changes. Existing accounts
with another home are refused, as are existing UID-zero aliases and requested homes used by another
account (including canonical path aliases), before SSH keys change. Default mirror/CLI-home paths
follow the new home, explicit paths remain.
After source synchronization, dependency bootstrap installs the root `packageManager`'s
exact, integrity-checked pnpm pin through `scripts/ci/setup-pnpm.mjs`.
CLI Vitest commands declare Go in the shared command policy, and executable preflight checks
that declaration before dependency bootstrap or payload dispatch. Repair a missing Go executable
with the same `host prepare NAME --toolchain` command; no pool-entry removal is needed.
`--tailscale [--tailscale-authkey-stdin]` installs from the official package repository, joins
when needed, and changes the existing target's endpoint to its tailnet address; the auth key
travels only through stdin. `--auto-updates` enables unattended security upgrades without
automatic reboot on Ubuntu. The [worker guide's fresh-host recipe](../apps/docs/content/docs/hstack/dev-targets.mdx#bring-up-a-fresh-linux-server)
then invokes the existing QA tooling owner and exact-target executor before selecting placement.

For existing workers with only the older narrow sudo grant, explicitly refresh it with
`hstack dev-targets host prepare NAME --passwordless-sudo --passwordless-provisioning`
before `hstack dev-targets qa setup NAME`. The browser installer uses
the discovered absolute Node executable and npm CLI entry inside sudo for the constrained
global agent-browser installation; arbitrary elevated environment variables are not granted.
QA setup does not broaden privileges automatically; full `--create-user` grants need no refresh.

`--lockdown[=tailscale-only|ssh-public]` owns UFW default-deny incoming policy and SSH password,
keyboard-interactive, and password-based root-login restrictions. Tailscale-only is the default
and ssh-public additionally permits public 22/tcp. Both require installed UFW, Tailscale up,
and an actual fresh tailnet-addressed key connection. The same SSH policy owner adopts the earlier
`40-happier-no-password.conf` beside its fleet SSH configuration. Before every SSH-server/firewall policy mutation,
preparation requires a dedicated-key probe with `ControlMaster=no` and `ControlPath=none`,
arms five-minute automatic rollback, validates SSH configuration, and cancels rollback only
after a fresh post-change key login. A password-authenticated master is not key evidence.
The observed empty `authorized_keys` was caused by the orchestrator's `SSH_ASKPASS` helper:
its inner SSH command consumed the outer command's stdin; adding `ssh -n` fixed that input loss.
The enrollment defect was separately allowing a password-authenticated master to satisfy its
dedicated-key probe. Recovery restores the key through password enrollment or an independent administrator
or provider console, then proves a master-free key login before applying restrictions.

Validate missing-toolchain enrollment, check-first repeated preparation, account/home
changes, secret transport, Tailscale-only refusal, independent key probes and rollback
arming/cancellation. Live proof uses the enrolled host: verify key-only tailnet login, public
22/tcp closure from a non-tailnet path when available (otherwise label UFW/listening-socket
evidence as the narrower observation), run QA setup and exact-target execution, then use existing
command and QA placement owners. Script generation and green unit tests alone do not establish
live host readiness. These host changes are opt-in, never ordinary dispatch side effects.
Ordinary unmanaged `add --host` does not apply power policy; explicit `--managed-lima` and
`--managed-wsl` enrollment still provisions the whole guest and its existing power policy.
`service_placement.mjs#DEFAULT_QA_TARGET_NAMES` owns the approved default browser and new QA daemon pool (nl3, nl1, and mac3-linux)
projected at creation consumed by `stack_commands.mjs`.
Explicit candidate pools stay exact;
creation defaults never retrofit existing Machine pins. Browser placement ranks the pool for its
own lifetime and does not move the daemon. Default pools use the candidates present in the applicable target registry, so
registries predating mac3-linux still work.
An empty implicit pool and an unknown explicitly named target fail without local browser fallback.

In current 0.3 development, an unplaced package-script command whose entire payload directly invokes `hstack-exec --script=...`, without local pre/post hooks, reaches that script before the outer launcher selects a host or reserves memory. The package manifest owns this delegation, including `--dir` and pnpm workspace filters; there is no separate list of routed script names. The script's dispatcher owns placement and admission on the executing host. Binary runners, implementation scripts, already-placed commands and genuine local payloads keep their existing admission envelopes.

On the Linux controller, explicit `--local` heavyweight compilation (including package-dist and runtime-build) refuses by default and points to AUTO. A caller can explicitly authorize `--local --allow-local-compilation`; this changes placement only and retains the same class admission used by workers, even under CI. Deferred finite producers and compiler leaves inherit that admission requirement rather than reserving their package-manager parent. Already-placed workers do not require the controller override. An explicit local run on a routed Linux controller also requires `--local-reason=<reason>`. The launcher prints this reason before running the payload. Ordinary automatic CI execution retains its existing exemption.

On the Linux controller (a host whose Stack execution projection routes commands: `command_mode` other than `local` and at least one target), test runs refuse explicit `--local` and configured local fallback (owner 2026-11-18): agents' suites run routed. The only escape hatch is `--local --allow-local-test=<reason>` for one or two named existing test files (no globs, directories or shell batches; `resolveLocalTestSelection` in `remote_commands.mjs`); it records the reason and files as `localTestOverride` on an admitted row of the execution-provenance log, and refuses the run if that record cannot be written. The command-policy owner (`remote_commands.mjs`) names a test-runner payload with one fact, `testRunner` (Vitest by any launcher spelling, Jest, `playwright test`, the heartbeat wrappers, `node --test`, test package scripts, and `sh`/`bash` batches whose static phases run one); the launcher refuses with `HSTACK_LOCAL_TEST_REFUSED`. A run that regenerates tracked files (`sourceUpdate`: Vitest `-u`/`--update`, or an `env UPDATE_<NAME>=1` prefix) stays local with a logged reason, because a replica's writes never return. Placed workers, nested payloads and CI keep their existing local execution. A sibling worktree can route tests while borrowing another checkout's `node_modules`. The worker uses compatible installed tools to verify that sibling's Protocol exports.

Linux AUTO keeps heavyweight commands, including compilation and validation, in the configured remote command pool even with `includeLocal: true`. The controller does not compete by load for these classes; lightweight commands still honor `includeLocal`. Busy workers retain the existing remote admission/reselection flow. Explicit local placement and configured local fallback when workers are unreachable retain their existing admission rules; this does not require a per-session execution config.

Heavyweight ranking adds normalized CPU load to the selected class envelope divided by observed unreserved memory (available memory on Darwin). This compares actual headroom for the command rather than each worker's percentage of free RAM, so larger workers are not penalized solely for having more total memory. Same-project typecheck affinity applies among eligible workers that are ready and have enough headroom for the command. Class-capacity checks, live admission and runtime platform preferences still apply.

In current 0.3 development, placement derives nested demand from the canonical package script and lifecycle graph, including supported shell command sequences with login flags. Runtime validation placement also reads the workspace preparation producer's component scope and build graph. Its placement envelope covers the strongest required phase; preparation and the payload retain their own admission classes and publication leases.

Selection excludes machines whose total RAM is below the selected class's requirement. For a routed command admitted under its placement class, that requirement is per worker: the probe names the command's admission identity (cwd, argv and project set, exactly as the remote admission receives them), and each worker's broker answers the floor it would reserve for it (`identityFloorKiB`: the class kernel peak when available, otherwise the existing identity estimate or class reservation), so placement and admission size the command by one rule. Linux remote placement, including explicit target pins, excludes a host when its broker reports that the requirement exceeds total physical memory. The jobs slice remains the kernel crash guard. Achievable memory below the requirement does not exclude: the broker keeps such a request queued, so AUTO orders that host after hosts whose achievable memory holds the floor. Workers that can start now rank by live pressure. Among otherwise equally eligible hosts that have to wait, AUTO compares the broker sample's `expectedStartMs` plus the worker's recorded run-time p99 for the dispatch class, when available. The broker simulates its queue in service order against achievable memory: admitted slots release at their remaining recorded p99, each waiter starts at the first release that frees its floor, and a new arrival starts once every waiter ahead has started and the memory left holds the smallest floor ahead (unrecorded run times take the mean of recorded ones). Floors that cannot run together therefore run one after another (windows2-linux 2026-11-17: 16 GiB waiters on a 21 GiB host had looked like the fleet's earliest start). When a projection is missing, or a zero projection conflicts with the command's sampled CPU or memory requirements, AUTO falls back to the larger of the queued-memory and queued-CPU ratios. When projected starts tie at zero, the same backlog ratios break the tie before host load. Ranking uses the same broker sample as the candidate's load score, even if another dispatch has refreshed the shared telemetry. A Darwin worker in the command pool runs no admission broker, so it never counts as "fits now": it takes runtime test overflow (`targeted-validation`/`full-validation`/`validation` dispatch classes, not typechecks) only while its load is below its core count and its available memory holds the emergency headroom and the class reservation for each active dispatch and the new job, ahead of every queued Linux worker and behind any Linux worker that can start now. A Darwin worker that cannot take the command as overflow is not an AUTO candidate for it (`HSTACK_PLACEMENT_EXCLUDED … reason=overflow-only`, as for light commands), so it never turns the projected ranking off for the Linux workers. Heavyweight explicit pins use the same memory headroom check and return 75 while headroom is insufficient. Linux admission keeps the smaller of 10 GB and 15% of host memory as emergency headroom. It charges the remaining growth toward each granted peak until the slot reaches it. The resident portion already counts through live `MemAvailable`. The broker also checks CPU availability. Reservations follow client-held socket witnesses. Nested commands reuse their containing job's fixed floor; a larger nested request refuses rather than enlarging that floor or taking a second slot. Explicit `--local` bypasses remote placement and uses this same admission against local memory. Light local commands remain immediate. `dev-targets status` consumes cached available, reserved and queued memory with active/waiting counts. The floors reserve admission headroom but do not cap a command's actual memory use. Runtime publication placement uses the retained-demand broker described below; busy admission keeps the build remote, and only unavailable capable workers permit configured local fallback. Darwin selection applies the total-capacity filter and load ranking; its existing execution path has no admission queue. Native Windows command routing remains local.

In current 0.3 development source, only a request exceeding total physical memory is permanently infeasible and emits `HSTACK_ADMISSION_CAPACITY:<executionId>` before payload execution. AUTO excludes that worker for this invocation and re-evaluates the pool; an explicit pin returns the refusal. A physically fitting request with insufficient current unreserved memory is busy or waits. Achievable memory determines the current reserving head and remote placement eligibility (AUTO and explicit pins), never permanent capacity. An explicit remote request above achievable memory but within the ceiling queues like any other waiter. A waiting request above achievable memory keeps waiting without reserving a head floor until memory recovers. The broker samples the first arrival without existing memory demand, slot releases, disk reclamation and shared recovery ticks; later queued arrivals and cached placement/status reads reuse that observation.

A native dispatch gives every worker preparation step and the final payload
one arrival time captured before routing. This keeps the run's age in each
queue, including when it joins a later queue during preparation.

For a run named by P03 on the board, pass `--queue-first` to
`scripts/testing/runExactTree.mjs`, `scripts/workspaces/checkCommitTypeCoherence.mjs`, a manual
`scripts/workspaces/commitPackageTypecheck.mjs` replay,
or to `hstack-exec` before the command delimiter (after `--target` when pinned).
For a long manual compiler run, pass the flag to the compiler command in the
[packet-check service](#run-long-packet-checks-in-a-user-service).
On a Linux worker, the run's separately admitted dependency installs, package
distributions, native custody and source assets inherit this priority. These
submissions take the next grant ahead of ordinary and overdue waiters. Multiple
queue-first submissions keep their arrival order. For targeted validation that
manages its own payload admissions, such as a routed Stack test suite,
`hstack-exec --queue-first` applies to the launcher's worker preparation.
The suite keeps its existing payload admission policy. The broker retains existing
grants and applies its workspace, memory, CPU and disk checks. Its head and
queue snapshot show
`queueFirst: true`. To prioritize an existing wait, its owner cancels it, confirms
it ended and resubmits with the flag.

For a `sh`/`bash` batch, placement also considers known producer commands in its
static prefix, including multiline inline bodies and repository script files.
Blank lines, comments and inert strict-mode options do not hide that demand.
Inspection stops at unsupported syntax or commands whose state or demand is
unknown; it does not infer later producers across `cd`, `export` or positional
argument changes. The known prefix's largest class filters workers before any
payload starts. This changes placement only: the shell text, each producer's
admission and a started payload's authoritative exit remain unchanged.

In current 0.3 development source, the canonical Linux observer uses `/proc/<pid>/smaps_rollup` PSS for admitted trees so shared pages contribute each process's share. Service/browser memory is diagnostic: its resident pages already reduce OS `MemAvailable`, and its census never supplies another capacity deduction. Service diagnostics can report a summed RSS upper bound or an explicit RSS fallback. Missing PSS does not change the live host memory reading. Process metadata is observed once for the executing account, without per-PID subprocesses. Historical RSS peak measurements above remain measurements of the original runs.

In current 0.3 development source, the Linux worker fixes admission state at `/tmp/happier-heavyweight-admission-v3-<uid>` and derives machine identity from the OS. The root's protocol revision must change when waiter/owner semantics change, keeping incompatible launchers in separate queues. Revision 3 adds lease availability to queued publishers so a lease-blocked head yields priority. Caller roots, homes, temporary mirrors and target aliases share the queue for their revision. The configured worker execution account owns that directory; unavailable or foreign-account state fails closed rather than falling back to a private root. Authenticated live owners in other roots retain their unused memory reservations through process-tree observation, and authenticated ancestors reuse their existing envelope on reentry. Queue heads identify themselves by pid and kernel start token rather than waiter path. Already-loaded older launchers remain in their original queue and require owner-controlled reinvocation if stranded; atomic source replacement cannot update their parsed program.

If remote admission cannot register its state before payload execution, the admission owner emits an execution-qualified failure. Automatic placement excludes that worker for the existing unavailable-probe TTL and tries another configured target; an explicitly pinned invocation reports the failure without changing hosts. Preparation failures and a started payload's exit status, including 75, are authoritative and never request replay.

In current 0.3 development, AUTO checks dispatcher-owned payload admission without waiting after preparation and before payload execution. An execution-qualified busy result releases that dispatch reservation and re-evaluates the remaining pool without an unavailable-host TTL. After the eligible-pool sweep, an entirely busy pool retains one broker request, its queue order and cancellation; it does not fall back locally merely because workers are busy. Heavy Linux candidates rank using the broker's fit verdict and projected start. A named worker uses the same broker admission and keeps its placement as headroom changes. The broker reports physical capacity refusals. Existing already-loaded launchers are not restarted or moved by this source change.

POSIX compilation-class dispatch in 0.3 development uses current resource ranking,
not the most recently completed worker. An in-flight same-project typecheck
follower may join its admissible leader's worker; a completed check publishes no
placement affinity. Dispatcher-certified busy admission falls back to ordinary
pool selection, including bare canonical TypeScript commands. Finite publishers and the compiler leaves of producer-containing
lifecycles instead wait through their own admission transaction on the selected
host, without an outer reservation across prerequisite production. Each invocation completes its own causal synchronization
barrier and runs through the existing heavyweight admission. The native compiler
remains authoritative for incremental currentness. There is no input-equality
scan, shared in-flight result or completed-check cache.

If a worker broker disconnects an already queued client, the client retains the original arrival. If a replacement startup fails, the queued client waits for the broker socket to change or the existing catch-up before retrying. An initial startup failure still returns an admission error.

Native dispatch can reap retired executions before launching a new payload. Its cleanup SSH uses no caller stdin, so `--control-stdin` input sent during placement remains available to the payload.

Only AUTO candidate placement uses the derived seven-second SSH connect allowance:
the canonical 15-second probe-sharing default divided across the existing two
read-only connection attempts, rounded down to OpenSSH's integral seconds.
Configured cache reuse does not enlarge this fast-skip allowance. Exact-target
observations, post-selection recovery, payload dispatch and cancellation inherit
the worker's configured SSH connect budget; cancellation also inherits its
keepalive, while payload dispatch uses the canonical payload keepalive.

The root `build:packages` coordinator follows this producer-owned admission path.
With configured dev targets, it dispatches the requested workspace graph to each
target through the existing executor before returning. Each target runs the same
host-local fingerprint and publication owner; ignored `dist` bytes are never copied
between hosts. Without configured targets, preparation remains host-local.
Its existing workspace graph prepares transitive producers through their joint
publication-lease and capacity owner. Dispatch retains the compilation placement
envelope without reserving capacity around the coordinator, so a foreign producer
lease can settle before admission. A stale workspace package batch prepares
Protocol exports before requesting compiler capacity, so a cold host-module
analysis can join the existing host-local analysis before capacity is charged.
The admitted worker still rechecks current inputs before it builds. Admitted
descendants retaining publication leases still cannot wait for foreign
publication leases.

Remote development service readiness and QA-browser forward readiness have no
automatic overall startup deadline. They follow their owning process/user
cancellation and exit lifecycle. Explicit server readiness uses the canonical
server timeout parser; Expo and daemon readiness have no separate timeout
environment setting. Mutagen project mutation still uses its canonical
exclusive lock, without a competing acquisition deadline. Remote cancellation
confirmation similarly has no separate ten-second command cutoff.

Fresh remote service ports use the target host's socket selector after native
retirement, rather than controller-generated port pools. Explicit and live
retained routes keep precedence; saved server ports are reused when free, and
an occupied saved port reports the replacement through the existing allocation
state. Expo selection excludes the target's server/reverse-forward port.
A cold server or Expo worker that exits before readiness releases its unverified
forward after native absence is confirmed, then asks the selector again.

Readiness failures and target lifecycle recovery share the existing growing
retry delay. A failed shared workspace preparation remains the current result
until the registered daemon reload watcher starts another build; target recovery
does not create a second build timer. The same producer serves remote-only and
local-and-remote daemon placement. Closing the target or losing its transport
can interrupt its preparation wait without cancelling another consumer's build.

Source daemon readiness consumes typed sign-in/running facts on the worker's
existing stdout channel, without repeated readiness SSH commands. Retained
attachment and transport reattachment keep one initial probe, then consume the
same facts. The worker projection and attach probe share the native auth/PID
reader. Startup and attachment use the same scoped runtime environment prelude;
attachment does not require inherited controller environment variables. Server
HTTP and Expo Metro polling remain with their existing owners.

Pending sign-in observes the canonical authentication paths. A controller login
wakes its pending transfer, and native login wakes the worker readiness fact even
when an already-running daemon has no new runtime-state publication. These
subscriptions end when readiness settles or its owning target is cancelled.

In current 0.3 development source, browser workers retain their signal handlers until their detached agent-browser session and temporary profile are closed. Controller loss follows the existing stdin lifeline; browser custody sends `close` through the existing control channel and awaits that cleanup rather than applying the generic two-second group cancellation. Stack stop retires exact Stack-name/env-file/browser-kind bindings locally and on configured POSIX targets, even without runtime state. It closes workers before sweeping remaining orphaned browser processes. The remote retirement entry loads only dependency-free process leaves, using Node’s built-in type stripping; it does not synchronize the mirror or enter dependency publication. An unavailable target leaves browser retirement unconfirmed, reports the non-blocking warning `browser_cleanup_unreachable:<target>`, and allows stop to proceed. A later ordinary sweep reaps its marked browsers once the target is reachable again. A contacted target reporting browser cleanup failure or invalid cleanup confirmation still prevents finalization. This does not authorize another Stack's processes or a controller-local fallback.

An agent-browser CLI session attached to the returned CDP endpoint runs a separate daemon on the controller. Its caller must run `agent-browser --session <lane-session> close` in its cleanup path before ending the browser owner handle, including when QA fails. Worker or Stack retirement does not own that unmarked controller daemon. Agent-browser 0.34.0 exempts attached browsers from its default idle shutdown, and a disconnected browser can leave cached page counts in `session info`; neither a stopped worker nor that page count proves the controller daemon has exited. Close only the caller's named session and confirm its recorded PID exits; never use `close --all` in the shared checkout.

Remote Stack retirement in current 0.3 development uses the canonical trusted-process lifecycle owner when a runtime record survives a reboot; a retained file does not prove its recorded processes are alive. The existing legacy Expo-state probe still blocks retirement while a recorded Expo process survives. After a failed or interrupted stop, including one with no exit status, a fresh absence probe can confirm retirement. Surviving processes or unreadable membership remain unconfirmed and block completion.

In current 0.3 development, runtime builds use native AUTO to select and synchronize an eligible worker from the command pool. Daemon builds prefer eligible native OS/architecture workers over supported cross builders; server/web placement keeps load-based ranking. A capacity wait retains the selected worker's native queue position without spawning alternative launchers. The launcher forwards `--control-stdin` directly: the admitted worker emits READY before the controller sends its build request, and a started worker's result never triggers payload replay. Explicit local placement and unavailable-target local fallback use the same native admission owner.

In current 0.3 development, `admission_broker.mjs` is the Linux queue owner.
Queue-first waiters lead, followed by waiters past the 22m24s bound. Each tier
uses arrival order. Within the ordinary tier, source reloads precede class
rank. Learned runtimes inform placement and backfill estimates. Preparation
priority and head eligibility can change while a request waits. An eligible
head receives the first grant it can use. A projected release cannot free
protected memory. A waiter regains its turn when it fits. If a fresh request and a
reconnecting waiter carry the same arrival millisecond across a broker restart,
the fresh request can run first. Both requests retain their queue entries.
When resubmitting a native-routed Linux command, carry its original
`HAPPIER_COMMIT_GATE_ARRIVED_AT` in the launcher's environment, or supply it
with the existing explicit-target `--env` option. The worker applies it to
the heavyweight broker request before the payload starts.
The broker's published `unreservedMemoryKiB` deducts the pledge, so AUTO and
read-only checks see capacity available without a duration-qualified backfill.
Full commit-coherence comparisons rank their existing worker pool by the
coherence compiler's admission class. As with other jobs, the broker charges
the peak less current resident use until the slot ends.
Retained clients may still send host reserves.
The broker ignores them.
The wait bound activates on existing release/recovery events, without a new
timer or cumulative backfill allowance. Workspace-busy
requests release their offered capacity and partial leases, then wait for their
own resource changes. A head blocked by an active publication also waits without
reserving its floor before its first offer. A physically fitting request can wait without an admission
deadline; `--no-wait` instead returns a typed busy result.
Publication rendering and rolling entry-load workers request host capacity and
one exact worktree lease together. The broker observes the worktree pool as a
single required resource with interchangeable slots. A cold worktree uses a
separate dependency-install turn and releases that turn before joining the
entry-load queue.
For CPU, the worker grant includes headroom above the exact identity's
successful-run history. Once the payload starts, a readable dedicated scope
charges its measured busy cores rounded up over the last complete window.
An idle scope can release its entire CPU charge. Pending launches and
unmeasurable scopes keep their grants. The existing capacity catch-up revisits
blocked CPU requests.
Source-workspace plugin packs, author checks and interactive daemon
registration wait for compiler capacity when declared bundled author
dependencies need rebuilding. The same package batch owns the reservation,
and cancellation removes the pending request. Daemon startup and automatic
source observations keep their nonblocking policy.

The host observation publishes resident shared memory (`shmemKiB`) and swap
usage. These are diagnostic values. Queued clients' resident pages stay
charged in `MemAvailable`. The broker reserves outstanding growth and checks
physical headroom again at READY. Memory pressure (PSI) does not gate
admission (owner 2026-12-21, r277): on nl3 on 2026-12-23 the jobs slice sat
near 9.5% full PSI with 84 GiB available. The jobs slice's `memory.high` and
`memory.max` remain the crash guard. Running work retains its grants. A package distribution build without exact identity history uses
the measured cold envelope because smaller related builds can be warm.
Retained brokers adopt these changes when they next start with current source.

On Linux, broker status also reports the capacity and used blocks of the
`/dev/shm` tmpfs mount. The broker marks usage above 60% as advisory and clears
it at or below 60%. This state leaves job admission capacity unchanged. The load
sentinel watches the local broker and configured Linux workers and posts once
when the advisory rises and once when it clears. Its existing admission
status file preserves raised advisories across sentinel restarts. On idle
hosts with a watcher, the broker's existing catch-up samples the mount without
a process or memory walk.

The queued command's wait line reports its one-based position and the count ahead
among pending requests without an offered reservation, including workspace-blocked
requests. The broker publishes changes during its existing serialized passes;
unchanged positions stay quiet. Memory and workspace availability still decide
which request can proceed. An updated client connected to an older broker shows
only the total waiting count until that broker next starts with current source.

Executor signal diagnostics identify both the victim
execution and the initiating execution, with a distinct cleanup/cancellation
reason. Current callers distinguish `controller_orphan_cleanup`, `reaper_orphan`
and `custody_cancel`; `initiating_execution_id` names the initiator while
`execution_id` continues to name the victim. Standalone native execution without
an issued execution id says unknown. The shared signal emitter is sourced at
startup, so teardown can still run after source or fixture files disappear.

The broker's private pathname socket and client-owned slot witnesses carry
admission and payload lifetime. Broker restart reconnects surviving witnesses
and recovers their floors; queued clients carry their original arrival timestamp
in the existing request, preserving queue age and head-reservation ordering without
a persisted queue. Clients without a timestamp retain connection order. Reconnect
alone stays on the same host; terminal refusal can return control to placement.
The separate kernel startup mutex protects listener replacement and initial
recovery only. During the old-launcher transition, the broker also retains the
existing old scheduler flock for its entire runtime. The one-time cutover passes
already-held lock descriptions without an unlock gap, so late parsed old
launchers cannot admit alongside the broker. Already-admitted old work finishes;
its finite exit-event bridge wakes the broker without a periodic reaper.

Linux worker disk admission uses `worker_disk_budget.mjs` to observe free bytes on
the command's known write filesystems. It refuses an already exhausted filesystem.
Recognized source tests on the shared mirror reserve 768 MiB of additional
scratch. The nl3 shared-tree account recovery E2E used 468,044 KiB on 2026-12-14.
Other validation reserves 2,352,234,496 bytes for additional writes, the largest
of five live exact validation phases measured on nl3 on 2026-12-19. Placement
and host admission use the same scratch policy,
and larger explicitly measured writes still govern.
Resident dependencies, caches and retained outputs do not establish additional writes.
Insufficient measured headroom triggers
ordered custody reclamation of retired runtime-build staging and stale lane scratch.
Explicit maintenance can run that retention policy independently.
For the development fleet, `run_worker_maintenance.mjs` runs disk maintenance even
above the floor, then runs the host tool-cache reclaimer. The host's systemd user
timer runs the entry from its checkout or Mutagen mirror with its own worker cache
path. On Linux the same run trims the executing user's tsx cache under the system
temporary directory, keeping transforms read or written in the last two hours.
It records the owners' results and writes one summary
to `~/.happier-stack/state/worker-maintenance.json`. The summary holds the
bytes each owner reclaimed, the free space the disk owner measured, and every
reason a sweep could not decide. Any such reason fails the unit. It adds no
walk of its own: a whole-home `du` on nl1 ran over 37 minutes under IO pressure.
`dev-targets status` shows the summary beside disk health as `maintenance`
`ok`, `failed` (with its reasons), `stale` (no run for two days, shown even
when the last run failed) or `never`.
The user manager needs lingering enabled to run after logout.
On the Linux controller checkout, the same maintenance entry also retires
disposable lane evidence older than seven days under `.project/tmp`,
`.happier/design-lab`, and `.happier/qa`. A lane is active when it posted to the
board in the last 72 hours or has a current ledger row with a status other
than Done, Superseded, or Closed. Old evidence with no current owner is
eligible. Live trees, tracked files, reports, small summaries, patches,
P03 ledger references, databases, and agent session data and transcripts
are kept. These file and directory keeps allow neighboring captures in an
inactive tree to expire. A nested Git worktree is kept if it has changes
or its HEAD cannot be proven landed on `v0.3`. Use `--evidence-only` for
the controller inventory and add `--apply` to record which eligible paths
it removes.
In current 0.3 development, a cold or incomplete command replica also requires room
for its measured missing source bytes before creating its root or starting synchronization.
Before remote dependency bootstrap, a cold Yarn checkout uses a matching admitted
installation, with equal checkout-owned dependency inputs and runtime identity, to
measure missing package copies, including workspace-local dependencies. Existing
single-link file allocation can offset replacement growth; shared links cannot.
When no matching admitted copy exists, admission keeps its existing disk checks and
emits `HSTACK_DEPENDENCY_FOOTPRINT_UNMEASURED`, naming the dependency identity and
the missing reference. Once a matching copy exists, measured demand governs admission.
These measurements are additional-write minima, not installation or staging peaks.
Warm admitted installations and pnpm retain their existing admission. Worker disk
maintenance retains command replicas: a marker and age do not prove that a
controller-owned synchronization session is inactive. The controller synchronization
owner separately retires absent or idle sibling replicas under per-source admission
custody and worker process-reference observation, as described above.
In current 0.3 development, scratch retention scans both the command's temporary
directory and the configured worker CLI home's `tmp` parent. Custody gives each
default command a private `hstack-*` child there; scanning only the child would
miss completed commands' historical siblings. Both parents use the same 24-hour
newest-descendant retention and complete live-process custody checks.
In 0.3 development, maintenance nominates the former worker `runtime-build/<stack>`
platform directories, private `store`, and `.incoming-happier-runtime-build-*` roots
through the historical reaper. Current runtime builds use temporary roots and normal
controller/worker teardown; abandoned final staging uses the same historical retention.
Unknown children, symlinks, recent descendant writes and live references are retained.
The SDK's private `happier-<uid>` directory is a shared namespace, never a job
root. Its canonical ownership reader lives in `packages/cli-common/tempDirOwnership.mjs`
and is also used by the typed temp-directory API. Historical cleanup preserves live
or unknown SDK creators, including publication callbacks holding only a JavaScript
reference. Maintenance nominates marked `runtime-build-*` children only after their
creator generation is gone, then applies the same age and process-reference checks;
the SDK removes unchanged sidecars only after their directory is absent.
A worker below its class's measured headroom is excluded before bootstrap/payload; pins report the disk
diagnostic. The execution-qualified disk marker never authorizes replay of a started
command. `dev-targets status` exposes free bytes. Admission does not guarantee capacity
for future writes or filesystem quotas; real write failures remain authoritative.

In current 0.3 development, E2E captures expire after 48 hours without writes,
including descendant writes. The heartbeat allocates managed runtime tools through
the existing test temporary-root owner outside captures; explicit caller tool
roots retain their existing ownership. Direct run allocation consumes the same
retention policy instead of deleting older runs by label count.
`node scripts/testing/evidenceRetention.mjs --kind=e2e --dry-run` previews expired
captures; `--apply` removes them. Use `--kind=scratch` for generated media,
profiles and diagnostic logs under `.project/tmp`. Scratch maintenance preserves
Markdown, lane reports, boards, tracking files, parked evidence, worktree archives,
source trees, databases, session paths and unknown content. `--repo=<checkout>`
selects the host's actual checkout; no maintenance timer is installed.

In current 0.3 development, host tool-cache maintenance is explicit:

```bash
node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs scripts/workspaces/reclaimToolCaches.mjs
node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs scripts/workspaces/reclaimToolCaches.mjs --apply
```

The default is a dry run of `~/.happier-stack/cache`; `--cache-root=<path>` selects
the host's actual cache root. Typecheck maintenance expires reconstructible
worktrees, per-package declarations and per-tree results after 48 hours without
descendant writes, using the existing worktree lock. Git retires registered
worktrees; rolling verdicts, attribution records and repository objects remain.
Workspace package outputs use their existing 48-hour publisher retention and
per-entry lock; the same owner serves explicit maintenance. Cache reads continue
to renew the output entry's retention timestamp.

The same sweep reclaims stale identity `tools/`, `mutagen/versions/` and
`cache/pnpm/` payloads in `agent-qa-*` stacks under the stacks root.
`--qa-stack-dir=<stack-state-directory>` limits it to one stack. An optional
`KEEP_IDENTITIES` file (one identity per line, `#` comments) pins named
identities. Running daemon intent, a live identity daemon, active install or
lifecycle leases, and live process references protect payloads. A live
stack-level PID retains the inventory only when no default or named identity
daemon record accounts for it. Other identities qualify when their entire
directory tree is older than 72 hours. Identity records, credentials, sessions,
databases, logs and connected-service homes remain intact. Unreadable state or
process references prevent removal and are reported. Each identity home's
`cache/node-compile-cache` follows the 48-hour compile-cache retention. These
sweeps do not stop processes. They run in host maintenance and explicit
invocations, never in ordinary test preparation or worker admission.

Linux `dev-targets status NAME` consumes the broker's cached available, reserved and queued memory with active/waiting counts. CPU admission counts pending grants, measured busy cores in running dedicated scopes and busy cores outside those scopes. The payload keeps its original worker limit. A scope without a usable observation keeps its original charge. Queued commands block on sockets and can be observed through status. Status does not walk admission owner records or take a second process sample. Service-memory diagnostics remain separate and never decide capacity. The
focused-test launcher uses the CPU-idle and learned-duration stop conditions
described above.

Admission records belong to the worker account's host-local `/tmp/happier-heavyweight-admission-v3-<uid>` root. PID observations on another host cannot retire them. At each decision, definite absence or a different kernel birth token stops counting the recorded process; unreadable birth or signal observations retain its reservation. These native records carry boot-relative birth ticks rather than a wall-clock start or boot witness, so a reboot alone does not prove retirement when the recorded PID and ticks still match. A terminal wrapper retains an envelope only while the current observer authenticates its surviving payload tree. No stale RSS snapshot can resurrect an absent or reused PID.

An explicit routed `hstack-exec --heavyweight-admission --class=... -- ...` carries its class into this same placement policy before committing to a worker. For a finite launcher whose shell body is opaque, put the component, projects, and stable operation name in `--identity-cwd`, `--projects`, and `--identity-arg` before the payload delimiter. Placement probes and books that identity. The resource catalog supplies the cold class floor, and the broker applies the identity's learned working-set history when available. Payload flags after the delimiter do not change the envelope. Native memory observation uses the existing native process-identity owner without installed workspace dependencies, so fresh mirrors can enter admission before their first dependency bootstrap.

For broker-admitted AUTO work in 0.3 development, the Linux worker answers
whether the named command fits its observed resources and, when possible,
estimates the wait. The fit includes the compiler reservation and the host
emergency level. The launcher prefers a worker that reports an immediate fit and
compares broker estimates when workers report a wait. It refreshes the named
answer on the placement probe. The worker's grant authorizes the payload after
placement.

Default command scratch teardown runs on normal completion, failure and trappable
cancellation. After the command group is gone, it nominates only its own root to
the historical reaper without an age delay. The same tree identity and live
cwd/descriptor/mapping/binding checks apply, so a detached holder retains scratch
even after dropping `TMPDIR`; unavailable custody also retains it. Explicit
caller-provided `TMPDIR` remains caller-owned.

Stack unit roots, CLI default test homes/bins, external-hook configuration fixtures and docs-check fixtures use `scripts/testing/process/temporaryDirectories.mjs` for normal teardown. On Linux, custody's `reap-test-temp-roots` mode reclaims marked `happier-*`, `hstack-*` and `docs-check-*` roots after their creator, process group and explicitly bound descendants are gone, observing the process census once per pass, immediately before removal, including each process's cwd, descriptors and mappings as well as inherited bindings. A run's top-level producer (one that inherited no `HAPPIER_TEST_TEMP_ROOTS`) invokes it for its own temporary parents when it exits: pool workers end by signal (Tinypool sends SIGTERM), so their exit cleanup never runs, and a root retained for a live descendant (for example a worker's esbuild service) outlives that descendant. A run's own abandoned roots are reclaimed by the next run, because its process group is still alive at its exit. Detached children inherit `HAPPIER_TEST_TEMP_ROOTS`; inaccessible ownership observations retain the root. Ordinary command dispatch does not sweep shared scratch. In current 0.3 development, explicit `reap-temp-roots` maintenance checks historical `happier-*`, `hstack-*`, `docs-check-*` and Yarn v1 `yarn--*` directories beneath the selected temporary parent. It reclaims only account-owned, non-symlink roots whose newest descendant mtime is older than 24 hours and which no live same-UID process uses as cwd, open descriptor, mapped file, inherited temp/repository binding, or descriptor operand in a reload/producer worker request. For a known same-UID process denied by procfs dumpability, the historical reaper retries read-only observation through existing noninteractive `sudo` authorization. It never exempts a process by name, changes OS authorization, or elevates deletion. Unknown UID or still-unavailable same-UID visibility retains candidates; processes whose status identifies only foreign UIDs do not block this user's reclamation. Environment contents and privileged command output are never logged. The 24-hour margin does not limit admission waits. Reclamation logs paths and allocated bytes, counting hard-linked files once. Invoke historical maintenance through target-specific execution of `bash apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh reap-temp-roots - historical-sweep`, with an explicit `TMPDIR` for a shared parent; it never signals processes.

Linux workers use live available memory for job admission. The worker broker keeps the smaller of 10 GB and 15% of host memory as emergency headroom and sizes each job from its measured peak or its class reservation until a peak is available. The launcher ranks workers using the broker’s capacity verdict and projected start. Temporary pressure leaves the selected job in the worker’s existing queue. QA browser placement ranks candidates by the same broker’s unreserved memory, and browser startup uses the worker’s ordinary admission. A pinned source reload keeps its Machine placement and waits in that worker’s existing admission queue before finite preparation. Activation uses the prepared capture. Read-only host probes still reach a host under memory pressure.

A managed Chromium session has a 3 GiB browser-only admission minimum, based on the 2.084 GiB cgroup peak for one tab loading the live cut11 App on nl1. The broker still learns from completed browser scopes. Playwright suites that can start Expo or compile packages retain their own resource envelope.

Linux workers use compiler estimates for admission only. Ordinary jobs inherit
the fleet jobs slice backstop. Only explicit CLI and full-coherence measurement
runs set and verify a dedicated scope `MemoryMax`. A Node payload with a finite
scope ceiling gets an old-space limit that leaves room for other allocations.
Uncapped scopes keep Node's default heap. A scope OOM or Node heap abort
produces no typecheck verdict. Run the partitioned CLI script from `apps/cli`
through `hstack-exec` to avoid combining CLI source and tests in one process.

Set `hostDiskFloorBytes` on a worker's target descriptor in `dev-targets.json` to apply its operational disk floor to routed commands. Use `25000000000` for a 25 GB floor. Placement checks the command's write filesystems, including when AUTO reuses a cached load sample. If AUTO selects the configured local target for a lightweight command after excluding every worker, stderr reports `HSTACK_LOCAL_FALLBACK` with the exclusions. The Linux broker checks disk again before granting a turn. A waiting request keeps its original place while its write filesystems lack room for the floor plus its expected writes. An overdue disk waiter leaves unrelated write filesystems available. When even an idle device lacks space for the oldest request, the broker can start smaller jobs that fit. It retries the oldest request first as space returns. Active reservations and rotational writer limits still apply. Requests that exceed a known filesystem’s total capacity receive `HSTACK_DISK_UNAVAILABLE`. A no-wait request can also receive this refusal, and AUTO can consider another worker.

For a temporary Linux worker hold, atomically write the minimum free bytes as a decimal integer to `/tmp/happier-heavyweight-admission-v3-<uid>/host-disk-floor-bytes` on that worker. The broker uses the higher of this value and the submitted floor at each offer and READY, including for requests already queued. Set the hold to zero when the incident clears. This leaves each request's original floor intact.

AUTO excludes a Linux worker while its latest probe reports more runnable tasks than available cores. An explicit target keeps the broker's existing queue behavior. Unclassified placements record an allowlisted executable family in execution provenance to help improve command classification.

A target can constrain routed commands by listing `autoResourceClasses` in its existing `dev-targets.json` target descriptor, for example `["validation", "focused-validation"]`. Omit the field to allow all classes or use an empty array to disallow all classes. AUTO applies the list before probing a host. An explicit native target bypasses that list but still respects a focused primary reservation. Exact-tree worker discovery uses the same resource-class filter. Rolling workers request the `compilation` pool, then admit CLI comparisons as `compilation-cli`. Commit-gate package workers request `gate-package-typecheck`.

The classifier recognizes the private UI Vitest overlay launchers, the joint Postgres and Billing worker contract invocation, and the Analytics fixture's exact-container-ID retirement command. Each keeps its original shell argv and enters the corresponding existing worker resource class.

For worker-local logs, `cat /absolute/path.log` and `tail -c 4000 /absolute/path.log` use the `focused-validation` class without synchronizing or preparing the checkout. Use the existing explicit target option to reach the worker that owns the file.

Service placements do not exclude command hosts. OS available memory already accounts for current server, Expo, daemon and browser processes. Admission subtracts the emergency level and pending launches. A service RSS estimate with shared-page overcount cannot block otherwise fitting work. A class that cannot fit above the emergency level on an empty host fails immediately with a remote-routing instruction. A fitting class waits for available capacity.

FIFO admission covers the oldest achievable memory waiter's minimum supported floor before offering spare memory to younger work. An active publication lease prevents that virtual reservation even before the waiter's first resource offer; the canonical publication observation wakes it when the lease changes. The broker owns ordering and capacity; clients own nonblocking workspace acquisition and payload witnesses. Resource changes and closure of the broker's connection to the client listener wake admission through existing events, with no waiter poll or decision mutex per request. Admission cannot make unavailable physical capacity appear.

Capacity exclusions are invocation-specific: healthy raw samples remain usable by focused work on smaller workers and retain the default 15-second positive probe TTL. Dependency-refresh waiting belongs to the bootstrap's workspace lock before payload admission, within the same cancellable target execution. A selected sync-flush failure tries another target before any command starts. Prerequisite and sync failures remain excluded for that invocation even after shared probe observations expire; an exhausted preparation pool settles with `HSTACK_EXEC_DISPATCH_REFUSED`. Configured `fallback=local` applies only when no remote target is reachable, with an explicit log. Explicit `includeLocal` participation, local placement and machine-local invocations remain distinct from fallback. Exit 137 remains authoritative and reports possible OOM with the last target memory sample; it is never automatically replayed. Outbound routing requires a cwd inside the synchronized repository; explicitly local publishers and already-placed children may use temporary repositories.

Development fleet workers hosted on Windows use the managed WSL2 backend: `dev-targets add NAME --managed-wsl --outer-ssh=ALIAS --outer-ssh-config-file=PATH --dedicated-cpus=N --dedicated-memory-gib=N` provisions a named Ubuntu 24.04 guest through an authenticated Windows SSH host. The guest remains a POSIX execution target under the existing synchronization, placement and admission owners. Configure automatic placement with the guest name only; the Windows host stays a manual boundary. Capacity is explicit and `.wslconfig` applies to all WSL2 guests for that Windows user. Provisioning requires other WSL workloads stopped; forced capacity changes refuse to stop other running distributions. Guest SSH keys are pinned through the authenticated host, and a Windows startup task keeps the guest running. This backend is development-only. Verify enrollment with `doctor`, `sync`, and a command through `dev-targets exec NAME` before selecting the guest for automatic placement.

Managed guest SSH publication uses the guest alias as its multiplex identity and proxies to the outer host's loopback address. This prevents guests on different hosts with the same SSH port from sharing a connection. Foreground Stack launchers forward interruption and wait for cleanup; explicit `dev-vm exec` and ordinary delegated commands use the same guest scope owner so cancellation cleans up the guest job before closing its host transport.

In 0.3 development, `apps/stack/bin/hstack-dev-target-control` owns the native per-session synchronization barrier for automatic and exact-target commands. Queued requests may share a successful Mutagen flush only when it started after each request captured demand. A request arriving during a flush requires a later cycle, so a just-written source file cannot be admitted against an earlier scan. Each caller checks fresh exact-session health before dispatch; failed or canceled flushes cannot satisfy demand. Platforms without `flock` retain a separate flush and health check for every request.

The 0.3 routing producer owns one Mutagen daemon/data directory for development
mirrors, separate from product workspace synchronization. Each source checkout
has its own project and one session per used target in that daemon; sibling
command configurations do not own daemons. The primary checkout identified by
the routing repository keeps its existing session names and configured mirror
directories. Linked tooling checkouts use the same routing owner. Other source
roots use path-scoped session names and a sibling mirror directory. Stack and
QA supervisors only borrow existing producer mirrors and
cannot replace their membership or retire them on shutdown. Provisioning and
retirement belong to the routing sync service. Source replicas retain authored
`.project/plans`, `.project/tasks` and `.project/scripts` inputs, including compiler
baselines and validation ledgers. Plan `refs` trees (`/.project/plans/**/refs`) are
controller-only reference checkouts and are ignored before scanning; absolute or
out-of-tree links there cannot prevent worker synchronization. Other source links
retain Mutagen's portable symbolic-link behavior. Apply source-policy changes with
`hstack dev-targets sync-service start --detached` through the routing producer.
A target that consumes the primary mirror between routed commands, such as a
QA source bed, can set `"watchPrimarySource": true` in its producer target
entry in `dev-targets.json`. This enables continuous watching of the primary
checkout for that target. The worker endpoint stays unwatched. Sibling
replicas still derive watching from their own service placements, and
routed commands still flush the selected target before dispatch.
Before starting a named Stack from a private checkout on a dev target, use
`hstack dev-targets sync-service start --detached --stack=NAME --repo=ABSOLUTE_SOURCE --targets=TARGET`.
Use the checkout configured as the Stack's source and list each placed target.
The routing producer prepares that checkout's worker mirror. The Stack borrows
it on startup. To inspect the same mirror, use `sync-service status` with the
same `--stack`, `--repo`, and `--targets`.
Independent sync release, including
`dev-targets sync-service stop`, requires an explicit absolute
`HAPPIER_STACK_SYNC_SOURCE_DIR` for the checkout being retired, even for the primary
checkout. Missing or invalid scope fails before changing project ownership or
pausing sessions; it never defaults to the primary project. Native inspection of a
paused session reports `sync session paused (<project>)` with its Mutagen project
label (or session name if no label exists), without attempting a recovery flush.
A failed resume does not restart the shared daemon. Execution-host candidates are separate producers: each legacy
or named workspace uses its own project in that same repository scope, daemon,
OpenSSH configuration and lifecycle lock. Candidate refresh and activation pause
only that candidate project; ordinary routing mirrors keep running. Before project
retirement, a legacy candidate missing its state publication recovers source scopes
from its exact owned generated project files; malformed ownership or source evidence
blocks activation. The same pause and session readback then verify retirement.
Before project activation, the sync owner removes orphan writers from that project's existing
or desired session membership by exact session identifier, using Mutagen's project
label and current lock identity. It also removes a legacy name for the same
source and destination when that session belongs to a different project.
A failed project termination preserves the project
file; replacement flushes current old membership before termination.
The same session inventory rejects activating a replica destination already owned
by another source with `DEV_TARGET_REPLICA_COLLISION`, before any project or writer
mutation. Existing sessions retain that ownership while paused.
Bundled plugins' entire `.happier-plugin` directories are replica-local build
outputs, including `plugin.json`. Workers materialize them from the controller's
synchronized `apps/cli/assets/bundled-plugin-manifests` declarations; a newly
created worker output directory therefore cannot conflict with its absence on
the controller.

Sibling command settings live only under the producer's `commands-<checkout>/dev-targets.json`;
target definitions derive from the producer, and service hosts derive from
the sibling's Stack config, with destinations scoped to the sibling checkout name.
Mac mirrors require a current Mac-only flow, not withdrawn
exact-target typechecks alone.

Sibling synchronization dispatch starts the existing detached
`command_replica_retirement.mjs` owner. It discovers absent sources from command
state and generated repository projects, including nested scratch sources. An
all-extant pass does not contact Mutagen or workers. Retirement records its exact
session and destination manifest before stopping writers, and each stop carries
that source's synchronization environment. A failed stop preserves that source's
worker replicas and recovery state. Worker removal requires its existing replica
owner marker; unmarked or unreachable directories remain pending. A one-off
session-only selection stops the named writers while preserving directories and
project state, including destinations shared with a primary checkout.

`mutagen_runtime.mjs` owns first-cycle readiness, including its generated `native_sync_readiness.sh` projection. A clean connected idle session with both endpoints in `no-watch` and no completed cycle is `needs-flush`: eligible for selection, with the mandatory dispatch barrier establishing a completed clean cycle before any payload. An active initial scan remains `synchronizing`. Status and doctor read the same classification; startup seeding also consumes it rather than deciding independently from watch/cycle fields.

Known scan races (`hashed size mismatch: <bytes> != <size>` from Mutagen 0.18.1)
and transition races (file modification during validation, a disappearing leaf,
or a missing staged file during permission application) request a fresh flush
through the same barrier, including before the first completed cycle. Candidate
probes admit this recoverable preparation without flushing any mirror; only the
selected worker crosses the mandatory clean barrier. Startup uses that barrier
too. The POSIX barrier continues Mutagen cycles while the canonical observation
reports this known transient churn and remains cancellable.
Native Windows consumers retain their existing flush retry and timeout with
the same readiness classification. Recovery never admits a payload until an
inspection is clean; unknown, excluded or permission-denied scan and transition
problems remain unhealthy.

Managed worker enrollment and automatic command placement attempt to disable sleep through `dev-targets power no-sleep NAME|auto`. Ordinary unmanaged SSH enrollment requires explicit `host prepare --no-sleep` or `power no-sleep`. Managed workers apply the same policy to their outer host and Linux guest. Windows disables AC/battery idle and unattended sleep, idle hibernation and lid-triggered sleep; macOS disables idle system sleep; Linux masks systemd sleep targets. Manual targets are excluded from automatic placement setup. An existing Windows machine policy enforcing zero satisfies that setting; conflicting policy remains an error. Administrator privileges are required, and denied settings are reported without blocking worker enrollment or changing placement. The explicit power command returns failure for incomplete configuration. These defaults belong to worker setup, not ordinary Happier installation on a personal computer.

In 0.3 development, Windows worker setup also installs the machine-wide `Happier-Worker-Power` task under SYSTEM, with boot and logon triggers and no execution deadline. Its administrator-protected script reapplies and verifies the same settings at boot and holds a named system power request. The existing per-user WSL task owns guest startup separately: running WSL alone does not prevent Modern Standby. The request keeps an AC-powered worker active while allowing its display to turn off. Windows limits power requests on battery and honors explicit user sleep; keep an unattended Modern Standby worker on AC. See Microsoft's [Modern Standby software preparation](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/prepare-software-for-modern-standby) and [power-request limits](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest).

`dev-targets status NAME` reads power health for the host and guest alongside synchronization and runtime health, including effective Windows machine-policy overrides, the boot task and active power request. An unhealthy or unavailable power observation makes status fail without changing synchronization state. On macOS, incomplete idle-sleep policy reports the one-time host command `sudo pmset -a sleep 0`; Linux health requires all worker sleep targets to remain persistently masked. Power verification belongs to `worker_power.mjs`; status does not apply settings.



In 0.3 development, `apps/stack/scripts/utils/dev_targets/remote_commands.mjs` owns command classification; the native launcher consumes its generated `native_command_policy.sh` projection rather than maintaining another classifier. Native `node --test` commands receive installed-dependency readiness. Only source-proven test commands bypass workspace publication; unknown native commands retain component preparation. Stack dependency-closure publication is reserved for Stack validation, not every remote command. Default CLI/UI and cli-common Vitest configurations resolve workspace source; default UI tests use the typed empty bundled-app inventory fixture, while `vitest.artifact-cache.config.ts` retains generated inventory and artifact preparation. Workspace build currentness remains owned by the dependency-closure/fingerprint path; there is no separate `prepare:build-inputs` hook.

A native `*.test.mjs` suite whose dynamic tooling prevents automatic source-graph discovery can declare `// @happier-test-preparation source` on its first line after verifying that it consumes no workspace dist or publication outputs. The shared native input owner recognizes this declaration for any suite path; both AUTO and `--local` keep installed-dependency readiness and normal validation admission while skipping workspace publication. The declaration does not enumerate file inputs for source watchers. `// @happier-test-preparation source-condition` declares the same only when the run selects authored exports with `--conditions=happier-source`; without that condition the suite keeps its preparation. These in-file declarations replace the former hand-kept path lists in the classifier. Automatic discovery follows literal imports and `require()` calls through in-repository, non-`dist` `.mjs`, `.cjs`, `.js`, `.mts`, `.cts` and `.ts` sources. Undeclared suites and unknown loader overrides retain their existing preparation.

CLI Vitest classification reads the config's canonical workspace-source resolver and preserved config inheritance. Full integration setup retains compilation admission. For a source-only integration replay, `HAPPIER_CLI_TEST_SKIP_BUILD=1` skips both bundled-plugin publication and CLI dist compilation; admission consumes the same skip decision. Test bodies that invoke compilers retain compilation admission through the existing compiler-file inventory. Use the skip only when the selected tests do not require fresh packaged artifacts. Public native-custody preparation still runs before the source test payload. Unknown setup expressions and configs that replace the inherited resolver retain runtime preparation.

CLI tests that copy or natively import physical public SDK packages run in `vitest.integration.config.ts`, through the same canonical workspace preparation. This includes public-authoring activation, cross-copy `PluginError`, lone-file SDK resolution, scaffold compiler/UI journeys and prepublication author installs and packs. Current-source catalog and RPC compositions that activate workspace Agent modules use `apps/cli/vitest.source.integration.config.ts`. It reuses the integration lane's resolver, aliases, includes, pool and environment, with source-only setup: native process custody is prepared, while provider declarations come from the tracked manifest projection and activation loads the real development modules. CLI unit setup uses this same source role. Compiled CLI modules, including `dist` in a source checkout, still admit distribution publication failures; packaged and unknown roles retain fail-closed inventory checks. Source imports do not satisfy fixtures that consume copied package trees or prepared CLI subprocess outputs. Temporary filesystem/process fixtures that produce their own inputs remain source-owned.

Run a source integration slice through the canonical wrapper, for example:

```bash
./apps/stack/bin/hstack-exec -- pnpm --dir apps/cli run vitest:local run --config vitest.source.integration.config.ts src/api/apiMachine.preflightCatalogs.runtimeCatalog.integration.test.ts
```

The wrapper recognizes the preserved CLI workspace-source resolver and retains normal validation admission and installed-dependency readiness for this selection. Unproven custom configurations retain workspace preparation.

In current 0.3 development, routed test commands default their dependency preparation to the existing `qa-runtime` build mode. Source-only lanes still skip workspace publication; runtime consumers prepare their required outputs, with the workspace build owner reporting any last-green fallback. Explicit `HAPPIER_WORKSPACE_BUILD_MODE` preferences remain authoritative. Build, typecheck and unknown commands retain strict preparation, and publication lifecycle entry points always force strict compilation. Runtime preparation is not compiler proof; the owning typecheck/build lanes remain required.

Collect one complete reachable failure set, fix deterministic clusters locally, then rerun affected lanes. Use one final required hosted profile for the coherent source, not a full graph per test edit. Reuse successful evidence when source, dependencies, configuration, command, and environment remain applicable. New source or a previously unreachable candidate boundary can legitimately expose another failure.

Moving-source feature QA ends at source, integration, and the loaded development
runtime. A package tarball, candidate archive, or immutable release identity is
not an extra feature-completion gate. Exact-package consumer, integrity, and
publication checks run only inside an explicitly authorized release operation
against the bytes that operation may publish.

## Managed Lima networking (0.3 development)

`apps/stack/scripts/utils/managed_lima/profiles.mjs` owns network policy for
both controller and worker VZ guests. New instances include `vzNAT`; retained
instances change only through the explicit `network apply --force` command.
`lifecycle.mjs#applyManagedLimaNetworking` owns stop → network-only edit → start
and native configuration/power readback. The controller command wraps that
owner with its existing SSHFS and service-tunnel teardown/startup. Ordinary
start, recovery, doctor, and resource edits leave retained networks unchanged;
missing native NAT is not a new health failure that blocks existing commands.

The external basis is [Lima's VMNet contract](https://lima-vm.io/docs/config/network/vmnet/)
and the installed v2.0.3/v2.1.0/v2.2.0 source: added networks default to metric 100,
usernet uses 200, and VZ retains its usernet device beside native NAT. The
usernet subnet still carries host/DNS access. The forwarding configuration is
preserved, and Stack service/Mutagen SSH transport keeps its existing owners.
The installed versions pin gvisor-tap-vsock v0.8.7/v0.8.8/v0.8.9, whose TCP forwarder
admits 10 incomplete connection attempts; this is not an established-connection
limit. Incident counts alone do not prove its saturation.

CLI boundary fixtures cover network generation, explicit authorization,
idempotence, route-priority correction, retained configuration, and edit failure.
Live proof requires an owner-scheduled VM restart: record the Lima version and
instance/store, apply once, check the native default route plus usernet's
connected route, resolve DNS/`host.lima.internal`, probe SSH and actual Stack
tunnels, and confirm Mutagen reconnects. Do not restart a VM to satisfy a source
lane's tests. Operator steps and guest Tailscale identity are documented in the
[development VM guide](../apps/docs/content/docs/hstack/dev-vm.mdx) and
[worker guide](../apps/docs/content/docs/hstack/dev-targets.mdx).

`apps/stack/scripts/provision/linux-inotify.mjs` owns the owner-approved
inotify policy: `max_user_instances=1024`, `max_user_watches=2097152`, and
`max_queued_events=131072`, retaining any higher live limits. Managed guest provisioning invokes it outside
toolchain readiness; Linux/WSL `dev-targets host prepare --inotify` embeds it in
the existing one-sudo preparation session. The values provide headroom for the
measured 0.3 development fleet's 221,994 watches across 124 instances and a
16,803-watch CLI/server stack. OS-boundary fixtures execute the real shell policy against
isolated sysctl/file adapters and assert the persisted file, live value,
repeat behavior, and combined sudo scope. Live boot persistence still requires
the owner's post-restart readback; sysctl.d is a boot input on systemd guests,
not proof that every WSL init loads it. Removal is documented in both guides.

In 0.3 development, `devReloadCoordinator` owns one source observation service
per watch-mode stack. Native events invalidate `watchSignature` observations;
runtime source fingerprints consume those observations with their existing
encodings. A burst reaching half the actual Linux queue capacity recrawls once
after it settles. The default five-minute safety check stats known inputs
sequentially and only re-enumerates changed directories; generation activation
also checks known metadata. Successful server and daemon source snapshots close
their preparation watchers and retain no periodic source observation.

## Voice and audio validation

The current 0.3 development QA seam is [`createVoiceQaController`](../apps/ui/sources/voice/qa/voiceQaController.ts), with default dependencies in [`voiceQaRuntimeDeps.ts`](../apps/ui/sources/voice/qa/voiceQaRuntimeDeps.ts). Text and media start modes are distinct; media delegates to the normal Voice lifecycle owner and binds the exact Home-qualified Session target. [`voiceQaDebugRuntime.ts`](../apps/ui/sources/voice/qa/voiceQaDebugRuntime.ts) defines the development/debug-runtime check. This is a development validation aid, not a second Voice runtime or a release-availability claim.

Choose the evidence boundary before running a canary:

- Text injection tests turn/tool routing and textual results; it does not prove microphone capture, speech recognition, output audio or acoustic interruption.
- A media run must prove that input audio has energy and reaches the selected active transport. A live/enabled track or elapsed microphone time is insufficient. Measure the input and observe the expected transcript/result; capture output evidence separately when claiming audible behavior.
- Browser fixture capture can use Chromium's file-backed fake microphone when the browser supports it. Verify the loaded browser's actual track rather than assuming the launch flag worked. Simulator/emulator loopback tools are environment-specific aids, not substitutes for real device acoustics.
- Exercise permissions, cancellation, interruption, transport loss and terminal cleanup through the normal host owner. Record the actual runtime, platform, account and exact Session binding; a debug route or a text canary alone does not close the normal-UI journey.
- Physical microphone/speaker quality, AEC, Bluetooth routes, native audio focus and background/lock behavior need their named device/release checks. Missing hardware evidence is reported explicitly and does not manufacture another feature-completion gate.

In current 0.3 development, start a remote fake-audio QA browser with `hstack dev-targets browser start <lane-session> --stack=<qa> --fake-audio=packages/tests/fixtures/voice/phrases/short-command.24k.wav`; the checked-in speech says “Open the project settings,” is copied into the worker-owned profile, and still requires microphone permission (bare `--fake-audio` supplies Chromium's synthetic device instead). Browser start reads the current UI URL from Stack info, including the current Home port for borrowed Expo. Use `--url=<qa-ui-url>` only to select an explicit diagnostic URL; it is preserved as supplied.

An approved Voice program may require a larger composed journey; use its current execution recipe for that work. Standing evidence rules live here, while program status and past host measurements remain in the program's evidence.

## Test worker budgets

Ordinary Vitest configurations share `scripts/testing/vitestWorkers.ts`: the
default maximum is `max(1, min(4, floor(availableParallelism() / 2)))`, with a
minimum of one. Development and CI use the same default. Vitest otherwise sizes
an invocation from CPU count, not current machine load; several independent
invocations can still contend, so runner-level concurrency also matters.

In current 0.3 development, `hstack-exec` passes its governor budget separately
through `HAPPIER_VITEST_GOVERNOR_MAX_WORKERS`. The shared configuration uses the
smaller of that budget and the package default. The launcher does not turn a
derived budget into native Vitest pool variables or worker flags, which would
override package policy. Explicit shared, UI, native pool and CLI overrides
retain their existing precedence.

Linux derives the automatic allowance as `max(1, floor(cores / (admitted peers + 1)))`
from the executing host's broker-cached active count. Authenticated
descendants reuse their containing job's share; queued requests are not admitted
peers. Darwin retains the existing live dispatch-reservation count for the same
formula. Load still ranks placement, while PSI and run-queue telemetry remain
diagnostic. An explicit `GOMAXPROCS` value is preserved independently of Vitest's
allowance.

Linux development control and jobs scopes pass command operands literally to
the payload. Their systemd invocation disables environment expansion so shell
parameter expressions and worker environment overrides reach the owning shell.

Set `HAPPIER_VITEST_MAX_WORKERS` to a positive integer for an explicitly sized
local or CI job. CLI worker flags remain available for individual invocations.
The UI-only `VITEST_UI_MAX_FORKS` override remains supported with its existing
six-worker ceiling; the shared override takes precedence. Explicit single-fork,
single-thread and non-parallel lanes retain their stronger isolation contract.
No test selection, assertions or coverage settings change with this budget.

The current 0.3 public UI `test:unit` wrapper caps requested partition concurrency
at `max(1, floor(availableParallelism() / (maxWorkers + 1)))`, using the shared
worker policy above. Each partition owns a transform server and its fork pool;
keeping that pool together reuses its transform cache. With the default four-fork
budget, a 12-CPU worker admits two partitions and a 48-CPU worker can admit eight.
Native CLI worker overrides still retain Vitest's resolution and precedence.
Partition caches start cold; the wrapper does not persist a shared transform cache.

The pinned `vite-node+3.2.4` patch recognizes pending transitive import cycles
entered concurrently, complementing the Vitest patch that retains async-mock
import ancestry. `sources/dev/vitestAsyncMockContext.test.ts` in the UI owns the
real cycle and non-cycle controls; run them when upgrading either dependency
before removing a patch replaced upstream.

Automatic v0.3 Gate UI partitions run the UI `test:unit` wrapper with
`HAPPIER_UI_VITEST_PART`/`HAPPIER_UI_VITEST_PARTS` (eight parts). The wrapper lists the
suite once, splits it into batches of at most 128 files and gives each part a contiguous
range of batches. Each batch is one Vitest process whose transform cache serves all of its
files; the former 16-file batches repeated that cold transform for every batch. The non-UI
Gate partition runs CLI, Protocol, Server and plugin projects in one Vitest instance,
retaining package configs and running their non-Vitest checks after that instance closes.
The Gate supplies its worker budget through the shared worker override (two workers for
UI partitions, the observed core count for the non-UI partition);
without an override, partitions use the same canonical default described above.
Gate and UI unit entry points project that resolved budget into Vitest's native
pool environment, so inherited pool variables cannot select a competing budget.
Explicit UI CLI worker flags, including percentages, retain native Vitest precedence;
the Gate restores its previous environment before package adjunct checks.
CLI nightly partitions, integration runs and explicit diagnostic sharding retain
their existing invocation policies. Unit job deadlines are hang guards derived from
measured complete partitions (270 minutes for UI, 360 for the non-UI partition), not
performance targets; they include current-run artifact restoration but not shared
preparation. The UI wrapper does not impose a separate default watchdog;
an explicit `HAPPIER_UI_VITEST_SHARD_TIMEOUT_MS` remains available for diagnostic runs.
The existing Gate selector also owns one shared preparation
job: canonical frozen installation, native preparation and CLI/workspace closure
publication run there before compiler, unit and artifact jobs consume its exact-run
artifact. `prepare:typecheck:workspaces` combines the root package set and all
component prerequisites in one canonical workspace-build invocation, then generates
the UI artifact projection. Root typecheck and the Gate call this combined preparation
without a separate `build:packages` pass, so plugin publication happens once for that
combined scope. The Gate then uses `build:shared --source-dev` to finish CLI runtime
custody and verify readiness while reusing current plugin runtimes; the compiler
consumer still checks source semantics.

Only the compiler and artifact jobs consume built package outputs; unit jobs load
workspace packages from source. The Gate install therefore runs only the postinstalls
that do not compile workspace packages (`HAPPIER_INSTALL_SCOPE=cli,ui,docs`): Server
Prisma clients come from the dependency-admission step and Protocol's embedded
feature policies from their generator. `prepare:typecheck:workspaces` then runs as its
own step whose outcome is the job's `workspace_build` output. When a package fails to
build, the compiler and artifact jobs fail at their first step, the CLI closure and
the shared Iroh loader check are skipped, and the archive is still published without
the CLI readiness stamp, so every unit job still runs and reports. CLI unit tests
remain fail-closed on the Iroh loader check, which reads iroh-native's built output.
Dependency caching contains third-party dependencies only; a cache hit
still runs the canonical frozen installer and required postinstalls. Separately, v0.3
push runs save the built `packages/*/dist` and `packages/plugins/*/dist` trees when the
checked-out `packages` tree has no entry yet, and every Gate preparation restores the
newest entry of its build epoch (the lockfile, workspace file and build-owner sources
that every package fingerprint includes) before building. The workspace-build owner
reuses a restored package only when its recorded input fingerprint and output digests
still match, so the cache only skips rebuilding unchanged packages; a new epoch starts
from an empty tree. The installer
defaults `REDISMS_DISABLE_POSTINSTALL=1` to skip the optional Redis `stable` prefetch,
preserving explicit overrides; Redis adapter validation uses `REDIS_URL` or lazily
resolves its pinned runtime version instead. Successful installer output remains
in the job log. Cache-hit installation and prepared-artifact restore
are different measurements and must not be reported interchangeably.

The shared tar contains an explicit prepared-output inventory: dependency and
compiled/native directories, runtime tools, web assets, the existing ignored
generated compile inputs, and the CLI's exact public preparation-state files.
Dependencies nested under those prepared roots are included only through their
owning output directory, not archived again as separate dependency roots.
It does not classify Git changes or copy changed authored sources. Tracked
generated sources remain the responsibility of their generator and committed
checkout; they are not admitted through a workflow allowlist. Dependency cache
publication runs explicitly after a successful install, before later workspace
preparation can fail.
Cache keys retain dependency, toolchain and postinstall inputs, but exclude test
and spec files and `__tests__` directories; changing a keeper alone must not
invalidate installed dependencies.

Shared preparation currently has an interim 45-minute deadline. An observed cold
hosted preparation, including prerequisite builds and artifact transport, took
approximately 44 minutes 52 seconds and nearly exhausted that guard. Compiler
and artifact jobs retain interim 90/95-minute deadlines. These are bounded execution guards,
not a claim that the full Gate has met its 15-minute wall-clock target; reducing
preparation and the remaining bodies is still required.

## Choose a focused run or an exact tree

Fleet rule r337 (owner-approved, 2026-12-22) sets the default route.

| Change | Route |
|---|---|
| Ordinary behavior change, test-only fixture correction, UI-only change | Focused RED on the base and GREEN with the patch through `hstack-exec` from the lane worktree, then the commit gate |
| Schema, migration, encryption envelope, release packet | Exact-tree runner below, RED and GREEN in one submission |

- Placement belongs to `hstack-exec` and the scheduler. Lane briefs name no hosts.
- Named UI, CLI, Server, Protocol and plugin Vitest files from a sparse lane worktree skip the scheduler. They run in warm checkouts on the hosts with `focusedSlots` in `dev-targets.json`, where one is free or else in arrival order. When every slot is busy, the run waits its turn there. The scheduler takes it only when no such host is reachable and above its memory and disk floors. The disk floor is the host's `hostDiskFloorBytes` plus the 2.35 GB one run writes. The slot is the run's whole admission: a build that the test or its preparation starts runs inside it and never queues for a second one. RED/GREEN pairs, `--queue-first`, whole suites and other packages stay on the scheduled route.
- These direct runs reuse modules that an earlier run on the same slot transformed, through Vitest's `fsModuleCache`. `scripts/testing/lib/quickRunModuleCache.mjs` owns when a slot starts a new cache. If you doubt a verdict, repeat the run with `--fsModuleCache=false` after `vitest run`. To switch the cache off for everyone on a host, create `/var/tmp/focused-direct-module-cache-<uid>/off`. Exact runs and release checks never use it.
- A stale generated file never stops a development or test run. Preparation regenerates it in the run's own copy. Releases, CI and pushes to other refs still refuse it.
- A run counts only when every requested spec executed and reached its assertions. A setup failure, or a run with zero relevant assertions, is no verdict.
- After the change lands, cancel your own queued exact units for it. Keep a healthy pending request that still provides unique evidence.
- Read test-unit logs one named unit at a time (`journalctl --user -u <unit> -n 200 -o cat`). Never run `journalctl` over a unit glob or with `-g` across units, and never poll journals in a loop. On 2026-12-22, about 290 concurrent scans overloaded the controller.
- Do not run heavy test work on the controller. Release your App seat and scratch files as soon as you no longer need them, and your lane worktree when your work ends.

## Work in the clean shared checkout

`0.3-main` is an ordinary clone of `v0.3` that several people edit at once. Run every command from its root.

**Test.** `./apps/stack/bin/hstack-exec -- pnpm --dir packages/protocol exec vitest run src/a.test.ts`. Named tests run there directly, from the files in the folder, without a queue or synchronization. They start in order of arrival as soon as the host has memory for one more. A run that waits says how many are before it. Keep that run: starting it again puts it at the end of the line. Each run has a memory cap. Whole suites, browser runs, builds and type checks are refused there. So is a test whose Vitest config needs built packages, such as `vitest.integration.config.ts` and `vitest.slow.config.ts` in `apps/cli`: send it to a worker.

**The same test many times.** Start `… exec vitest watch src/a.test.ts` once in the background and read its output after each edit. A repeat takes 2 to 5 seconds, also after an edit in a shared package, and doesn't wait in line again (a new run: 11 to 24 seconds plus the wait). It holds up to 1.5 GB, so stop it when you move on. Before landing, run the test once with `vitest run`: a new process also finds what a watcher keeps from earlier runs.

A run prepares generated files only when one of the files it read or produced last time has changed. The recorded lists are in `.git/direct-tests/prepared-*`.

All runs share the modules that Vitest transformed, in `.git/direct-tests/modules`. When it has grown past 8 GB, a trim drops the entries that no test read for longest; a run starts it every ten minutes. An entry belongs to one package, test config and environment (Node or DOM), because the stored code names its imports relative to that package. So one source file has several entries, and a private Vitest config stores a full set of its own. If you doubt a verdict, repeat the run with `--fsModuleCache=false` after `vitest run`.

**Send slow files and whole groups to a worker.** Put `--worker` before `--`. The command is otherwise the same, and it sends all open edits in the folder with it, also those of others:

```bash
./apps/stack/bin/hstack-exec --worker -- pnpm --dir packages/protocol exec vitest run src/actions
./apps/stack/bin/hstack-exec --worker --required-tools=docker -- pnpm --dir packages/tests exec vitest run \
  --config vitest.core.slow.config.ts suites/core-e2e/accountErasure.journey.slow.e2e.test.ts
```

Name `docker` when a test starts containers. The command ends with the result, so run it in the background and keep working. To test landed code without open edits, use the exact-tree runner with `--base HEAD`.

**Find edits that are not landed after an hour.** Name the folders you work in, and land or finish the files that are yours:

```bash
git ls-files -zmo --exclude-standard apps/cli packages/protocol | xargs -0 sh -c 'find "$@" -maxdepth 0 -mmin +60 -printf "%TH:%TM %p\n"' - | sort
```

**Land files that hold only your edits.** Check with `git diff -- <file>`, then name each file, new files included. Every named file lands completely.

```bash
node scripts/git/commitFromPrivateIndex.mjs --message-file message.txt -- path/a.ts path/b.ts
```

**Land your hunks of a file somebody else edits too.** Write a patch, delete the hunks that are not yours and land the patch. The other edits stay in the folder.

```bash
git diff -- path/a.ts > /tmp/mine.patch
node scripts/git/commitFromPrivateIndex.mjs --message-file message.txt --patch-file /tmp/mine.patch
```

The message is a Conventional Commit with a `Lane:` line. The command pushes to origin, and `Committed <sha>` means the change is there. It refuses an import of something that has not landed. Leave generated files out.

**Take the latest origin.** Every landing does it. Without landing: `node scripts/git/commitFromPrivateIndex.mjs --catch-up`. Open edits stay. If an open edit and a landed change touch the same lines, the file keeps the open edit and the output names it. Landing that file is refused while it would undo the landed lines. Put both changes in the file, then add `--merged <file>`. Never use `git pull`, `stash`, `reset`, `restore` or `checkout` there.

**Type check.** Don't wait for one before landing. The complete program is checked after landing, and you repair forward. To check your files beforehand anyway, name the Stack that has the workers:

```bash
export GIT_INDEX_FILE=$(mktemp -u); git read-tree HEAD; git add -- <your files>; tree=$(git write-tree); unset GIT_INDEX_FILE
HAPPIER_EXEC_CONFIG_PATH=<stack>/dev-targets.json node scripts/workspaces/checkCommitTypeCoherence.mjs --base=HEAD --tree=$tree
```

**Settings.** These are local Git settings of a checkout. Without `happier.directTests` a clone follows the ordinary routes.

| Setting | Meaning |
|---|---|
| `happier.directTests` | Run named tests in this checkout on this host |
| `happier.directTestFreeMemory` | Gigabytes this host always keeps free (`10`) |
| `happier.directTestMemory` | The memory cap of each run (`8G`) |
| `happier.workerConfig` | The `dev-targets.json` that names the workers for `--worker`, exact runs and the commit gate |
| `happier.peerCheckout` | Another clone that follows origin after each landing here. Repeatable |
| `happier.rolling` | `false` leaves the rolling checks and generated files to the other clone |

## Run tests against an exact tree

The exact commit type-coherence worker acquires a warm worktree with its host
admission. Dependency installation and comparison take separate admissions
and release their worktrees between phases. Worker typechecks and comparisons
check the dependency generation under the compiler's worktree lease. If another
job replaced it, the admitted step reinstalls the exact tree's dependencies
under that same compiler grant and then compiles.
A comparison scoped to one named compiler project uses that project's compiler
class for placement and admission. A packet confined to one non-shared package
and its registered generated outputs checks the changed sources and the files
that import them in direct consumer projects. For a scoped comparison spanning
multiple projects, `gate-type-coherence` reserves the measured peak for that
project set once available. The first comparison uses the full reservation.
Shared packages, declaration files, project metadata and configurations whose
emit cannot be determined from the tree retain full admission. The rolling
HEAD typecheck checks the complete program. Tooling-only comparisons use
`compilation`.
If systemd confirms that a full comparison exhausted its job scope, the executor
retries the same trees once through full-memory measurement admission. A signal
alone does not qualify. Explicit measurements never retry.
Only the publication gate's comparison follows HEAD: when a landing changes
its compiler inputs, it stops so the packet can move to the new parent. A direct
`checkCommitTypeCoherence.mjs --base=<rev> --tree=<tree>` run judges the named
pair to its verdict even when its base is HEAD's tree, so a landing never ends
it with exit 75. For a long agent-owned comparison, use the
[packet-check service](#run-long-packet-checks-in-a-user-service).

For `--diagnostic-roots`, pass a JSON array of repository-relative TypeScript
file paths from the candidate tree. If no selected file reaches a compiler
project, the comparison exits with `HAPPIER_COMMIT_TYPE_COHERENCE_EMPTY_ROOTS`.

Run this from your lane worktree. Use the launcher from the coordinating
checkout by absolute path so sparse worktrees can use its tooling. Name the
recorded base and give test paths relative to the component.

If a queued exact run ends with `stale-launcher` and prints `--retry-stale=<id>`,
put that option first after the current primary `runExactTree.mjs` and repeat
the original arguments in the same checkout. The identical request can claim
the refused submission's timestamp once. A changed request needs a normal submission.
An ordinary CLI request keeps its timestamp when the current launcher selects
source-only preparation for the same submitted tree and arguments.
Keep an existing replacement running. Never submit it twice or add `--queue-first`.

Single focused checks staged after admission use the coordinating checkout's
committed runner at grant time. This lets queued checks pick up launcher fixes.
The submitted source stays fixed. Paired checks and their baseline use the
same runner revision selected at submission.

Compatible focused RED and GREEN inputs can share one grant when the selected
worker already has their dependency installation. The phases use independent
source checkouts and report RED before GREEN runs. Cases that require baseline
comparison or host-native CLI preparation use separate turns, as do workers
without a confirmed compatible installation. Interactive focused runs release
their grant after each run.

The controller offers a phase with one or two eligible unit files in one
package ahead of ordinary suite requests. Use `--test` or name literal files
in a direct Vitest run from that package. The runner checks those files and
an explicit relative Vitest config in each submitted tree before worker
preparation, preserves the command's flags, and checks that every selected
file executed. Custom suites retain their own placement. Queue-first and aged
requests keep precedence. The worker still admits each phase against its
resource requirements, including checkout preparation and any cold install.

On the Linux controller, Codex tool calls and Claude Code sessions submit exact
tests as transient user services. The service keeps the lane working directory
and original admission time if the agent exits. Exit 0 from the submitting
command confirms service startup. The `[exact-tree] terminal` journal record
carries the service's result, exit code type and exit status after it ends.
Read the journal's `unitLog=` path for complete worker output in private temporary
storage before scratch cleanup. Phase summaries and runner errors remain in
the journal. An `outputError=exact-tree-output-unavailable` means the log is
incomplete. The worker verdict still stands. Foreground output is unchanged.
On failed core-fast and core-slow runs, the worker reports redacted setup diagnostics, including shared build compiler output, before reclaiming the checkout.

A bounded Run with a managed child-job endpoint holds its exact-tree submission
through that terminal event. The Run receives one input with the result and
journal command. Stopping the Run releases the hold immediately, and a daemon
restart discards the in-memory hold. The job still records its result in the
journal.

```bash
journalctl --user-unit="$unit"                 # Unit printed at submission
journalctl "_SYSTEMD_INVOCATION_ID=$invocation" # Invocation printed in the unit journal
systemctl --user stop "$unit"                  # Cancel the service and its children
```

An owner can opt a coalesced Linux exact request into settlement on publication.
Create a private file containing a random 32-byte value encoded as hex and pass
its path as `HAPPIER_EXACT_SUPERSESSION_KEY_FILE` when submitting the validation.
Keep the `request=` ID from its log. When the tested packet is ready to publish,
use the same key file with the private patch publisher.

```bash
HAPPIER_EXACT_SUPERSESSION_KEY_FILE="$owner_key_file" \
  node scripts/git/commitFromPrivateIndex.mjs --message-file message.txt \
    --patch-file change.patch --supersede-exact "$obsolete_request"
```

Repeat `--supersede-exact` for additional requests owned by that key. After a
successful publication, the request's controller can settle its named initial
queued phase when the recorded GREEN tree equals the published tree. The unit
exits 130 and its journal reports `exact-request-superseded`. An outstanding
offer or grant keeps its turn, and a pair already through RED keeps its GREEN
phase. An unrelated commit that changes the full tree keeps the queued request
eligible, even if the patch itself applies cleanly. The publisher reports each
result alongside the commit. It also reports an older resident without
settlement support or a request that has yet to attach.

Interactive calls stay synchronous. Put `--foreground` before the exact-tree
options when a script needs the test's exit status in the calling shell. If you
start your own one-shot service with `systemd-run --user`, keep
`KillMode=control-group`, set `--working-directory="$PWD"` in the lane
worktree, and run the launcher directly or as the shell's final `exec`.
Before replacing a cancelled run, confirm its ticket or slot cleared on the worker.

On Linux with user systemd, worker custody retires an exact command's owned job
scope when the command exits, including detached descendants. Cleanup preserves
the command's exit status and reports its own outcome separately. When several
first-available attempts share a worker connection, each uses its own job scope.

An exact-launch wrapper that writes scratch on the controller can check the
filesystem where it writes before launching. Give the recipe's observed peak
write budget in bytes. For example, a framed transfer that spools a compressed
archive with a 700 MB budget uses the following preflight.

```bash
node scripts/testing/checkExactControllerDisk.mjs 700000000 "${TMPDIR:-/tmp}"
```

The check adds the 8.6 GB emergency reserve to the stated write budget. Exit 75
means that filesystem has less space than the launch actually needs. Worker
admission checks the worker filesystem independently.

For a native Windows CLI source check, configure a `platform: windows` dev
target with an SSH alias, an `sshConfigFile`, and a writable absolute `repoDir`
for temporary checkouts. Point `HAPPIER_EXEC_CONFIG_PATH` at that execution
configuration. The Windows host needs Git for Windows, Node, Go and rustup on
PATH. The runner prepares the tree’s locked dependencies and that Machine's CLI
native custody (the process-custody helper and the Session holder, through the
same preparation Linux workers run) on that host, then runs the command from
`apps/cli` with a fresh Happier home.

```bash
node scripts/testing/runExactTree.mjs --foreground --base "$revision" \
  --component apps/cli --windows-target windows1-host -- \
  node --conditions=happier-source --import ../../packages/cli-common/registerSourceRuntime.mjs src/index.ts --version
```

This explicit development route accepts one selected commit or tree and optional
`--patch` inputs. Git materializes symlink entries as files containing their
link targets, so Windows developer mode is unnecessary. Use a raw Windows
command after `--`. The
`[exact-tree] windows-result` record identifies the target, tree, terminal phase
and exit code. The runner reports cleanup failures separately and prints the
scratch path if it cannot confirm remote completion.

On Linux, eligible focused exact invocations wait in the coordinating
checkout's controller by default. `HAPPIER_COMMIT_TYPECHECK_WORKERS`
restricts the eligible workers. When the pin has no match, exact validation
and fixed-tree compiler replay report the resource class, recognized
requested names and eligible target names before the pin. Once selected, the
scoped route reports its own outcome without retrying through ordinary placement.
Pending phases share a carrier per compatible worker. When placement changes,
the next offer refreshes worker endpoints and resource floors before acceptance.
Automatic submissions can regain eligible Linux workers. Explicit pins stay
within their submitted pool. The request keeps its original arrival time.
A ready protected turn that is next on its nominated worker takes precedence
over writer and memory hints even when a peer wakes first. While the nominee
waits for capacity, another compatible worker can still grant the phase.
For other offers, the controller prefers a free disk writer, then more
available memory. The existing capacity watch supplies these hints. Ties and workers without
comparable hints use lower full I/O pressure when both Linux PSI avg10
readings are within ten seconds. Otherwise the existing order stands.
Only the broker prices the individual job and grants work.
The worker broker decides each actual no-wait offer and retains an achievable
protected head on one carrier when needed. Reacquiring that phase preserves
its place among arrivals with the same timestamp. The controller sends offers when
the running worker broker advertises head support. Each offer carries its
configured disk floor, including explicit zero. An omitted disk floor inherits
worker policy. Another compatible worker can still grant the same phase.
The admitted worker receives the phase's Git tree only
after the broker grants it. A definitive pre-grant refusal can be reconsidered
when the broker reports relevant capacity. A lost outcome after a possible
grant is terminal.

New Linux exact requests carry the selected tree's dependency install keys.
The worker checks its own revision cache before checkout. A request without
a matching key for the worker runtime counts as cold. A cold phase reserves
the measured install writes and checkout space together on each affected
filesystem. A warm phase reserves checkout space alone. The worker still
selects and pins dependencies from the materialized tree. A cache miss at
that point needs disk admission unless the phase already holds that space.
The install reservation ends when preparation finishes.

Each exact phase gets a private checkout from the existing worker Git store.
An ordinary sparse UI or CLI check can reuse a worker checkout after its
previous scope has exited and command custody confirms the checkout is idle.
The worker can retain idle checkouts from overlapping scopes on the same
scratch filesystem. Disk admission can reclaim idle checkouts on that
filesystem until the requested writes fit above the host floor.
The new command takes exclusive custody, restores the requested exact tree,
clears leftover test output, and pins its compatible installation before
running tests. Ordinary focused UI tests using authored source assets can
carry forward the previous scope's captured assets beside the checkout. The
UI preparation owner uses the current source inputs and pinned installation
to select reusable assets.
Changes to tracked checkout attributes require fresh
materialization so Git reapplies those conversions. Paired checks isolate the
source for each phase and can use the same compatible dependency installation
across phases. Disk admission covers a full checkout.

On a rotational worker, an exact phase holds the write turn through checkout
and dependency preparation. It yields the turn before running the test or
compiler, while its checkout space, memory and CPU reservations remain active
until the phase exits. Another checkout still has to fit the physical disk
budget and pass the broker's I/O pressure check.

An ordinary focused CLI run proven to need only source files can share a
rotational worker with an active writer. At the final admission check the
broker must find a compatible installation and take exclusive custody of a
warm checkout. If another command takes that checkout first, the request
waits for capacity. A failed warm restore ends the attempt without a cold
checkout. Older launchers keep the ordinary write turn.

To add one checkout to a worker's shared UI and CLI pool, run a source-only
CLI test from a clean checkout of the current committed runner. First
check whether existing idle checkouts from the
same worker Git store already cover the expected overlap.

```bash
HAPPIER_COMMIT_TYPECHECK_WORKERS=nl2 node scripts/testing/runExactTree.mjs \
  --foreground --base HEAD --component apps/cli --seed-focused-checkout -- \
  pnpm exec vitest run src/utils/proxy/parseProxyUrl.test.ts
```

This run books the ordinary writer and materializes a fresh checkout. Check
for `reused=false`, a passing test and a distinct retained checkout after
scope cleanup. Measure its allocated space before adding another. Normal
disk reclamation can retire idle checkouts under pressure.

Use `--seed-focused-checkouts=<count>` in place of `--seed-focused-checkout`
when one worker needs several source checkouts. The worker takes one writer
grant for the measured validation checkout allowance multiplied by the count,
subject to its current disk floor and reservations. The selected CLI test runs
once using a compatible published install. Completed scope cleanup reports how
many distinct checkouts it returned to the shared UI and CLI pool. Later jobs
prepare their own UI assets or other test prerequisites under normal admission.

In 0.3 development, use `hstack dev-targets placement set focused-primary TARGET`
to reserve one POSIX worker in the AUTO command pool for ordinary sparse
UI and source-only CLI focused tests. CLI tests requiring native or Server
preparation use the other workers immediately. The reservation also permits a pinned CLI checkout
seed, including a queue-first batch. Other offers on the primary need a
published revision install matching
the worker architecture and Node ABI. A missing install returns
`HSTACK_REVISION_INSTALL_UNAVAILABLE` before checkout. At READY the broker
claims a returned checkout. If all are in use, the worker reports
`HSTACK_FOCUSED_CHECKOUT_UNAVAILABLE` and the existing capacity watch wakes
when completed command custody returns a checkout. Explicit native
commands, other resource classes, exact requests and
queue-first work use other eligible hosts. A pin cannot override the reservation.
The rolling type check, which compares one HEAD at a time, may also use a class
named in that worker's `autoResourceClasses`.
Before activating this reservation, load the matching admission client
and broker on that worker and let older requests pinned only to that worker drain.
Use `hstack dev-targets placement clear focused-primary` to remove it.

When the eligible pool includes the primary, the controller offers it the first
60 seconds from the original arrival. A refusal keeps the same request pending.
After that interval other compatible workers may also grant it. Refreshing
placement or reconnecting preserves the arrival. If the primary is outside
the eligible pool, the remaining workers can offer immediately.

When the primary confirms a build is required before starting tests, its
worker exits and the submitter releases staging before offering the same
arrival to compatible peers. The original slot and the peer slot each retain
their grant in provenance. A normal setup failure or a lost connection after
launch cannot trigger this handback. While the resident is active it can
reuse the latest observed build requirement for an identical tree and command
selection. A change to either input restores the ordinary primary offer.

New scoped exact requests use the v18 controller on the coordinating checkout.
It uses the worker broker's offer order when the worker publishes one. For an
ordinary CLI request eligible for source-only preparation with a published
installation, the controller can offer work to a worker with more room while
its rotational writer is active. The worker confirms the installation and
checkout at admission. Older controllers keep their attached requests and
older workers keep their existing ordering until they load the new broker.
If routing withdraws the last eligible worker from a queued phase, the controller
keeps its arrival and waits for a compatible worker to return. Explicit pins
still apply. A new submission with no eligible worker still fails immediately.
Established capacity watches reconnect through broker restarts. A terminal
watch drains its granted work while later calls open a fresh watch.
The v3 controller groups ordinary commands. Older exact controllers
finish their attached requests. Each resident exits when its own work finishes.
All versions use the same worker admission brokers. Linked worktrees using the
same primary share these residents.

Run `node apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs --status <repo> --exact`
to inspect the current exact queue. Omit `--exact` to see the v3 resident, including any
older exact work still attached. An active controller reports its PID and
dispatch counts. Scoped-capable residents also report `pendingExact`,
`exactWorkers`, and `exactAttempts`.

Append `--request <id>` to either status command, using the full `request=`
value from the original exact-tree log. With `--exact`, a miss on the current
resident also checks older resident sockets for the same checkout. Without
`--exact`, only v3 is queried. Neither lookup starts work. An attached request returns its controller
`phase` and `state`. The phase is `RED` or `GREEN` (a baseline uses a GREEN
offer). The state stays `pending` through an ungranted offer and changes to
`granted` when the worker admits it. A grant does not establish a test result.

`missing` means no attachment was visible on the queried residents at that instant,
including between phases or when the resident is absent. Older residents
return `unsupported` through the new client. Check the original handle or
log for the outcome before considering another submission.

Eligible UI pairs submit RED and GREEN for separate grants. Each phase can
use any compatible worker and prepares its own checkout after admission.
Pairs with explicit `--server-source` keep RED and GREEN in one worker
command so they can reuse Server preparation.

For named CLI tests, the runner inspects each judged tree before placement.
A regular-file selection that matches the runner's source Vitest setup and
that the tree's preparation policy recognizes as host-native uses its own
admission memory history and still requires Go. Symlinks, changed preparation
inputs, placed Session helpers, and raw commands keep the existing reservation
history and resolve preparation on the worker. Brokers that predate the separate
history keep the original Vitest reservation and recording key.

In 0.3 development, a single-phase `pnpm exec vitest run <file>` routed from
a sparse CLI checkout can use the in-memory Vitest setup when every selected file starts with
`// @happier-test-preparation source`. Use this declaration for tests whose
source and fixtures need only the installed test dependencies. The exact
runner limits collection to those files and skips Go, native custody and UI
asset preparation. Mixed, undeclared, custom-config and artifact selections
use their existing preparation. The worker still admits and reserves the
checkout and test normally.

Before dispatch, an exact Git transfer retries a recognized SSH connection
failure once on the same worker and turn, sharing the existing Git lock
collision retry. This keeps the original grant and never reruns a test.

Linux exact invocations using the older worker path, including UI pairs that
keep both phases in one command, can recover once from SSH loss while waiting
for admission. It spreads reconnects over one minute, keeping the
original arrival, priority, worker and transferred trees. Recovery needs the
worker's unconsumed waiting phase after the old job exits. Recovery preserves
the results from phases that already finished, so a waiting GREEN or baseline
probe resumes at that phase. Cancellation, missing evidence, a lost result
after a phase starts and a second disconnect never trigger another dispatch.
Check the terminal log before considering a manual replacement.

```bash
node "$coordinating_checkout/scripts/testing/runExactTree.mjs" --base "$base" --component apps/ui \
  --red-patch /tmp/tests.patch --patch /tmp/tests-and-fix.patch \
  --test sources/path/to/example.test.ts
```

Each patch list applies independently to the named base. Repeat `--patch` or
`--red-patch` to apply files in order. Use `--red` to test the base as RED.
Omit the RED options for a single GREEN run. You can also use `-- command args`
in place of `--test`. Named Vitest files and direct Vitest commands share the
same execution check. Every named file must run a test. A Vitest RED requires
exit 1 and assertion errors from the test body after Vitest finishes fixture
setup. When an executed case in a patched RED fails with an exception,
timeout, or teardown error, GREEN can run while RED is unresolved. After a
passing GREEN, the runner compares the RED failures with the same selection
on the named base. Matching uses the Vitest project, file, and full test name.
Every RED failure other than a pure test-body assertion must match a base
failure, and at least one RED assertion must be new. A passing GREEN on the
base already supplies the baseline result. An ordinary assertion-only RED
and `--red` use the two-phase check.

A Vitest pair can declare a test-body exception as its RED evidence with
`--expect-red-error`. Use a component-relative file, the full Vitest case name
including suites separated by ` > `, and the exact `Error.message`. Include
`project` for a named Vitest project. Repeat the flag for additional cases.

```bash
node scripts/testing/runExactTree.mjs --base "$revision" --component apps/cli \
  --red --patch "$fix_patch" --test src/example.test.ts \
  --expect-red-error '{"file":"src/example.test.ts","name":"Recipients > accepts the current enrollment","message":"recipient_key_unavailable"}'
```

With a declaration, each named case must throw only the declared error from
its test body in RED and pass in GREEN under the same file, project and full
name. Setup, collection, teardown, undeclared exceptions and skipped cases
cannot supply that evidence. The declaration also works with a direct Vitest
command following `--`.

A passing RED reports `unexpected-pass`. A GREEN that fails only on test-body
assertions reports `assertion-failure`. Both invalidate the pair. The runner
reports setup or collection errors, missing execution, and unrelated failures
as separate verdicts. Browser projects and custom Vitest runners keep their
configured runner, so a failed run without test-body evidence is classified
as unrelated. For a custom command that wraps several steps, its exit status
supplies the verdict. Use a direct Vitest command when you need the runner to
verify assertion evidence. For a pair, the runner prints a single `pair verdict`
with executed RED and GREEN case counts. A skipped phase has count zero. A phase
without a recoverable count reports `unknown`, including when worker preparation
failed before the test command ran. A custom command keeps its
exit-status contract. An invalid pair exits nonzero. `runExactTree.mjs --help`
prints usage before any service submission.

In 0.3 development, named `--test` files with `--component apps/server` are
checked against the judged trees' static Server unit exclusions before worker
admission. For a Server integration file, pass `-- pnpm exec vitest run --config vitest.integration.config.ts "$test"`
with `$test` relative to `apps/server`.

Named CLI unit tests skip Prisma generation unless the selection includes a
composed test or a detected Server dependency. For indirect or dynamic Server
setup, pass `--server-source` explicitly. CLI integration and raw commands keep
their existing preparation.

For a UI test that imports Server sources, such as a test using the real SQLite
harness, add `--server-source` before `--test` or the command separator `--`.
The runner prepares Prisma clients alongside the usual UI assets in each
phase. Omit the flag for UI-only tests. This example runs a composed test
with the UI integration config and a component-relative path in `$test`.

```bash
node "$coordinating_checkout/scripts/testing/runExactTree.mjs" --base "$base" --component apps/ui \
  --server-source --patch /tmp/tests-and-fix.patch \
  -- pnpm exec vitest run --config vitest.integration.config.ts "$test"
```

UI and Voice Playwright journeys in `packages/tests` prepare host-native
Session helpers and reserve the CLI tools declared in `apps/cli/package.json`.
Their configurations can start Expo alongside the browser, so the routed,
exact and local admission paths share an 8 GiB minimum reservation. The
worker learns larger peaks from completed runs.

Direct typechecks and package-dist builds use the command policy's class for
worker selection and admission. This happens before installation, so the controller cannot
refine the class from the candidate's compiler or referenced projects.
For literal shell chains of direct Node or package-manager commands, the
runner uses the largest memory class among recognized typechecks and
package-dist builds. In more complex scripts it can recognize a leading literal command
before redirection. Other commands default to the component's focused-test
class. For an opaque script or a heavier prerequisite, specify the heaviest
step's `--class` before `--`. An explicit class takes precedence for those
commands. Recognized UI and Voice Playwright configurations keep their measured
minimum even with a smaller explicit class. Keep diagnostics
and compare them by file, line and code against the baseline. A wrapper that exits
according to which source it sees cannot establish a RED or GREEN result.

For a shell script or package command that needs a worker tool, pass
`--required-tools=docker` before `--` on `runExactTree.mjs`. For example, use
`--component apps/server --required-tools=docker -- pnpm --dir ../.. run test:db-contract:postgres:docker`
for the PostgreSQL contract suite. Comma-separated executable names add to
the tools inferred from the command. Selection checks Docker daemon access
and each phase checks the declared executables before admission.

The controller sends Git objects to an eligible Linux worker. Transfers to
the same worker run one at a time. The transfer lock is released before
worker admission, and transfers to other workers can proceed independently.
The controller builds patched trees in a private index from the named base.
The worker checks the named files and verifies the frozen lockfile from Git
before asking for a test slot. If
pnpm reports missing offline registry metadata, the check refills it once with
scripts disabled and the lockfile frozen, then verifies offline again. Once
admitted, it checks out one phase, mounts the dependencies, generates Protocol
policies and prepares native helpers as needed. Recognized compiler-only checks
skip source-test and implicit Go preparation. UI typechecks still generate the
browser modules imported by TypeScript. The worker removes each checkout before
requesting a slot for the next phase. Output includes the worker, tree IDs and
timings for transfer, admission wait, checkout and tests. The worker's scratch
owner also reclaims the checkout if the run is killed.


When an exact Linux payload launches a separate systemd user service for a
Stack component, invoke `apps/stack/bin/hstack-run-stack-unit` from that
payload with the existing service arguments and command after `--`. The
launcher puts that disposable service in `happier-jobs.slice` on the execution
host and passes the exact payload's dependency custody so the service can
consume the view while the payload waits for readiness. The payload must
stay alive until the service is finished with the borrowed view. A broker
confirmation of the live admitted ancestor gives only the service's
`source-reload` admission queue-first priority. That reload still acquires its
own memory grant above the emergency level. An older or unavailable broker and
launches without a live admitted ancestor use ordinary priority.

### Warm SQLite templates for timed exact tests

For tests that exercise an already migrated database, warm the SQLite template at
the start of the same routed exact-tree phase, before the timed cases. Use an
isolated command temporary directory. Compute the key with
`createServerLightTemplateCacheKey` from
[`serverLightTemplateCache.mjs`](../packages/tests/src/testkit/process/serverLightTemplateCache.mjs)
using the phase's checked-out schema and the same migration directory the cases
will use. Call `prepareCachedDataDir` with that key and a `cacheRootDir` inside
the command temporary directory. In its template builder, run
`pnpm --dir apps/server run migrate:sqlite:deploy` with `DATABASE_URL` pointing
to the disposable `happier-server-light.sqlite` file and
`HAPPIER_SQLITE_MIGRATIONS_DIR` pointing to those migrations.

Require the warm-up to exit successfully and confirm that the returned
`cacheEntryDir` contains `ready.json`. Export the original `cacheRootDir` you
passed to `prepareCachedDataDir` as `HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR`
for the test command. Keep each case's own writable copy of the template and its
existing timeout. Tests that exercise migration itself use a fresh cache root.

### Run long packet checks in a user service

On the Linux controller, submit a long agent-owned manual coherence comparison
or [fixed-revision typecheck replay](#typescript-toolchain) under a uniquely
named one-shot user service. Run from the checkout that owns the Git objects
and use the exact revisions for the packet. Interactive calls, publication
finalization (`--message-file`), and scripts that consume the command's output
or exit status invoke the checker directly.

```bash
unit=packet-check-my-lane-r1.service
packet=(scripts/workspaces/checkCommitTypeCoherence.mjs "--base=$base" "--tree=$tree")
# For an app replay, use packet=(scripts/workspaces/commitPackageTypecheck.mjs --scope=apps/ui "--tree=$tree").
HAPPIER_COMMIT_GATE_ARRIVED_AT="${HAPPIER_COMMIT_GATE_ARRIVED_AT:-$(date +%s%3N)}" \
  systemd-run --user --unit="$unit" --service-type=exec --collect --no-ask-password \
    --working-directory="$PWD" --expand-environment=no \
    --setenv=PATH --setenv=HAPPIER_COMMIT_GATE_ARRIVED_AT \
    --property=KillMode=control-group \
    --property=StandardOutput=journal --property=StandardError=journal \
    --property='ExecStopPost=-/bin/echo [packet-check] terminal result=${SERVICE_RESULT} code=${EXIT_CODE} status=${EXIT_STATUS}' \
    -- "$(command -v node)" "${packet[@]}"
```

Pass any SSH, routing, or compiler override used by the packet with
`--setenv=NAME`. The service takes the existing `HAPPIER_COMMIT_GATE_ARRIVED_AT`
for an authorized replacement and otherwise records a new arrival at submission.
Exit 0 from `systemd-run` confirms startup. Read `journalctl --user-unit="$unit"`
for the compiler output and `[packet-check] terminal` result. To retrieve the
same output by invocation, read `_SYSTEMD_INVOCATION_ID` from the verbose unit
journal (`journalctl --user-unit="$unit" -o verbose`) and query
`journalctl "_SYSTEMD_INVOCATION_ID=$invocation"`. Use `systemctl --user stop "$unit"`
to cancel. Confirm the original ticket or slot cleared before an authorized replacement.

## TypeScript toolchain

For ad hoc development dist refreshes, use `HAPPIER_WORKSPACE_BUILD_MODE=source-dev ./apps/stack/bin/hstack-exec -- node scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs <workspace-package>`; CI and publication retain strict checking.

The repository deliberately separates the compiler from the programmatic TypeScript API:

- In 0.3 development, pinned `tsrs` handles typechecks, including internal declaration partitions and routine CI, on Linux x64/arm64 and macOS arm64. `@typescript/native` provides Microsoft TypeScript 7.1.0-beta for builds/shipped declarations, release validation, editors, Windows and Intel Mac; Microsoft remains the final diagnostic authority. Set `HAPPIER_TYPESCRIPT_COMPILER=microsoft|tsrs` for typechecks (`auto` restores selection); builds and watch/tooling stay Microsoft. Missing binaries and compiler failures propagate without fallback. Tsrs incremental caches, internal declaration outputs and reference projections use `.tsrs`, preserving the Microsoft graph consumed by prepared CLI builds.
- `typescript` remains the TypeScript 5.9 API consumed by AST tooling and ecosystem integrations. Do not replace it with TypeScript 7 until the native release provides a stable compatible API and every consumer supports it.
- `scripts/workspaces/resolveTypeScriptCliInvocation.mjs` is the only compiler-selection owner. First-party scripts must use `runTypeScriptCli.mjs`, `buildTypeScriptPackageDist.mjs`, or that resolver directly; do not invoke a bare `tsc` shim or resolve `typescript/bin/tsc`.
- `pnpm run tsc ...` is defined at the repository root and in every TypeScript-owning workspace; it delegates to the same selector and runner.

### Agent rules (moved from root AGENTS.md "TypeScript compiler ownership")

For a fixed-revision app replay in 0.3 development, run `node scripts/workspaces/commitPackageTypecheck.mjs --scope=apps/ui --tree=<revision>` (also supports `apps/cli` and `apps/server`). This uses the existing exact-tree worker, including its worktree lock, pinned HEAD and dependency generation, before route/partition derivation and declaration preparation. It reports all diagnostics for that revision, exits 1 for diagnostics and 2 for an incomplete or unavailable replay. Ordinary public package typechecks continue to use the live tree.

For a long agent-owned replay on the Linux controller, use the
[packet-check service](#run-long-packet-checks-in-a-user-service).

For a manual replay named by P03 on the board, append `--queue-first` to the app command above or to `node scripts/workspaces/commitPackageTypecheck.mjs --base=<revision> --tree=<revision>` (or `node scripts/workspaces/commitPackageTypecheck.mjs <commit>` for a comparison against its parent). Linux worker selection, dependency preparation and both compiler admissions share the replay’s priority and arrival. For an authorized replacement, preserve the original `HAPPIER_COMMIT_GATE_ARRIVED_AT` in epoch milliseconds. Other manual replays use ordinary priority. Native Windows runs locally without a worker queue.

Remote execution refuses raw TypeScript project checks with `HSTACK_RAW_PROJECT_TYPECHECK_REFUSED`, including `pnpm exec tsc -p <config>` for a private config. From the repository root, use `pnpm --dir apps/ui run typecheck` (or the corresponding package path) to enter normal placement and admission. Explicit source-file checks retain their existing executor behavior.

- First-party compilation uses the shared selector: pinned `tsrs` owns typechecks, including internal declaration partitions and routine CI, on Linux x64/arm64 and macOS arm64. Microsoft TypeScript 7.1.0-beta from `@typescript/native` owns package builds/shipped declarations, release validation, editors, Windows and Intel Mac; Microsoft's verdict is final. `HAPPIER_TYPESCRIPT_COMPILER=microsoft|tsrs` overrides typechecks (`auto` restores platform/kind selection); builds stay Microsoft and compiler failures never fall back. Rust incremental caches and internal declaration projections use the `.tsrs` suffix. For an ad hoc development invocation, use `node scripts/workspaces/runTypeScriptCli.mjs ...` or `pnpm run tsc ...`: direct compilation routes through `hstack-exec` AUTO on POSIX, while executor/admitted descendants retain their selected machine. Standalone `--version`/`--help` queries and Windows stay local. The runner's leading `--local` delegates to executor policy; controller-local compilation also requires its explicit `--allow-local-compilation` override. Do not use that escape for whole-package checks on nl2.
- Never invoke bare `tsc`, `npx tsc`, `node_modules/.bin/tsc`, or `typescript/bin/tsc`; those can select the retained TypeScript 5 API package.
- `scripts/workspaces/resolveTypeScriptCliInvocation.mjs` is the only compiler-selection owner. Orchestrators import it or use `runTypeScriptCli.mjs`/`buildTypeScriptPackageDist.mjs`; never add compiler fallbacks.
- The `typescript` dependency remains on 5.9 for compiler-API consumers. Do not use it for compilation, remove it, or upgrade it independently without inventorying and validating those consumers.
- The direct-`node` prohibition applies to shipped product runtime paths, not documented repository development commands.

### Touched-path typecheck delta (0.3 development)

From the repository root, run `pnpm run typecheck:touched -- --baseline .project/tmp/systemic-orch/ui-1104b.locs apps/ui apps/ui/sources/path.ts`
(substitute `apps/cli` or `apps/server` and repository-relative files or directories).
This runs the package's complete public `typecheck` through `hstack-exec` AUTO,
using the canonical compiler, projects and existing incremental caches. It does
not create a scoped tsconfig or make compilation cheaper by omitting inputs.
The controller reads the explicit `--baseline <path>` inventory before dispatch
and compares it with location reports returned by the worker. `.project` is
controller-local and need not be synchronized. Choose the complete shared inventory
published by the integration owner; modification times never select a baseline. The baseline path, new and removed
`file:line:code` locations in the selected paths, and new locations elsewhere
(unattributed) are reported separately. Columns and diagnostic prose do not
change location identity. This command never advances the shared baseline.

Shared inventory paths are repository-relative, with separators and `..`
normalized by the compiler diagnostic parser. Existing package-relative
inventories remain readable when their source file exists; a repository-relative
source takes precedence. A path resolving to neither source is an invalid
shared baseline. There is no canonical `.locs` writer; the compiler location
collector already emits normalized repository-relative paths.

Exit 0 means no new diagnostics in the selected paths; exit 1 means new selected
diagnostics. The full package verdict is reported separately. Missing or invalid
baselines, global compiler diagnostics, and incomplete or failed launches return
exit 2, never a zero delta. Incomplete results include a bounded, redacted tail
of executor, package-manager and compiler-runner failure reasons from either
stream. Global diagnostics include their codes and sanitized first-line messages before
the exit-2 refusal; per-file diagnostic prose stays private.
Review unattributed additions before claiming a lane
caused zero new diagnostics anywhere in its package. The ordinary runner's
automatic dirty-path snapshot remains advisory; it is not this shared baseline.

CLI typechecks run `tsconfig.foundation.json`, `tsconfig.services.json`,
`tsconfig.core.json`, `tsconfig.source.json`, `tsconfig.test.json` and
`tsconfig.test-ui.json` sequentially
through that runner, with declaration-producing project references between source
partitions. The derived input owner checks exactly-once editor-root coverage
before compilation. Every partition retains strict diagnostics.
UI checks its dependency-ordered `tsconfig.foundation.json`,
`tsconfig.core.json`, `tsconfig.source.json`, then `tsconfig.test-components.json`
and `tsconfig.test-other.json`, including the root source-workspace lane. The two
test projects inherit `tsconfig.test.json` and share its explicit fixture/config
and ambient roots; each test/spec root belongs to only one group. Source partitions own their complete imported
implementation graph; recursive components must not cross project boundaries.
All retain the original strictness, aliases and ambient declarations, with
separate incremental caches. The original
`tsconfig.json` remains the shared full-coverage base so existing configs that
extend it retain their coverage. Repeated
`--project` arguments check every project even after compiler diagnostics and
return a nonzero result if any project fails; cancellation or launch failure
stops the sequence. These large app programs explicitly use `--singleThreaded`
to avoid retaining duplicate native checker state. Use the public package
`typecheck` entry point to check every partition, not only the source config.

UI editor roots exclude `src-tauri/target/**`; native build artifacts are not
TypeScript inputs. Finite membership follows existing files, and discovered
Vitest configs belong to the test programs rather than source declarations.
Pre-semantic diagnostic exit-1 runs report `partition-not-checked`: option or syntactic
errors can prevent semantic checking entirely. They preserve the previous
diagnostic baseline instead of publishing an ordinary completed count. Resolve
the reported input/configuration errors and rerun the public check.

In 0.3 development, `scripts/workspaces/deriveTypecheckProjects.mjs` derives UI
and CLI file lists at the serial compiler choke point. The public UI entry checks
foundation, core, source, component tests and other tests; CLI checks foundation,
services, core, source, Node tests and UI-dependent tests. Their package entrypoints must pass those complete
ordered project sets so preparation refreshes membership before compilation on
both the local and AUTO-selected worker paths. The largest source dependency cycle
belongs to core, its prerequisites belong to foundation, and remaining editor roots
belong to source or tests. Shared ambient declarations contribute to every partition.
Imported authored TypeScript and JSON are included in their consuming closure.
The generator checks exactly-once editor-root coverage before writing finite
projects into `.project/tmp/typecheck-declarations/projects/<package>/tsc/tsconfig.*.json`
(with the selected compiler's cache suffix). Generated route declarations and private
partition outputs share this workspace cache, so dependency generation replacement
cannot remove an admitted compilation's inputs or reference outputs. These ignored
projects extend the authored configs, preserving option paths and redirecting
references to the other finite projects. Public checking leaves tracked configs
unchanged. `node apps/ui/scripts/deriveTypecheckProjects.mjs --check` detects stale
UI projections; the CLI script at `apps/cli/scripts/deriveTypecheckProjects.mjs`
provides the same check. Pass `--write-authored` to either generator for an explicit
refresh of its tracked membership lists. Adding, moving or deleting a source file
requires no manual partition registration.
Coverage validates the editor roots selected by that invocation's derivation,
including duplicate ownership. Files created while the graph is being derived
are selected on the next invocation, so concurrent additions cannot invalidate
an already selected program by changing the later coverage scan.

Bootstrap admits source tools and UI postinstall outputs without compiling Stack's
unrelated workspace closure. Ordinary source typechecks consume other workspace
packages through their declared type exports. Finite checks select declaration
inputs in a short-lived process that exits before workspace publication or
compilation. The launcher holds the project-input lock throughout and uses the
same generated projections. The existing declaration-preparation owner
refreshes those outputs and the required dependencies under publication custody without rebuilding dependency
JavaScript; consumers release that custody before checking. Producer self imports
still resolve to source. Finite checks retain their internal declaration partitions
and cross-app private-alias project references, which check producers under their own
options. Finite checks hold the workspace's project-input lock from derivation
through the last compiler. The lock also covers partition maintenance commands.
A second invocation at the same checkout exits immediately with the holder PID,
lease elapsed time and rolling `verdicts.log` path. Use those rolling verdicts for
current HEAD. For a private verdict, use a fixed checkout on a host with no other
finite typecheck running. Separate checkouts have separate project-input locks.
Source discovery for those references still follows authored implementations.
Explicit declaration aliases retain their authored targets. Consumer strictness and
diagnostics remain intact; the compiler boundary removes foreign implementation
checks rather than filtering their output.

In 0.3 development, workspace declaration emission diagnostics are reported as
`[typecheck-declaration-failure]` with their phase, compiler status and producer
projects. They leave the overall check nonzero while the consumer still checks
its own projects and publishes its diagnostic locations. Failed emission does
not publish a current declaration cache record. Cancellation, launch failures
and preparation failures outside compiler emission still stop the batch.

Before a source compiler batch starts, the runner records an in-memory filesystem
observation of its selected project roots and authored/generated configs. Its
terminal `[typecheck-inputs]` report gives `capturedAt` and the selected paths whose
metadata changed, while preserving the compiler verdict without discarding or
retrying the run. This is an observation of a moving checkout, not a frozen source
tree. Finite membership includes its imported source closure; ordinary single
projects report their selected roots rather than every transitive import.

In 0.3 development, captured compiler output is replayed and reported after each
compiler finishes. Capture uses private temporary files, so a descendant retaining
output descriptors cannot hold the compiler verdict behind a pipe's EOF. The
foreground process owner retains cancellation, numeric exit codes and signals;
uncaptured output continues to inherit the terminal.

Source reload workers explicitly preload Stack's authored-source bootstrap before
Node links their static imports; SSH does not inherit the controller preload.
Finite runtime, web and smoke preparation share `runSourceBuildCommand`'s Node
invocation policy, including the shared cold runtime producer. These tools resolve
workspace source rather than a shared `dist` that another builder can replace
during loading. Emitted CLI/server children retain their private built graphs.
Explicit source reload dispatch skips emitted workspace prerequisites; raw Node
workers retain their existing runtime preparation.

In development 0.3, replacement server/UI smoke is part of Stack service
lifecycle and runs directly through the existing process-custody owner, outside
the validation capacity queue. It retains the same authored-source Node
invocation policy and scratch-data isolation. The reload coordinator holds no
capacity reservation; finite builders and ordinary lane validation retain their
own admission. Existing service-memory observation accounts for the smoke tree.

The development 0.3 compiler-only Gate divides the root's existing compiler owners between
`--compiler-partition=ui` and `--compiler-partition=host` in its existing compiler
and artifact jobs. Both use `--prepared-workspaces` after the shared preparation;
neither repeats the complete compiler suite. The standalone root command still
checks every owner. Validate the partitions against the measured approximately
16 GB hosted memory boundary; parsed coverage alone is not memory-fit evidence.

After that same job's current-source compiler succeeds, the Gate passes
`--prepared-declarations` to `build:prepared`. The existing CLI build consumes
the source projects' declaration outputs instead of checking the whole source
graph again, and fails if a required emitted leaf is missing. Ordinary builds,
Stack callers and publication retain their independent strict source check;
the declaration-reuse flag cannot bypass publication lifecycle checks.

Ordinary CLI builds also use one native checker. Under the existing CLI
publication lock, `apps/cli/scripts/build.mjs` reuses the source-generation path
and its compiler metadata across dev-watch builds. Each generation replaces all
copied authored inputs and removes them after use; compiler paths keep internal
aliases on captured source and external aliases on their prepared dependency
declarations. The CLI uses its directly declared Zod declaration identity while
published workspace copies retain their own runtime dependencies. Only the
incremental cache survives. Unlocked builds keep private generations. Package
dist compilation uses one checker by default and the existing package-lock-owned compiler cache
in `scripts/workspaces/buildTypeScriptPackageDist.mjs`; an explicit
`--singleThreaded false` compiler argument opts out. Content currentness and
output promotion remain owned by the existing workspace build pipeline.

Before promotion, package dist builds prune retired compiler outputs using
the current compiler build-info input inventory and TypeScript's output-path
calculation. Deleted sources lose their JavaScript, declarations and maps in
both the persistent compiler tree and published `dist`; unchanged compiler
outputs and incremental state remain reusable. Corrupt or incomplete caches
still rebuild through the existing recovery path.

## Lane naming and placement

- App integration tests: `*.integration.test.*`, `*.integration.spec.*`, `*.real.integration.test.*`.
- Core e2e slow tests: `packages/tests/suites/core-e2e/**/*.slow.e2e.test.ts`.
- Core e2e fast tests: other `packages/tests/suites/core-e2e/**/*.test.ts`.
- UI Playwright e2e: `packages/tests/suites/ui-e2e/**/*.spec.ts`.
- Agent runtime/stress suites remain under `packages/tests/suites/agents` and `packages/tests/suites/stress`.

The committed FIN Workflow regression journeys use the existing slow core-e2e
runner. The initial packet covers saved-command Start, retained Run history and
refused native Goal handoff, selected Muse Review and Check convergence, Action
and no-input Agent workspace Restore, typed Discussion/Round refusals, and
Account/Session trigger removal approval:

```sh
./apps/stack/bin/hstack-exec -- env HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1 HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT=1 HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD=1 HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD=1 pnpm --dir packages/tests run test:core:fin-journeys
```

These journeys compose the committed server/authentication/daemon testkits through
the FIN fixture, with their own SQLite database and Accounts. They do not use a
manual-QA stack or its fixtures. The FIN reload owner runs this
command after reload; running the command does not reload any stack. The nightly
Core E2E job runs the same command through the existing runner. The source-mode
flags apply before global setup, which otherwise builds shared dependencies before
the fixture starts. Keep these process-heavy journeys in the slow tier rather
than the default fast loop.

First-class model Provider coverage follows its owning layer rather than the historical Agent-runner name:

- protocol schemas, settings, migrations, selection, compatibility, and catalog merge: `packages/protocol/src/providers/**/*.test.ts`;
- daemon resolution, probing, discovery, materialization, and lifecycle: `apps/cli/src/providers/**/*.test.ts`;
- Provider UI/settings/model-picker behavior: `apps/ui/sources/providers/**/*.test.ts(x)`;
- built-in Provider facts: `packages/plugins/<providerId>/src/provider/contribution.test.ts`;
- cross-package and real-session behavior: `packages/tests/suites/core-e2e/**` and `packages/tests/suites/ui-e2e/**` with `.feat.providers.` naming where feature gating applies.

Security-sensitive tests must prove fail-closed ordering: a disabled feature, invalid endpoint, absent machine grant, incompatible Agent binding, or missing connection must refuse before secret lookup, network I/O, or process spawn.

Treat `test` and `test:unit` as fast lanes. Put Dockerized dependencies, multiprocess setups, external services, real network calls, or other heavy orchestration into integration/e2e/provider lanes.

When introducing or moving a lane/pattern, update all relevant places in the same change:

1. package-level scripts/config,
2. root `package.json` lane scripts,
3. CI workflow wiring.

## UI native Sentry regression

The Android replay regression runs against the installed Sentry Gradle project and its production dependency graph. It wedges only the OS `MediaCodec` boundary, then verifies that the real replay cache can close without waiting for the encoder and cannot persist new segment metadata after closing.

From `apps/ui/android`, run through the checkout's `hstack-exec` with a configured Android SDK and JDK:

```sh
./gradlew -I ../tools/sentry/native-contract.init.gradle :sentry_react-native:testDebugUnitTest --tests io.sentry.android.replay.ReplayEncoderContractTest
```

Use `gradlew.bat` on Windows. This extends the vendor project's existing native unit-test task; it does not install an app or replace SDK dependencies for the test. The Sentry vendor patch includes the official profiler executor supplier adaptation needed by the updated Android SDK. Its replay close contract comes from [Sentry's encoder shutdown fix](https://github.com/getsentry/sentry-java/pull/5842).

## Native development-client load

Use the existing QA server and explicitly claim the simulator, emulator and a free
Metro port. Keep other stacks and Metros with their lifecycle owners. Run these
commands from the controller checkout; the app and APK paths refer to matching
native development builds on the Mac. Rebuild native dependencies through
`hstack mobile` when they change; a JavaScript reload cannot update a native build.

Start the canonical source UI preparation and Metro in one retained terminal:

```sh
./apps/stack/bin/hstack-exec --allow-target --target=mac-host --cwd=apps/ui -- \
  env APP_ENV=development EXPO_PUBLIC_HAPPY_SERVER_URL="$QA_SERVER_URL" \
  node scripts/ensureWorkspacePackagesBuilt.mjs --expo start --dev-client \
  --host lan --port "$METRO_PORT" --scheme happier-dev
```

Development web and native requests include dynamic imports in one Metro graph
and evaluate them on demand. Lazy development chunks create separate overlapping
transitive graphs per entry; the live web trial stalled root and child requests
for several minutes. The canonical request rewrite keeps bundle, map and HMR
policy aligned. Production retains Expo's bundling mode.
Expo resolves the canonical web app entry for every development bundle, map and
HMR request, including chunk URLs retained by older tabs. Chunk responses keep
their module-only, non-executing options, so they reuse that graph without
reinstalling the runtime or running the app entry again.
Web translation payloads and Shiki grammars use registered Expo assets so their
unselected bodies stay outside the initial development response. English fallback
remains synchronous; the existing locale owner awaits the selected compiled
locale, including formatter functions, and retains its cache and explicit retry
behavior. Native translation loading keeps its synchronous adapter.
The source UI preparation child builds both asset inventories for the live or
captured UI project. Its existing Metro watcher refreshes changed inputs through
one queue and reuses unchanged producer inputs. Grammar and Plugin UI references
publish after Metro indexes their asset files. In current 0.3 development, locale
assets resolve from their canonical store on disk and pass their bytes to Metro's
transformer, including its cache hash. A non-watching CI Metro can therefore
consume a map another preparation publishes after its initial crawl.
The locale publisher keeps outgoing bundle
references for each running Metro that can still serve them. Retirement reclaims
a bundle on a later publication once Metro readers, the current map, and source
asset records and preparations have released it. Startup admission requires the
inventories and consumed files. Finite exports prepare them in the captured project before
Expo collects assets. Web translations are same-origin ES modules loaded through
native dynamic import, preserving callable formatters without string evaluation
or script Blobs. Native retains its existing compiled-asset adapter. Both
projections share the locale producer and retention owner; unselected locale
bodies remain outside the web entry bundle.
For stable native profiling, disable Fast Refresh in the React Native Dev Menu.
That pauses update application; explicit reloads remain separate.

Set `EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON` to
`{"syncPerformanceTelemetryEnabled":true}` before producing the bundle for a
phase capture. Read `ui.app.phase.*` in the existing `[sync-perf]` summaries
or the sync telemetry snapshot. Use a fresh JS launch for startup measurements.
The markers use one monotonic app clock:

- `js-start` is the app entry, `splash-hidden` is successful splash hide, and
  `rows-committed` is the first non-draft Session row layout commit.
- `session-content-painted` is the transcript owner's first paint.
- `socket-connected` is the admitted account socket. `sync-live` records a
  successful initial Session acquisition or durable feed catch-up.
- `app-background` and `app-active` record native AppState transitions.

Splash, row and content markers include Hermes allocated bytes and heap size
when available. Sampling does not request garbage collection. Use identical
instrumentation on both sides, and capture one transition per summary window
when deriving an interval from its phase timestamps.

For an iOS simulator measurement using bundled Release bytecode, run the
existing native profiling recipe against the owned simulator:

```sh
hstack mobile --prebuild --run-ios --no-metro --profiling-runtime --device="$IOS_UDID"
```

The recipe builds Release, verifies the embedded Hermes bytecode header before
installation, and launches the verified app by bundle ID. Capture the selected
source revision and bytecode version with the profiling result.

Install the matching builds without removing device data, then open the explicit
development-client URL. `IOS_APP`, `IOS_BUNDLE_ID`, `ANDROID_APK` and
`ANDROID_PACKAGE` identify those builds; `IOS_UDID` and `ANDROID_SERIAL` identify
the claimed devices. Terminate an already running iOS app by its bundle ID before
each cold-load observation.

```sh
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  xcrun simctl install "$IOS_UDID" "$IOS_APP"
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" install -r "$ANDROID_APK"
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" reverse "tcp:$METRO_PORT" "tcp:$METRO_PORT"
DEV_CLIENT_URL="happier-dev://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A${METRO_PORT}"
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  xcrun simctl openurl "$IOS_UDID" "$DEV_CLIENT_URL"
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" shell am force-stop "$ANDROID_PACKAGE"
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  adb -s "$ANDROID_SERIAL" shell am start -W -a android.intent.action.VIEW \
  -d "$DEV_CLIENT_URL" -p "$ANDROID_PACKAGE"
```

The native intent owner sends Expo's launcher URL to the app root. `/status`
confirms the listener only: observe native bundling progress and the resulting
screen. Record launch-to-Home time twice per platform, the selected QA Home and
its connection state. An onboarding screen requires the existing approved QA
account/Home restore flow before it proves an authenticated Home load. Keep
credentials and recovery material out of tool output. If a missing-file error
survives completed source synchronization while the file exists, retain that
evidence and have the owner restart only that Metro; do not clear app data or
introduce another artifact generator. Restore borrowed device Home selections,
remove only the reverse mapping added above, and stop the owned Metro afterward.

### Replay hosted Widgets and Discussion Storage on iOS

Use Argent on the Mac with a phone-sized iOS development client and a disposable QA Home. Record the loaded App source and the selected Home's identity. Use fresh encrypted QA Accounts and keep their recovery material out of captures and logs.

**Granted Widget Viewer and reopen.** On the Home, use one disposable owner and a separate recipient. Create a private Board with an authored HTML Widget. In the guest bundle, initialize `createPluginUiHostApiClient` from the Plugin SDK and enable a **Read sessions** button when the client resolves. Have the button call `executeAction('session.list', { limit: 1 })` and display either success or the returned error code. Grant the recipient Viewer access to both the Board and the Widget Artifact through normal sharing. Restore the recipient in the iPhone app and open the Board from the Boards list. The Widget should render and the button should settle with `action_disabled`, the foreign-HTML Action audience decision. Return to the Boards list, reopen the same Board, and check the same outcome. Restore the owner and check that the same button succeeds. For the Board-only case, use a separate recipient with just the Board grant and verify that the Widget reports its private definition is unavailable.

**Discussion Storage page two and reopen.** Create a Discussion with 12 distinctly named attachments using the real composer or a signed streaming Discussion upload. Confirm the create succeeded and an attachment can be read back. Open that Discussion in the iPhone app on the same Home. Use the tab menu to open **Details**, then open **Storage**. Record the first 10 names, tap **Show more**, and verify the original 10 and exactly two more distinct names are present and **Show more** disappears. Go back to Details, reopen Storage for the same Discussion, and repeat the 10-to-12 check. Compare the names on the two completed pages. Capture the first page, completed page, and reopened completed page.

**Widget frame resize.** In a real `WidgetFrame`, mount an authored guest with a button counter and a body initially 232 points high. Increment the counter once, then resize the Widget viewport to 160 points. Inspect the bounds of the iOS WebView and confirm its height changed from 232 to 160 points and the counter still reads `1`. The browser case in `WebIframeEngine.browser.real.integration.test.ts` checks guest `innerHeight` and retained document identity for the same transition.

After collecting evidence, sign out, remove the disposable fixture, and stop the Argent server and any Metro or Home processes started for the replay.

## UI native Markdown regression

The Android Markdown contract runs against the installed enriched-markdown Gradle project with Robolectric native graphics. It checks paragraph span ordering, selection and buffer ownership, nested checkbox drawing and reflow, table measurement, and that bold, italic and code keep the fonts the app loaded in paragraphs, lists and headings. Its dense-text probe reports render, view adoption, layout construction, width scanning, and measurement-store timings; timing values have no uncalibrated pass/fail threshold.

From `apps/ui/android`, run through the checkout's `hstack-exec` with a configured Android SDK and JDK:

```sh
./gradlew -I ../tools/markdown/native-contract.init.gradle :react-native-enriched-markdown:testDebugUnitTest --tests com.swmansion.enriched.markdown.MarkdownLayoutContractTest
```

Use `gradlew.bat` on Windows. The vendor patch preserves the renderer's span index through measurement and view adoption, adapting [upstream's ordered no-copy buffer change](https://github.com/software-mansion/enriched-markdown/commit/7bcab4e4ac63bac876802b1603b058e0d625d765) to the 0.5.0 measurement and table consumers. This unit lane compiles the native module without installing an app; device validation still requires a client attributed to the current source.

## UI e2e authoring

- Prefer stable React Native `testID` selectors, queried in Playwright with `getByTestId(...)`.
- Treat e2e `testID`s as API surface; update specs when renaming/removing them.
- Wait for controls to be enabled before clicking.
- Click the real submit/confirm affordance.
- Do not rely on settings-sensitive shortcuts such as Enter-to-send unless the test explicitly configures that setting.
- UI e2e artifacts live under `packages/tests/.project/logs/e2e/ui-playwright/`.
- UI e2e runtime process logs live under `.project/logs/e2e/*ui-e2e*/`.

## Guardrails

- No `.skip`, `.todo`, `.only`, or hidden conditional skips in committed tests unless an explicit opt-in external probe documents the gate.
- No debugging logs in tests.
- No duplicate test intent.
- Evidence must come from trusted runners, not fabricated/manual output.
- Prefer contract-focused assertions over copy/formatting assertions.
- CLI runtime import cycles are fail-closed: update the baseline only for known debt, and keep `pnpm run test:import-cycles` wired through the root script and `@happier-dev/cli` unit lane so CI exercises it with CLI tests.
