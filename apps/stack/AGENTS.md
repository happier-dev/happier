# Happier Stack Instructions

Package-specific instructions for `apps/stack` (`@happier-dev/stack`). These supplement the root constitution and override broader guidance where more specific.

## Ownership

`@happier-dev/stack` provides local stack/worktree/dev orchestration for the Happier monorepo.

- `scripts/*.mjs` — setup/bootstrap, run/dev/build, stacks, worktrees, service, tailscale, mobile, tools.
- Default home: `~/.happier-stack`.
- Default workspace: `~/.happier-stack/workspace`.
- Main checkout: `<workspace>/main` (stable launcher/default state).
- Dev checkout/worktrees: `<workspace>/dev`, `<workspace>/pr/**`, `<workspace>/local/**`, `<workspace>/tmp/**`.
- Stack storage: `~/.happier/stacks/<stack>/**`.

## Command discipline

Use `hstack` for stack-managed workflows:

- `hstack start` / `hstack dev`
- `hstack typecheck` / `hstack lint` / `hstack test` / `hstack build`
- `hstack stack ...`
- `hstack wt ...`
- `hstack tailscale ...` / `hstack service ...`
- `hstack tools ...` for maintained stack tools

Do not run stack-scoped commands directly inside monorepo checkouts when a stack command exists (`pnpm run dev`, `pnpm run start`, raw `expo`, raw `tsc`/`eslint`, raw `docker compose`, raw `git worktree`). If a low-level command is needed repeatedly, prefer adding or using a stack command.

## Worktrees

For 0.2 and outside contributors. Nobody makes a worktree of this shared 0.3 checkout: root `AGENTS.md`, "Multi-agent and Git safety".

- Do not develop directly in `<workspace>/main`; treat it as stable launcher state.
- Make changes in `<workspace>/dev`, `<workspace>/pr/**`, `<workspace>/local/**`, or `<workspace>/tmp/**`.
- Use `hstack wt ...` for worktree operations.
- Do not switch branches in the primary checkout.

Common commands:

```bash
hstack wt new pr/my-feature --from=upstream --use
hstack wt pr 123 --use
hstack wt use pr/123-fix-thing
hstack wt list
hstack wt status
```

## Stacks

A stack READY lists each participating daemon's loaded source; stale participants are refreshed or reported, never silently included.

`main-live` runs the shared checkout from source, open edits included, and reloads
by itself. App seats run one landed commit directly from their own checkout, without a
build (see "A seat runs one commit" below). The rest of this section is only about
**bundled** stacks.

In 0.3 development, a bundled QA source stack runs one committed revision plus only the
paths the Stack declares as its own uncommitted overlay (owner, 2026-11-14). Other lanes' uncommitted edits
never enter a QA capture. They adopt the repository producer's completed server,
daemon, SDK and Plugin UI products on their actual execution host and never
compile a replacement in the consumer stack. `buildSourceRuntimeBundle` owns
runtime production and reuse; `resolveRuntimeBuildAuthority` owns producer
identity; `apps/stack/scripts/build/source_revision.mjs` owns what a revision
(+ overlay) means. A reload selects `--rev=<sha|HEAD>`; by default it takes the
latest revision this controller's producer built, so it adopts without building, or the
nearest version that has its generated files when that one lacks them. For a commit you name,
a start and an App Seat only say so in one line.
`--overlay=<paths>` (or the Stack env `HAPPIER_STACK_SOURCE_OVERLAY`) layers this
Stack's declared files on HEAD (or on `--rev`); that build is keyed by revision
plus overlay digest and never becomes the latest built revision. The rolling
producer follows HEAD: commits and dependency refreshes trigger it, other lanes'
edits do not, and its coordinator coalesces to the newest HEAD. Mirrors have no
Git metadata, so the controller ships a revision description to each execution
host. An unbuilt revision is built once by the producer under its existing lock,
and a capture whose consumed bytes equal the revision's is adopted instead.
`--source-after=<ISO timestamp>` remains accepted as an extra capture-time
boundary. The reload log names the selected revision and PREPARED prints each
component's `rev`; check it before attributing a loaded fix. A producer failure retains the incumbent and reports the reason and
recovery action; it never falls back to a consumer compiler. Functional and visual QA uses borrowed shared Expo
(`?happier_hmr=0`), never its own `--ui=export` or full install. Never compress
or delete session or agent logs.
Registered built-runtime publication remains supported.

