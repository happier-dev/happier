# hstack (Happier Stack)

Run [**Happier**](https://cloud.happier.dev) locally and access it remotely and securely (using Tailscale).

## What is Happier?

Happier is an UI/CLI stack (server + web UI + CLI + daemon) who let you monitor and interact with Claude Code, Codex and Gemini sessions from your mobile, from a web UI and/or from a desktop app.

## What is hstack?

hstack is a guided installer + local orchestration CLI for Happier.

If you only want to **use Happier** and self-host it on your computer, start with the **Self-host** section below.
If you want to **develop Happier** (worktrees, multiple stacks, upstream PR workflows), see the **Development** section further down.

## Self-host Happier (install + run)

### Quickstart

```bash
curl -fsSL https://happier.dev/install | bash
happier relay host install
```

Legacy hstack wrapper (optional):

```bash
hstack self-host install
```

Follow the guided instructions to install Happier and launch it.

### Daily use

#### Configure provider API keys for the daemon

If you want the daemon to have access to provider API keys (for example OpenAI), you can set them so they are automatically loaded when the daemon starts:

```bash
hstack env set OPENAI_API_KEY=sk-...
```

Then restart so the daemon picks up the new environment:

```bash
hstack start --restart
```

### Start Happier

Starts the local server, CLI daemon, and serves the pre-built UI.

```bash
hstack start
```

### Authentication

On a **fresh machine**, the daemon needs to authenticate once before it can register a “machine”.

```bash
hstack auth login
```

By default (in a TTY), `hstack auth login` is **local-first**: it guides you through authenticating against your **local stack UI**
instead of the hosted Happier web app. Advanced targeting:

```bash
hstack auth login --webapp=auto|stack|expo|public|hosted
hstack auth login --webapp-url=http://localhost:8081
hstack auth login --start-if-needed
```

If you want a quick diagnosis:

```bash
hstack auth status
```

### Enable Tailscale Serve (recommended for mobile/remote)

```bash
hstack tailscale enable
hstack tailscale url
```

### Mobile access

Make sure Tailscale is [installed and running](https://tailscale.com/kb/1347/installation) on your 
phone, then either:

- Open the URL from `hstack tailscale url` on your phone and “Add to Home Screen”, or
- [Download the Happier mobile app]
([https://cloud.happier.dev](https://cloud.happier.dev)) and [configure it to use
your local server](docs/remote-access.md).

Details (secure context, phone instructions, automation knobs): `[docs/remote-access.md](docs/remote-access.md)`.

## Development (worktrees, stacks, contributor workflows)

In 0.3 development source, `hstack dev` automatically refreshes stale dependencies
at startup and when install inputs change in watch mode. Local validation and
worker bootstrap use the same dependency owner. Refresh runs
`pnpm install --frozen-lockfile` in place under an exclusive writer-only lock,
then repairs mandatory UI postinstall outputs. Worker installs also prepare
Prisma clients for every role; local flows prepare them when the consuming
component needs them. Starting commands wait
for an install already running; running jobs and pending starts do not delay a
writer. A job that imports during installation can fail loudly and need a rerun.

A successful refresh prints running Stack names and records
`stacksNeedingRestart` in dependency readiness; restart listed Stacks at their
owner's next boundary. Development Expo restarts through its own reload owner
after successful dependency writes, including same-identity output repairs or
forced installs. Failed attempts do not trigger that restart. Refresh neither
refuses installation because of another Stack's Expo nor kills that process.

An install failure reports the pnpm cause and leaves the readiness marker
unchanged. Frozen validation errors for inconsistent lockfile importers or patch
configuration preserve the existing tree; later linking or lifecycle failures
may already have changed files. Correct the cause and rerun preparation. The
refresh owner never deletes or renames `node_modules`.

`HAPPIER_STACK_SKIP_REFRESH_DEPS=1` and
`HAPPIER_STACK_DISABLE_REFRESH_DEPS=1` suppress identity-triggered refresh of an
existing tree. They do not disable component-output repair, which can reinstall
dependencies after a postinstall failure. Source-test and typecheck preparation
still require ready dependencies and fail if they are stale.

In 0.3 development source, AUTO retries another worker when flagged preparation
finds stale or unadmitted dependencies before the payload starts. A worker with
an active canonical refresh remains eligible for the existing wait when no ready
peer can run the command. Explicit pins stay on their worker. If the pool cannot
provide ready dependencies, the command reports `HAPPIER_DEPENDENCIES_NEED_REFRESH`;
retry through the owning dependency preparation entry point. Reselection does
not refresh worker installations.

AUTO reports each excluded candidate with
`HSTACK_PLACEMENT_EXCLUDED target=<name> reason=<code> class=<class>` in current
0.3 development source. This includes targets outside the configured command
pool and workers excluded by command, synchronization, admission, disk or memory
checks, including cached refusals. A healthy worker that loses the load ranking
remains eligible and is not reported as excluded. Live same-project typecheck
placement remains advisory; completed checks leave no placement preference.

In 0.3 development source, noninteractive commands from the shared primary
checkout on a Linux controller coalesce before worker selection. Later calls
with the same checkout, working directory, command arguments and command-policy
environment share one queued follower while a run is active. It starts
after the current run completes and performs normal source and dependency
admission then, so later callers receive a fresh execution's result. Callers
sharing a follower receive stdout/stderr from the beginning and the same exit
status. This applies to ordinary commands and whole-package typechecks alike.
Cancelling a caller detaches it; the last caller cancels that shared dispatch.
Completed results are not cached. Explicit environment options participate in
identity without appearing in diagnostic identifiers. Sibling-checkout,
interactive and runtime-control commands keep their existing lifetimes;
native macOS and Windows dispatch behavior is unchanged.

Commands that synchronize source require `mutagen` on the controller's PATH.
Current 0.3 development reports a missing controller executable with exit 127
before probing or publishing a worker placement. Restoring that PATH allows the
same healthy worker observations to be used; a controller setup failure does
not mark the workers unavailable.

For commands declaring Bun as a compiler tool, POSIX worker preflight checks the
PATH Bun (or the explicitly invoked Bun executable) against the requested
checkout's `apps/stack/scripts/provision/.bun-version`. Missing or mismatched
compilers report `reason=bun-pin` before bootstrap or payload dispatch; AUTO
selects an eligible peer, while an explicit target reports the refusal. Ordinary
Bun commands and checkouts without that pin do not acquire this compile check.
On existing Ubuntu workers, run the canonical provisioner with `--profile=bun`
to reconcile only the pinned compiler; elevated installation requires the host
owner's privileges.

Worker prerequisites, requested runtime capabilities and host load share one
SSH observation in current 0.3 development. AUTO calls with the same command
requirements reuse a completed observation for the existing load-probe TTL;
explicit targets and eligible pinned-compiler requests observe afresh. Admission,
synchronization and pre-session SSH refusals retain their separate configured
unavailable-probe TTL. Older positive cache records without prerequisite identity
refresh through this owner.

Daemon runtime builds also check the module-selected Go
installation's `GOROOT` for readable, nonempty regular `LICENSE` and `PATENTS`
files before placement. Missing or incomplete evidence reports
`reason=go-toolchain`; an explicit remote target refuses before its payload.
Go evidence is checked afresh so a repaired installation can rejoin selection.
The probe runs in `packages/plugins/cliproxyapi/managed-runtime`, matching the
notices owner rather than inspecting a potentially different repo-root Go.
Web/server-only builds add no Go requirement. Ordinary commands and package-wide
`--required-tools=go` prerequisites retain the executable check only; they do not
require runtime notice evidence. Custom runtime builders must use the canonical
component-aware runtime placement entry. The build's notices owner still validates the
binary's exact Go version and third-party notice contents.

AUTO candidate connects use seven seconds per each of the existing two SSH
connection attempts, derived from the canonical 15-second probe-sharing window.
This placement-only allowance does not follow longer configured cache reuse.
Exact-target observations, dispatch and cancellation use the worker's configured
SSH connect and keepalive budgets.

In current 0.3 development, AUTO ranks CPU load and live controller dispatches
per probed core, including when it reuses a cached load sample. Linux controllers
serialize choosing a worker with publishing its existing active dispatch record,
then release that decision lock before synchronization or worker admission.
Zero memory headroom stays behind positive headroom within the same placement
priority without a large numeric penalty hiding recent dispatches.
Linux remote placement (AUTO and explicit target pins) rejects a request above
the broker's observed achievable memory before preparation. Retry a refused
pin after memory recovers or choose another worker. Admitted residents count
toward achievable memory, so ordinary reservation pressure can still queue.

In current 0.3 development, Linux tool concurrency hints share cores among
native admitted jobs; queued requests do not consume that share. Authenticated
descendants reuse their containing job's share. Darwin retains its existing
dispatch-reservation share. Explicit worker flags and environment budgets keep
their existing precedence; see [test worker budgets](../../docs/testing.md#test-worker-budgets)
for the formula and Vitest policy.

In current 0.3 development, one Linux host broker admits fitting requests from
oldest to newest, using the command policy's measured memory floors. Waiting
clients block on pathname Unix sockets inside the host's numeric-UID-named,
UID-owned, mode `0700` admission directory. Shell and JavaScript share the native
root derivation; the client rejects foreign or group/other-accessible roots
before connecting, without changing their permissions. Filesystem permissions
isolate other host users. A startup-only kernel lock serializes replacement of
a crash-stale broker socket. During cutover the broker retains the historical
lock when its account owns the legacy directory. An account whose legacy
directory belongs to another UID uses the lock under its own broker root.
Late old launchers for the legacy directory owner wait for cancellation and
rerun through the broker. Already-admitted old jobs finish normally. Admission decisions
acquire neither lock. The broker samples resources on
admission and release events; placement reads its last sample. There are no waiter-file scans,
periodic capacity retries or cumulative backfill allowances.
FIFO admission covers the oldest memory waiter's minimum supported floor before offering spare memory to younger work.

Filesystem leases remain with the command's client process. A capacity offer
allows one nonblocking attempt through the canonical workspace and dependency
resource owners. Busy attempts release all partial leases and wait for the
broker's shared resource-release observation. Disk admission uses the existing
worker disk budget. Only a measured floor exceeding physical RAM is impossible
capacity; temporary memory pressure stays eligible to wait. Physical shortage retains `HSTACK_ADMISSION_CAPACITY`,
allowing AUTO to try another worker before the payload starts; placement failure
retains `HSTACK_ADMISSION_CAPACITY:placement` and exit 75.

An admitted client retains a kernel-lived slot socket and its leases until the
payload finishes. Broker restart reconstructs those slots before admitting new
work; admitted payloads continue, while queued clients reconnect with their
original arrival timestamp for queue order and head reservations. Clients without
a timestamp retain connection order. The queue is not persisted, and a reconnect
alone does not re-run host placement. Nested children inherit their containing slot and its floor.
Declare the composed workload's capacity and resources at the parent: an
insufficient containing floor returns `HSTACK_NESTED_ADMISSION_CAPACITY`.
An admitted nested publisher may wait through the canonical resource owner when
it holds no inherited publication lease. A publisher retaining another such
lease returns `HSTACK_WORKSPACE_ADMISSION_ORDER`. Neither joins a second capacity
queue; these resource waits never sample host capacity.

Native macOS retains standalone workspace resource custody and direct execution.
Windows retains its existing standalone process adapter; neither native platform
uses the Linux broker.

If you want to **develop Happier** (worktrees, multiple stacks, upstream PR workflows), you can install hstack for development with:

### Setup (guided)

```bash
npx --yes -p @happier-dev/stack hstack setup-from-source --profile=dev
```

During setup, you’ll be guided through:

- where to store your **workspace** (the folder that will contain `main/`, `dev/`, `pr/`, `local/`, `tmp/`)
- bootstrapping/cloning the Happier monorepo
- **recommended**: setting up a dedicated `dev-auth` seed stack (authenticate once, then new stacks can reuse it)
- **recommended**: creating a dedicated dev stack (keep `main` stable)
- optional: installing the iOS dev-client app (for phone testing)

Manual shortcuts (if you want to do it yourself):

```bash
# Create the dev-auth seed stack (recommended) and do the guided login now:
hstack auth seed

# Create a dev stack and pin it to the dev checkout:
hstack stack new dev
hstack stack wt dev -- use dev
```

You can also set it non-interactively:

```bash
npx --yes -p @happier-dev/stack hstack setup-from-source --profile=dev --workspace-dir=~/Documents/Development/happier
```

### Why this exists

- **Automated setup (from source)**: `hstack setup-from-source` + `hstack start` gets the whole stack up and running.
- **No hosted dependency**: run the full stack on your own computer.
- **Lower latency**: localhost/LAN is typically much faster than remote hosted servers.
- **Custom forks**: easily use forks while still contributing upstream to `happier-dev/happier`.
- **Worktrees**: clean upstream PR branches without mixing fork-only patches.
- **Stacks**: run multiple isolated instances in parallel (ports + dirs + repo pinning).
- **Remote access**: `hstack tailscale ...` helps you get an HTTPS URL for mobile/remote devices.

### How hstack wires “local” URLs

There are two “URLs” to understand:

- **Internal URL**: used by local processes on this machine (server/daemon/CLI)
  - typically `http://127.0.0.1:<port>`
- **Public URL**: used by other devices (phone/laptop) and embedded links/QR codes
  - recommended: `https://<machine>.<tailnet>.ts.net` via Tailscale Serve

Diagram:

```text
             other device (phone/laptop)
                   |
                   |  HTTPS (secure context)
                   v
        https://<machine>.<tailnet>.ts.net
                   |
                   | (tailscale serve)
                   v
           local machine (this repo)
     +--------------------------------+
     | happier-server-light OR         |
     | happier-server (via UI gateway) |
     |  - listens on :PORT            |
     |  - serves UI at /              |
     +--------------------------------+
                   ^
                   | internal loopback
                   |
            http://127.0.0.1:<port>
               (daemon / CLI)
```

More details + automation: `[docs/remote-access.md](docs/remote-access.md)`.

### How it’s organized

- **Scripts**: `scripts/*.mjs` (bootstrap/dev/start/build/stacks/worktrees/service/tailscale/mobile)
- **Stable checkout**: `<workspace>/main` (the monorepo clone; treated as read-only)
- **Dev checkout**: `<workspace>/dev` (created by `hstack setup-from-source --profile=dev`)
- **Worktrees**:
  - PRs: `<workspace>/pr/...`
  - locals: `<workspace>/local/<owner>/...`
  - tmp: `<workspace>/tmp/<owner>/...`
- **CWD-scoped commands**: if you run `hstack test/typecheck/lint` from inside `apps/ui` / `apps/cli` / `apps/server` and omit a target, hstack infers the “service” automatically; `hstack build/dev/start` also prefer the checkout you’re currently inside.

### Quickstarts (feature-focused)

#### Remote access (Tailscale Serve)

```bash
hstack tailscale enable
hstack tailscale url
```

Details: `[docs/remote-access.md](docs/remote-access.md)`.

#### Worktrees + forks (clean upstream PRs)

Create a clean local worktree:

```bash
hstack wt new my-feature --use
hstack wt push active --remote=origin
```

Test an upstream PR locally:

```bash
hstack wt pr https://github.com/happier-dev/happier/pull/123 --use
hstack wt pr 123 --update --stash
```

##### Developer quickstart: create a PR stack (isolated ports/dirs; idempotent updates)

This creates (or reuses) a named stack, checks out the monorepo PR worktree, optionally seeds auth, and starts the stack.
Re-run with `--reuse` to update the existing worktrees when the PR changes.

```bash
  hstack stack pr pr123 \
  --repo=https://github.com/happier-dev/happier/pull/123 \
  --seed-auth --copy-auth-from=dev-auth --link-auth \
  --dev
```

Optional: enable Expo dev-client for mobile reviewers (reuses the same Expo dev server; no second Metro process):

```bash
hstack stack pr pr123 --repo=123 --dev --mobile
```

Optional: run it in a self-contained sandbox folder (delete it to uninstall completely):

```bash
SANDBOX="$(mktemp -d /tmp/hstack-sandbox.XXXXXX)"
hstack --sandbox-dir "$SANDBOX" stack pr pr123 --repo=123 --dev
rm -rf "$SANDBOX"
```

Update when the PR changes:

- Re-run with `--reuse` to fast-forward worktrees when possible.
- If the PR was force-pushed, add `--force`.

```bash
hstack stack pr pr123 --repo=123 --reuse
hstack stack pr pr123 --repo=123 --reuse --force
```

##### Maintainer quickstart: one-shot “install + run PR stack” (idempotent)

This is the maintainer-friendly entrypoint. It is safe to re-run and will keep the PR stack wiring intact.

```bash
npx --yes -p @happier-dev/stack hstack tools setup-pr \
  --repo=https://github.com/happier-dev/happier/pull/123 \
  --dev
```

Optional: enable Expo dev-client for mobile reviewers (works with both default `--dev` and `--start`):

```bash
npx --yes -p @happier-dev/stack hstack tools setup-pr --repo=123 --dev --mobile
```

Optional: run it in a sandbox folder (auto-cleaned).

Note: `review-pr` uses a persistent sandbox workspace cache by default to speed up repeat runs (default: `~/.happier-stack/cache/sandbox/workspace`). Add `--no-workspace-cache` for a fully self-contained sandbox, or `--workspace-cache-dir=...` to customize the location.

```bash
SANDBOX="$(mktemp -d /tmp/hstack-review-pr.XXXXXX)"
npx --yes -p @happier-dev/stack hstack tools review-pr --repo=123 --dev --sandbox-dir "$SANDBOX"
rm -rf "$SANDBOX"
```

Short form (PR numbers):

```bash
npx --yes -p @happier-dev/stack hstack tools setup-pr --repo=123 --dev
```

Override stack name (optional):

```bash
npx --yes -p @happier-dev/stack hstack tools setup-pr --name=pr123 --repo=123 --dev
```

Update when the PR changes:

- Re-run the same command to fast-forward the PR worktrees.
- If the PR was force-pushed, add `--force`.

```bash
npx --yes -p @happier-dev/stack hstack tools setup-pr --repo=123 --dev
npx --yes -p @happier-dev/stack hstack tools setup-pr --repo=123 --dev --force
```

Details: `[docs/worktrees-and-forks.md](docs/worktrees-and-forks.md)`.

#### Server flavor (server-light vs full server)

- Use `happier-server-light` for a light local stack (no Redis, no Postgres, no Docker), and UI serving via server-light.
- Use `happier-server` when you need a more production-like server (Postgres + Redis + S3-compatible storage) or want to develop server changes for upstream.
  - hstack can **manage the required infra automatically per stack** (via Docker Compose) and runs a **UI gateway** so you still get a single `https://...ts.net` URL that serves the UI + proxies API/websockets/files.

Switch globally:

```bash
hstack srv status
hstack srv use --interactive
```

Switch per-stack:

```bash
hstack stack srv exp1 -- use --interactive
```

Details: `[docs/server-flavors.md](docs/server-flavors.md)`.

#### Stacks (multiple isolated instances)

```bash
hstack stack new exp1 --interactive
hstack stack dev exp1
```

Point a stack at a PR worktree:

```bash
hstack wt pr 123 --use
hstack stack wt exp1 -- use pr/123-fix-thing
hstack stack dev exp1
```

Details: `[docs/stacks.md](docs/stacks.md)`.

#### Dev stacks: browser origin isolation (IMPORTANT)

Non-main stacks use a stack-specific localhost hostname (no `/etc/hosts` changes required):

- `http://happier-<stack>.localhost:<uiPort>` (default; set `HAPPIER_STACK_LOCALHOST_SUBDOMAIN_PREFIX=happy` for legacy)

This avoids browser auth/session collisions between stacks (separate origin per stack).

#### Menu bar (SwiftBar)

```bash
hstack menubar install
hstack menubar open
```

Details: `[docs/menubar.md](docs/menubar.md)`.

#### Mobile iOS dev (optional)

```bash
# Install the shared hstack dev-client app on your iPhone:
hstack mobile-dev-client --install

# Install an isolated per-stack app (Release config, unique bundle id + scheme):
hstack stack mobile:install <stack> --name="Happier (<stack>)"
```

Details: `[docs/mobile-ios.md](docs/mobile-ios.md)`.

#### Reviewing PRs in an isolated sandbox

- **Unique hostname per run (default)**: `hstack tools review-pr` generates a unique stack name by default, which results in a unique `happier-<stack>.localhost` hostname. This prevents browser storage collisions when the sandbox is deleted between runs.
- **Reuse an existing sandbox**: if a previous run preserved a sandbox (e.g. `--keep-sandbox` or a failure in verbose mode), re-running `hstack tools review-pr` offers an interactive choice to reuse it (keeping the same hostname + on-disk auth), or create a fresh sandbox.

#### Tauri desktop app (optional)

```bash
hstack build --tauri
```

Details: `[docs/tauri.md](docs/tauri.md)`.

### Commands (high-signal)

- **Setup**:
  - `hstack setup-from-source` (guided; selfhost or dev)
  - (deprecated alias) `hstack setup`
  - (advanced) `hstack init` (plumbing: shims/runtime/pointer env)
  - (advanced) `hstack bootstrap --interactive` (workspace bootstrap wizard)
- **Run**:
  - `hstack start` (production-like; serves built UI via server-light)
  - `hstack dev` (dev; Expo dev server for UI, optional dev-client via `--mobile`)
- **Server flavor**:
  - `hstack srv status`
  - `hstack srv use --interactive`
- **Worktrees**:
  - `hstack wt use --interactive`
  - `hstack wt pr <pr-url|number> --use [--update] [--stash] [--force]`
  - `hstack wt sync-all`
  - `hstack wt update-all --dry-run` / `hstack wt update-all --stash`
- **Stacks**:
  - `hstack stack new --interactive`
  - `hstack stack dev <name>` / `hstack stack start <name>`
  - `hstack stack edit <name> --interactive`
  - `hstack stack wt <name> -- use --interactive`
  - `hstack stack happier <name> -- <happier-cli args...>`
- **Tools (maintainer / automation)**:
  - `hstack tools setup-pr --repo=<pr-url|number> [--dev|--start]`
  - `hstack tools review-pr --repo=<pr-url|number> [--dev|--start]`
  - `hstack tools review` (local diff review)
  - `hstack tools import` (split repos → monorepo porting helpers)
- **Menu bar (SwiftBar)**:
  - `hstack menubar install`

### Docs (deep dives)

- **Remote access (Tailscale + phone)**: `[docs/remote-access.md](docs/remote-access.md)`
- **Server flavors (server-light vs server)**: `[docs/server-flavors.md](docs/server-flavors.md)`
- **Worktrees + forks workflow**: `[docs/worktrees-and-forks.md](docs/worktrees-and-forks.md)`
- **Stacks (multiple instances)**: `[docs/stacks.md](docs/stacks.md)`
- **Paths + env precedence (home/workspace/runtime/stacks)**: `[docs/paths-and-env.md](docs/paths-and-env.md)`
- **Menu bar (SwiftBar)**: `[docs/menubar.md](docs/menubar.md)`
- **Mobile iOS dev**: `[docs/mobile-ios.md](docs/mobile-ios.md)`
- **Tauri desktop app**: `[docs/tauri.md](docs/tauri.md)`

### Configuration

Where config lives by default:

- `~/.happier-stack/.env`: stable “pointer” file (home/workspace/runtime)
- `~/.happier-stack/env.local`: optional global overrides
- `~/.happier/stacks/main/env`: main stack config (port, server flavor, repo/worktree override)

Notes:

- Canonical env prefix is `HAPPIER_STACK_*` (no legacy aliases).
- Canonical stack storage is `~/.happier/stacks`.
- To edit per-stack environment variables (including provider keys like `OPENAI_API_KEY`), use:

  ```bash
  hstack stack env <stack> set KEY=VALUE
  hstack stack env <stack> unset KEY
  hstack stack env <stack> get KEY
  hstack stack env <stack> list
  ```

- **Repo env templates**:
  - **Use `.env.example` as the canonical template** (copy it to `.env` if you’re running this repo directly).
  - If an LLM tool refuses to read/edit `.env.example` due to safety restrictions, **do not create an `env.example` workaround**—instead, ask the user to apply the change manually.

### Breaking changes (vs “Happy Stacks”)

- No compatibility/migration for previous installs: uninstall old setups and run `hstack setup-from-source` again.
- Env prefix is now `HAPPIER_STACK_*` (no legacy aliases like `HAPPY_STACKS_*` / `HAPPY_LOCAL_*`).
- Workspace/worktrees are monorepo-first (default workspace: `~/.happier-stack/workspace`, with `main/`, `dev/`, `pr/`, `local/`, `tmp/`).
- Repository commands use the exact root pnpm pin and the hoisted workspace layout.

### Sandbox / test installs (fully isolated)

If you want to test the full setup flow (including PR stacks) without impacting your “real” install, run everything with `--sandbox-dir`.
To fully uninstall the test run, stop the sandbox stacks and delete the sandbox folder.

```bash
SANDBOX="$(mktemp -d /tmp/hstack-sandbox.XXXXXX)"

# Run a PR stack (fully isolated install)
npx --yes -p @happier-dev/stack hstack --sandbox-dir "$SANDBOX" tools setup-pr --repo=123 --dev

# Tear down + uninstall
npx --yes -p @happier-dev/stack hstack --sandbox-dir "$SANDBOX" stop --yes --no-service
rm -rf "$SANDBOX"
```

Notes:

- Sandbox mode disables global OS side effects (**PATH edits**, **SwiftBar plugin install**, **LaunchAgents/systemd services**, **Tailscale Serve enable/disable**) by default.
- To explicitly allow those for testing, set `HAPPIER_STACK_SANDBOX_ALLOW_GLOBAL=1` (still recommended to clean up after).

For contributor/LLM workflow expectations: `[AGENTS.md](AGENTS.md)`.

### Developing hstack itself

```bash
git clone https://github.com/happier-dev/happier.git
cd happier-dev

node ./apps/stack/bin/hstack.mjs setup --profile=dev
```

Notes:

- For local dev, prefer running stack commands via the `hstack` entrypoint (it applies stack-scoped env and safety gates).
- To make the installed `~/.happier-stack/bin/hstack` shim (LaunchAgents / SwiftBar) run your local checkout without publishing to npm, set:

```bash
echo 'HAPPIER_STACK_CLI_ROOT_DIR=/path/to/your/happier-dev-checkout' >> ~/.happier-stack/.env
```

Or (recommended) persist it via init:

```bash
hstack init --cli-root-dir=/path/to/your/happier-dev-checkout
```

## Named-cut web exports (0.3 development)

Functional and visual QA uses `--ui=borrowed` with `?happier_hmr=0`.
Systemic names an export cut with
`node apps/stack/scripts/stack/qa_green.mjs --name <revision> [repoDir]`.
See [source-runtime web exports](../../docs/binary-runtime.md) for admission,
`--ui-export-candidate=<reason>`, primary-producer builds and relay reuse.