Do not create a dedicated stack merely because testing or QA involves stack services. When a human explicitly requests a dedicated, isolated, stable, controlled, snapshot-backed, or manual-restart QA stack, invoke `.agents/skills/happier-controlled-stack-qa`; that skill owns creation, session-wide reuse of one remembered stack, runtime selection, reload boundaries, borrowed Expo, and teardown. Additional or replacement stacks require an explicit human request.

Launch disposable QA beds from the controller checkout. Use the lane name as
the owner and a fresh label per launch. `start` runs the controller's
`refs/p03/generated-current` source (`origin/v0.3` when that ref is missing). It returns routed HTTPS origins for Home and App and the source SHA.

```bash
bash apps/stack/scripts/qa/app-seat.sh start --owner=<lane> <label>
bash apps/stack/scripts/qa/app-seat.sh list --owner=<lane>
bash apps/stack/scripts/qa/app-seat.sh stop --owner=<lane> <label>
```

Placement probes native Linux workers in the `commandExecution` routing pool
for user systemd, cgroup v2, and Tailscale Serve access. A placement or launch
pinned to a worker outside that pool reports `HSTACK_SEAT_ROUTING_EXCLUDED`.
List, stop, and port reclaim can still reach registered workers after routing
excludes them. The room required for a new seat is based on the
highest measured cgroup memory peak for its mode across the workers. Home
with `--with-ui` uses the paired Home and App
measurement. Use `placement --only=home` or `placement --only=app` to check a
standalone seat. The default checks a pair. Placement requires live host
`MemAvailable` to cover the seat peak plus 10 GB of emergency headroom.
Before selection, the worker disk budget checks the seat's
measured installed footprint against the target's disk floor. If every worker refuses, the launcher exits
with the reasons. One seat starts on a worker at a time: a start holds that worker's turn until its Home or App
answers, and the next start there reads the worker's memory again after the wait, so it sees what the seat before
really uses. `start --queue-first` is accepted and has no effect.
Placement tries eligible dedicated workers before the controller host. Among dedicated workers it
prefers load below one per CPU, then ranks by room. Use
`--target=<target>` to pin a seat to an eligible worker or restrict listing and
stopping to that worker. Use `start --only=home` for a standalone Home, with `--app=<origin>`
when pairing it with an existing App. Use `start --only=app --home=<origin>` for a
standalone App paired with an existing Home. Pass `--home-env=HAPPIER_FEATURE_NAME=VALUE`
for each lane fixture setting. Add `--home-env=HAPPIER_DEV_GUEST_CLI_EXPORT=1` to offer
guest packages from a Home seat. The Home starts first and its log reports when
the archive is ready. Paired beds start one Stack on one worker and use
its Tailscale Serve ingress for both routes. Each advertises the other's HTTPS origin.

For an unpublished revision use `home|app --owner=<lane> <label> <full-commit-sha> <peer-origin>`.
The worker's Git store accepts Git bundles for those controller-local revisions.
The explicit `app` recipe starts
the usual web Stack with `--no-server --no-daemon` and verify the HTTPS bundle
against the peer origin and optional witness. A linked App dependency tree may
still be usable after a postinstall error. The launcher reports that error
alongside the result of the served-bundle check. Each label owns its own service and route.

The worker runs disposable seat installers, Metro and Home server units
in `happier-qa.slice`. Host infrastructure owns the slice's crash protection.
List reports the lane's seats, HTTPS origins, and time since the most recent
Home server or Metro journal entry, or `unknown` when neither has an entry.
Use journal age as a review cue and verify ownership before deciding to stop a seat.
Stop finds the lane's label across the default
workers and requires `--target` if a label is ambiguous or a worker is unreachable.
Stop checks the recorded lane and looks for live consumers on the seat's worker.
`HSTACK_SEAT_IN_USE` names the PID and available unit of an outside process using
the checkout, a linked runtime bundle, or a published origin. The seat stays
running on refusal. A seat unit counts as a peer consumer while it uses the
origin recorded at its launch. Retry stop after the consumer exits.
Stop removes the seat's own routes and units, releases its Stack port
reservation even after the checkout is gone, and removes its disposable Git
worktree. It keeps the install log and Stack storage, except what the next start makes again (`cache`, `expo-dev`). Use `stop --keep-checkout`
to pause a seat: it keeps its checkout and addresses, and `refresh` starts it again. For a stopped checkout that predates
lifecycle locking, use `stop --retire-legacy` with the recorded owner. The worker
requires all three seat units to have exited and refuses on a live process
reference or incomplete pathname census. The census inspects the remaining
threads of a zombie leader. A holder or inconclusive task is identified by PID
and unit.
A seat runs one commit directly from its own checkout, which nobody edits. After a landing, run
`app-seat.sh refresh --owner=<lane> --target=<target> [--revision=<full-commit>] <label>`.
It defaults to `refs/p03/generated-current`; an explicit commit must be published. The checkout moves
in place and the Home restarts if it loads a changed file. The App follows its files. Plugin pages are built
from that commit before refresh ends; one that doesn't build fails it with its name and cause. Running
test computers go on; restart yours with `hstack stack daemon app-seat-<label> restart --identity=<identity>`
when it should run the new code. A second refresh waits for the first and takes the newest commit. Data, addresses, sign-ins and Sessions stay. If the new Home
doesn't start, refresh says why. A seat whose service is down starts again with its
data and addresses. A change to the Stack's own scripts loads after `stop --keep-checkout` or such a start.
On the returned target,
use `journalctl --user -u app-seat-<label>-metro.service -n 100 --no-pager` for App
or the corresponding `app-seat-<label>-server.service` for Home. Existing seats
launched before owner metadata was recorded still need their lane to verify
the original unit and HTTPS route before stopping it.

For an audited stale ingress, use `app-seat.sh reclaim-ports --target=NAME PORT...`.
The worker locks each pair and verifies the exact App Seat Serve route, an empty
backend, and the absence of an unstopped seat claim. An audited old Stack with
no seat record can release its matching pin with `--orphan-stack=LABEL` and one
port. The worker checks that the Stack has no seat record or active seat units.

If the SSH connection is lost during a start, the worker stops what it started.
The install passes the worker's pnpm store explicitly. The running seat
stays in the QA slice.

If Home is starting independently, set the Stack's existing
`HAPPIER_STACK_SERVER_READY_TIMEOUT_MS` to the remaining QA window. The
App bundle check resolves as soon as the App is served. Stack still exits at
its deadline if Home never becomes ready.

When a human has already authorized or named a stack, use that exact stack for the session rather than creating a replacement because its identity was forgotten.

Each QA stack owns all of its fixture daemons, including a recipient Account's Machine daemon. One stack reload refreshes every fixture identity and its daemon against that stack's current endpoints before QA resumes, so QA never depends on another lane's stack lifecycle.

After signing a disposable identity in to the seat's Home, run
`hstack stack daemon app-seat-<label> start --identity=<identity>` on the
selected worker with the seat's Stack storage. This uses the managed source
runtime, which prepares bundled Plugin UI manifests at the daemon's plugin
roots. A raw `apps/cli/src/index.ts` daemon bypasses that preparation and can
declare `generated_react_native_artifact_missing` for Session surfaces even
when the App seat's Metro bundle contains the corresponding artifacts. Stop
the fixture through the same Stack command with `stop` when QA is done.

A new Home seat has no owner, so only owners and admins can do governed work
such as creating a Team. To make a signed-up Account the owner, run
`hstack stack home app-seat-<label> claim-owner --account=<accountId>` on the
selected worker with the seat's Stack storage
(`HAPPIER_STACK_STORAGE_DIR=<target home>/stack-state`). It runs the server's
own `--claim-home-owner` command on the seat's selected server runtime and
database while the Home keeps serving. It prints the server's JSON result and
exits nonzero unless `result.status` is `claimed`. It refuses if the Home
already has an active owner. `print-claim-code` mints the one-time code for
claiming from the app instead.

Prefer stack env files and `hstack stack env ...` over hand-editing `env.local`.

Keep the default `main` stack stable and do not commandeer a human-owned development stack or another agent's mutable QA stack.
- Only the named lifecycle owner starts, restarts or stops a shared QA Stack. Batch reloads at quiet points with that owner. A QA lane may reload its own fixture daemon when authorized. Confirm the newly loaded build before you go on with checks against it.

## Repo-local development database reconciliation

- Source captures admit only migration folders whose complete bytes match the controller's HEAD. The controller carries the selection in `apps/server/committed-migrations.capture.json` through the existing mirror; workers consume it without querying Git. Untracked and modified folders are excluded with `HSTACK_MIGRATION_UNCOMMITTED_EXCLUDED`, without failing startup. Retained-runtime preflight uses the same capture owner. Commit final migrations before expecting repo-dev to deploy them. A direct Home (main-live) refuses to start or reload while `apps/server/prisma/schema.prisma` has edits that are not landed; a running one stays.
- The deterministic `repo-<checkout>-<id>` stack resolved from the current checkout is its repo-local development stack. Resolve it from current stack metadata and verify its `repo.dir` matches the current checkout; never guess from a similar stack name or mutate every stack that references the checkout.
- Its managed database contains retained development data and is not disposable. Never delete, reset, recreate, replace, truncate, clean, or discard it to fix migration drift.
- If an applied migration was edited anyway, reconciliation under this procedure belongs to the same task, including canonical migration deployment. No separate confirmation or backup/snapshot/clone is required for this one target.
- If its writers are running, quiesce only stack-owned processes through `hstack`, record whether the stack was running, reconcile, and restore the prior running state. Never kill by port or stop another stack.
- Locate the live database from the stack's current runtime placement (`dev-targets.json` `runtimePlacement.server`, then that target's stack-state `server-light` data dir), not from the local default path; a placed server uses the target's database, and other copies are not authoritative.
- Reconcile to the canonical schema, never to the ledger alone:
  1. Build a scratch database by running the canonical deploy (`migrate:sqlite:deploy` with a temporary `HAPPIER_SERVER_LIGHT_DATA_DIR`) from the current migration set.
  2. Compare scratch and live semantically: tables, columns (type, nullability, default), foreign keys, indexes, CHECK constraints and triggers. Text differences in stored SQL alone are not drift. Tables created at runtime rather than by migrations are not drift.
  3. Apply the exact delta in one transaction. SQLite constraint or type changes need a table rebuild that copies rows and asserts row counts. Any data conversion (a renamed or retyped column holding data) is defined by the migration's editing owner; never invent one.
  4. Update only the affected ledger rows, inside the same transaction, after the schema matches.
- Before handoff, run the canonical deploy twice, verify every current migration checksum against the ledger, rerun the semantic comparison (it must be clean), and run provider integrity/foreign-key checks. A later migration edit invalidates that evidence and makes the later editor responsible for reconciliation again.
- Fail closed for ambiguous identity, `main`, shared, staging, production, external, another checkout's/named QA stack, or otherwise user-owned databases; their normal approval and backup requirements remain in force.
- Non-additive migrations are normal in 0.3 development. A migration that is in the source but missing in the shared development database makes consumer Stacks refuse to start (`ESHAREDDBMIGRATIONSMISSING`). Schema columns captured before they are landed can break the running server with missing-column errors. Apply additive migrations with the canonical deploy command; apply non-additive ones at the next restart of the development Stack through the existing migrate path.

## Safety invariants

Preserve these unless the task explicitly redesigns stack behavior:

- Never kill by port in stack mode.
- Stack stop/restart kills only stack-owned processes recorded in runtime state or stack markers.
- Non-main stacks pick ports at start time; runtime ports are recorded in `stack.runtime.json`.
- `--restart` should reuse previous runtime ports or fail closed if occupied.
- Watcher restarts must be stack-owned and PID-verified.
- Do not auto-enable/repoint Tailscale Serve for non-main stacks by default.
- Multiple daemons are expected across stacks; never fix stack issues by killing all daemons.

## Auth and secrets

- Configure a seed stack once, commonly `dev-auth`.
- New stacks can reuse auth with `hstack stack auth <name> copy-from dev-auth`.
- If the seed is unknown, fall back to copying from `main` only when appropriate for the local setup.

## Testing

- Keep stack tests on native `node --test`; do not migrate stack tests to Vitest or Playwright.
- Unit tests use `*.test.mjs`.
- Integration tests use `*.integration.test.mjs` and remain serial.
- Real integration tests use `*.real.integration.test.mjs`, remain serial, and require `HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS=1`.
- Canonical runner/discovery helpers live under `scripts/utils/test/**`.
- Canonical stack-local testkit primitives live under `scripts/testkit/core/**`.
- Prefer existing helpers over ad hoc tempdir/env/spawn wrappers.

Validation lanes:

```bash
pnpm --dir apps/stack run test:unit
pnpm --dir apps/stack run test:integration
```

Install the exact root pnpm pin with `node scripts/ci/setup-pnpm.mjs` from the repository root if pnpm is not available. Corepack is not required.

## Commit messages

Use Conventional Commits as defined in the root `AGENTS.md` under **Multi-agent and Git safety**.
