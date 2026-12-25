# `@happier-dev/tests`

Real end-to-end tests for Happier (server-light + real sockets + real DB).

This workspace is intentionally **not** under `apps/*` so it can act as a shared test harness for the whole repo.

## What this package is for

This workspace exists to answer one question:

> “If we ship this build, will the real product still work end-to-end?”

So these tests intentionally run **real components** (server-light, DB, sockets, CLI agents) and assert on:
- real HTTP contracts (`/v1/*`, `/v2/*`)
- real Socket.IO update routing + reconnection behavior
- real message idempotency semantics (ACKs + broadcast rules)
- real permission approval lifecycle (RPC + agentState)
- provider “contract drift” detection via tool-trace fixtures + baselines

## Shared testkit boundaries

`packages/tests/src/testkit` is the cross-repo shared testing platform for reusable primitives only.

Canonical shared homes:
- env scope / snapshot / restore: `src/testkit/env.ts`
- tempdir / path-bin lifecycle: `src/testkit/fs/*`
- process cleanup / heartbeat / launcher helpers: `src/testkit/process/*`
- timing / wait / poll helpers: `src/testkit/timing/*`
- shared socket event capture: `src/testkit/socketEventCollector.ts` and `src/testkit/socketClient.ts`
- provider harness orchestration: `src/testkit/providers/**`

Out of scope for this package:
- UI-local render/store/router helpers
- CLI-only runtime/provider adapters
- server route/db harnesses
- stack-native `node --test` helpers

## Commands

- Core deterministic e2e: `pnpm --filter @happier-dev/tests run test`
- Core deterministic e2e (fast lane): `pnpm --filter @happier-dev/tests run test:core:fast`
- Core deterministic e2e (slow lane): `pnpm --filter @happier-dev/tests run test:core:slow`
- Core deterministic e2e (handoff slice): `pnpm --filter @happier-dev/tests run test:core:handoff`
- UI E2E (Playwright, web UI): `pnpm --filter @happier-dev/tests run test:ui:e2e`
- Current managed-Stack Plugin UI (opt-in, attaches without starting or stopping services): `HAPPIER_QA_STACKS_DIR="$HOME/.happier/stacks" HAPPIER_QA_STACK_NAME=<stack> pnpm --filter @happier-dev/tests run test:ui:e2e:plugin-current-stack`
- Stress (configuration-driven scale harness): `pnpm --filter @happier-dev/tests run test:stress`
- Stress (full Compose topology): `pnpm --filter @happier-dev/tests run test:stress:full-compose`
- Stress Compose topology only: `pnpm --filter @happier-dev/tests run stress:compose:up|status|down`
- Providers (real provider CLIs, opt-in): `pnpm --filter @happier-dev/tests run test:agents`
- Typecheck: `pnpm --filter @happier-dev/tests run typecheck`

### Current managed-Stack Plugin UI QA

On Linux development hosts the Playwright heartbeat runner uses `hstack-exec` to place ordinary headless suites with validation admission. A run with an admission slot uses it. Current-stack, packed-artifact and interactive runs use validation admission on the host that holds their inputs. CI keeps its existing runner.

`test:ui:e2e:plugin-current-stack` attaches to the named already-running Stack. It never starts or stops a server, Expo, daemon, publisher, or Stack lifecycle. The default scenario performs no plugin build. It fails unless the canonical publication and web/server/daemon phases are current, loaded and published snapshot IDs agree, exact server-profile credentials match the Stack, live daemon `/ping` matches the state-file runtime ID and closure fingerprint, and the Inspector identity agrees before and after the browser journey. Snapshot mode binds to the consumer's published web snapshot; Expo mode binds to the canonical running `expo.state.json` process and exact current-checkout project, including an explicitly attributed borrowed producer Stack.

The default scenario exercises the actual Settings placement and `PluginSurfaceHost` using the loaded Inspector RNW artifact, an observably settled declared Action, a successfully decoded Resource-backed RNW image, remount, offline retirement/reconnect, keyboard focus, and bounded 200% zoom layout. The mounted boundary must stamp the exact admitted artifact digest, projection generation, machine, and server after the module loads. Pre/post JSON attachments record safe Account/server attribution plus exact runtime, plugin, projection, and artifact identities. Secrets and daemon control tokens are never attached.

Add `HAPPIER_E2E_PLUGIN_UI_CURRENT_STACK_MUTATIONS=1` to run the reversible public current-source lifecycle scenario. The maintained fixture is copied to a UUID-qualified temporary development source and built by the current CLI's ordinary `happier plugins dev build` owner. Through one plugin it mounts RNW, declarative, hosted-web and self-targeted surfaces; settles a public Action; mounts Composer controls, attachments, references and regions in both New Session and a disposable plain Session; changes and reloads its source generation; disables/enables it; and uninstalls/reinstalls it. Unconditional typed cleanup verifies final catalog absence and no pending change, deletes the exact Account-owned New Session draft with revision fencing, removes the disposable Session, and attaches every observed generation transition. This is intentionally explicit because it builds source and mutates the selected developer Stack's plugin catalog and Account records.

`test:ui:e2e:plugin-current-stack:session-agent` drives the external Session Agent row of the same attached Stack, and sets both opt-ins itself because every step of that spec mutates the catalog. It runs the maintained `packages/plugin-sdk/examples/session-agent` package through the documented public author journey — `plugins create`, the README's example overlay, `plugins dev typecheck/test/build`, `plugins pack`, and `plugins install . --dev --json` — then, in the browser, selects the exact qualified Agent, opens a Session, settles the host confirmation, and observes the deterministic reasoning/tool/assistant transcript. It cancels a pending confirmation and proves that turn is terminal, restarts the daemon with `--restart-session-runners` and resumes the same Session, reloads an edited source generation, proves a deliberately broken edit is refused by the author toolchain while the incumbent generation keeps serving turns, recovers onto a fresh generation, disables/enables, uninstalls, exercises the archive install prepared by the same fixture, reinstalls, and hard-revokes trust with a confirmation still pending. Reload, disable, enable, and uninstall ride the same public `happier plugins …` commands an external author types. Typed cleanup runs from the journey's own `finally` and from an unconditional `afterAll` so an aborted run cannot leave the plugin installed.

This is moving-development-source QA. It does not produce or certify a tarball, archive, frozen candidate, or release artifact. The opt-in mutation scenario builds only its disposable public plugin source. The Composer rows above prove real mounted draft-document behavior; they do not claim submit acceptance: this browser row uses a disposable plain Session and never selects or opens the fixture's deterministic Agent. Existing/New/Pending acceptance is therefore unexercised by this row. Targeted update coverage proves real old-generation retirement and restored-generation mounting; it does not claim an intermediate diagnostic was visible if projection convergence made that phase unobservable. This browser row is attributed to one existing Account and does not prove Account-switch isolation. Its observable accessibility checks cover keyboard focus and 200% zoom, not RTL or reduced-motion behavior.

Root aliases may exist (e.g. `pnpm run test:e2e`), but the workspace commands above are the source of truth.

### Plugin Platform native QA

Plugin Platform native feature QA uses the current repository source and the
existing managed development stack. It must not create or consume a package
manifest, local release archive, or separately materialized CLI/SDK basis.
Exercise the same user flows through the source-owned host, plugin, Metro, and
Maestro entry points; release automation owns publication outputs.

Prerequisites are the normal connected-machine Maestro prerequisites for the
selected platform: installed native dev client, Maestro, simulator/emulator,
managed Metro support, and the repository-managed CLI author toolchain. The
combined command runs iOS and Android sequentially.

After Maestro, record the source revision and loaded app/bundle identity needed
to show that the current change actually ran. Managed Metro reload, the served
bundle URL/revision, and the app-owned module probe are supporting facts. This
identity check observes the loaded development stack; it does not create a
frozen release representation.

### Triage/GitHub/Voice browser handoff

The credential-bearing normal-product browser handoff is an opt-in development
QA input. Run it against the current source and existing managed stack. The
GitHub token is read only from
`HAPPIER_E2E_TRIAGE_GITHUB_VOICE_QA_GITHUB_TOKEN`, never from a command-line
flag. Do not create a package-identity manifest or local release archives as
handoff inputs.

## Shared platform homes

`packages/tests/src/testkit` is the shared cross-repo testing platform. Keep app-local helpers in their owning app packages; only genuinely shared primitives belong here.

- Env overrides/snapshots: `src/testkit/env.ts`
- Temp dirs and PATH-bin helpers: `src/testkit/fs/tempDir.ts`, `src/testkit/fs/tempPathBin.ts`
- Tempdir/path-bin bridge wrappers: `src/testkit/fs/withTempDir.ts`, `src/testkit/fs/withTempPathBin.ts`
- Process cleanup / heartbeat / launcher convergence: `src/testkit/process/*`, `scripts/run-vitest-with-heartbeat.mjs`, `scripts/run-playwright-with-heartbeat.mjs`
- Shared socket event capture: `src/testkit/socketEventCollector.ts`
- Shared provider harness entrypoints: `src/testkit/providers/harness/index.ts`, `src/testkit/providers/scenarios/scenarioCatalog.ts`

FS canonical surface note:
- Prefer the handle-based APIs from `tempDir.ts` and `tempPathBin.ts` for new shared callsites.
- `withTempDir.ts` and `withTempPathBin.ts` remain compatibility bridges for older callback signatures during migration.

Socket assertion surface:
- `SocketCollector#getEvents()` and `attachSocketEventCollector(...)` both produce the same `CapturedEvent[]` contract (`connect`, `disconnect`, `connect_error`, `update`, `ephemeral`).
- Server-local fake sockets should align to that event shape instead of introducing a parallel assertion format.

## Providers convenience commands

The provider suite is opt-in, but you can run common presets via pnpm scripts:

- `pnpm --filter @happier-dev/tests run providers:opencode:smoke`
- `pnpm --filter @happier-dev/tests run providers:claude:smoke`
- `pnpm --filter @happier-dev/tests run providers:codex:smoke`
- `pnpm --filter @happier-dev/tests run providers:kilo:smoke`
- `pnpm --filter @happier-dev/tests run providers:qwen:smoke`
- `pnpm --filter @happier-dev/tests run providers:kimi:smoke`
- `pnpm --filter @happier-dev/tests run providers:auggie:smoke`
- `pnpm --filter @happier-dev/tests run providers:all:smoke`
- `pnpm --filter @happier-dev/tests run providers:opencode:extended`
- `pnpm --filter @happier-dev/tests run providers:all:extended`

Baseline updates are explicit:

- `pnpm --filter @happier-dev/tests run providers:opencode:smoke:update-baselines`
- `pnpm --filter @happier-dev/tests run providers:claude:smoke:update-baselines`
- `pnpm --filter @happier-dev/tests run providers:codex:smoke:update-baselines`
- `pnpm --filter @happier-dev/tests run providers:kilo:smoke:update-baselines`
- `pnpm --filter @happier-dev/tests run providers:qwen:smoke:update-baselines`
- `pnpm --filter @happier-dev/tests run providers:kimi:smoke:update-baselines`
- `pnpm --filter @happier-dev/tests run providers:auggie:smoke:update-baselines`

## Suites

- `suites/core-e2e/*`: release-gate candidates (fast + slow split)
- `suites/ui-e2e/*`: Playwright-driven browser E2E against Expo web (covers critical UI flows like auth + terminal connect)
- Native desktop E2E (Tauri MCP) is app-owned in `apps/ui/scripts/qa/**` and is invoked via `pnpm run test:e2e:desktop:native` (or `pnpm --filter @happier-dev/tests run test:desktop:native`).
- `suites/stress/*`: nightly/on-demand configuration-driven scale harness (`light`, `full-compose`, `external`)
- `suites/agents/*`: opt-in “real provider contract” tests (slow, may consume provider credits)

Core E2E split convention:
- `*.slow.e2e.test.ts` -> slow lane (`test:core:slow`)
- other `*.test.ts` in `suites/core-e2e` -> fast lane (`test:core:fast`)

## Artifacts & debugging

By default, every test case gets its own directory under `.project/logs/e2e/...` (see `src/testkit/runDir.ts`). The heartbeat runner removes its default per-run directory after success and prints the path on failure. Set `HAPPIER_E2E_LOGS_DIR` for evidence runs whose logs should survive a pass.

For isolated scratch runs, set `HAPPIER_E2E_LOGS_DIR`, `HAPPIER_E2E_PROCESS_LEASES_DIR`, and `HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR` to directories beneath your own temporary root; explicit `createRunDirs({ logsDir })` still takes precedence, and lease kinds remain separate beneath the configured lease directory.

Common artifacts:
- `manifest.json`: per-test metadata and final scenario result (`status`, `endedAt`, topology, resolved config, summary pointers)
- `stress-summary.json`: per-scenario final summary (`status`, `durationMs`, resolved config, counts, latencies, failures, metrics snapshots)
- `*.events.json`: socket event timelines
- `transcript.json`: HTTP message transcript snapshots
- `server.*.log`, `cli.*.log`: stdout/stderr captures for spawned processes (when applicable)

Stress target modes:
- `light`: boots the canonical local `server-light` process via the shared process testkit
- `full-compose`: boots Postgres, Redis, Minio, scaled API/worker services, and an Nginx gateway from generated topology files inside the run directory
- `external`: attaches to `HAPPIER_STRESS_BASE_URL` and drives load against an already running target

Canonical stress env/config surface:
- `HAPPIER_STRESS_PROFILE=capacity.small|capacity.medium|capacity.large|capacity.presence-heavy|capacity.rpc-heavy|capacity.mixed-realistic`
- `HAPPIER_STRESS_TARGET_MODE=light|full-compose|external`
- `HAPPIER_STRESS_BASE_URL=https://...` for `external`
- `HAPPIER_STRESS_REPEAT`, `HAPPIER_STRESS_SEED`, `HAPPIER_STRESS_FLAKE_RETRY`
- `HAPPIER_STRESS_USERS`, `HAPPIER_STRESS_MACHINES_PER_USER`, `HAPPIER_STRESS_SESSIONS_PER_USER`
- `HAPPIER_STRESS_RPC_LISTENERS_PER_USER`, `HAPPIER_STRESS_RPC_CALLS_PER_SECOND`, `HAPPIER_STRESS_MESSAGES_PER_SECOND`
- `HAPPIER_STRESS_DURATION_MS`, `HAPPIER_STRESS_WARMUP_MS`, `HAPPIER_STRESS_COOLDOWN_MS`, `HAPPIER_STRESS_SOAK_MS`
- `HAPPIER_STRESS_RECONNECT_RATE`
- `HAPPIER_STRESS_COMPOSE_API_REPLICAS`, `HAPPIER_STRESS_COMPOSE_WORKER_REPLICAS`
- `HAPPIER_STRESS_COMPOSE_FRONT_DOOR=gateway|api-direct`
- `HAPPIER_STRESS_COMPOSE_IMAGE_BUILD_STRATEGY=if-missing|always|never`
- `HAPPIER_STRESS_COMPOSE_IMAGE_FINGERPRINT=<40-character fingerprint>` pins the existing image consumed by `never`
- `HAPPIER_STRESS_COMPOSE_REUSE_RUNNING=1` to attach to the latest running full-compose topology instead of starting a fresh one
- `HAPPIER_STRESS_COMPOSE_GATEWAY_PORT`, `HAPPIER_STRESS_COMPOSE_PG_PORT`, `HAPPIER_STRESS_COMPOSE_REDIS_PORT`
- `HAPPIER_STRESS_COMPOSE_MINIO_PORT`, `HAPPIER_STRESS_COMPOSE_MINIO_CONSOLE_PORT`
- `HAPPIER_STRESS_COMPOSE_METRICS_ENABLED`, `HAPPIER_STRESS_METRICS_SCRAPE_ENABLED`
- `HAPPIER_STRESS_ROLLING_RESTART_ENABLED`, `HAPPIER_STRESS_KILL_TARGET=api|worker|none`
- `HAPPIER_STRESS_KEEP_TOPOLOGY_ON_FAILURE=1` to preserve a failing Compose topology for inspection
- `HAPPIER_STRESS_SUMMARY_OUTPUT_PATH=/abs/path/summary.json` to mirror the final scenario summary outside the run dir
- `HAPPIER_STRESS_SOCKET_TRANSPORT=websocket|polling` for `light` and `external` modes (`full-compose` forces websocket-only synthetic clients)

`HAPPIER_STRESS_COMPOSE_FRONT_DOOR=api-direct` is currently a narrow diagnostic mode only. It publishes one API container directly on a host port and therefore is only valid with `HAPPIER_STRESS_COMPOSE_API_REPLICAS=1`. The harness now rejects multi-replica `api-direct` runs instead of producing misleading capacity data. Multi-replica front-door bypass comparisons require in-network or distributed load generation.

Legacy compatibility:
- `HAPPIER_E2E_REPEAT`, `HAPPIER_E2E_SEED`, and `HAPPIER_E2E_FLAKE_RETRY` still work, but are now resolved through the canonical stress config reader.

Artifacts are written on failure by default. On failure in `full-compose`, the harness collects diagnostics before teardown and preserves the topology when `HAPPIER_STRESS_KEEP_TOPOLOGY_ON_FAILURE=1` or `HAPPIER_E2E_SAVE_ARTIFACTS=1`.

You can force keeping artifacts even on success:

- `HAPPIER_E2E_SAVE_ARTIFACTS=1 pnpm --filter @happier-dev/tests run test`

Common local entrypoints:

- `pnpm --filter @happier-dev/tests run test:stress`
- `pnpm --filter @happier-dev/tests run test:stress:full-compose`
- `pnpm --filter @happier-dev/tests run test:stress:full-compose:reuse`
- `HAPPIER_STRESS_BASE_URL=https://stress.example.com pnpm --filter @happier-dev/tests run test:stress:external`

Recommended build-once / test-many full-compose loop:

1. Build and launch the canonical full-compose topology once:

```bash
HAPPIER_STRESS_COMPOSE_IMAGE_BUILD_STRATEGY=always \
pnpm --filter @happier-dev/tests run stress:compose:up
```

If Docker Desktop stalls during BuildKit image export on your machine, you can force the legacy builder for the one-time image build:

```bash
DOCKER_BUILDKIT=0 \
HAPPIER_STRESS_COMPOSE_IMAGE_BUILD_STRATEGY=always \
pnpm --filter @happier-dev/tests run stress:compose:up
```

2. Reuse that running topology across scenario runs without rebuilding the image:

```bash
HAPPIER_STRESS_TARGET_MODE=full-compose \
HAPPIER_STRESS_COMPOSE_REUSE_RUNNING=1 \
pnpm --filter @happier-dev/tests run test:stress:sticky-affinity
```

`HAPPIER_STRESS_COMPOSE_IMAGE_BUILD_STRATEGY` semantics:

- `always`: rebuild the canonical image before launch
- `if-missing`: reuse the canonical image only when it exists **and** matches the current runtime-input fingerprint; otherwise rebuild
- `never`: true frozen-image mode; require `HAPPIER_STRESS_COMPOSE_IMAGE_FINGERPRINT`, select that existing canonical image even if current build inputs have drifted, and fail closed unless its owner, repository-root, and fingerprint labels match. Use the `image.freshnessFingerprint` recorded in the build run's `topology/env.generated.json`.

To launch a new topology from that exact frozen image after the original topology has stopped:

```bash
HAPPIER_STRESS_COMPOSE_IMAGE_BUILD_STRATEGY=never \
HAPPIER_STRESS_COMPOSE_IMAGE_FINGERPRINT="$FROZEN_IMAGE_FINGERPRINT" \
pnpm --filter @happier-dev/tests run stress:compose:up
```

Set `FROZEN_IMAGE_FINGERPRINT` to the exact `image.freshnessFingerprint` recorded by the build run before invoking this command.

3. Inspect the running topology metadata at any point:

```bash
pnpm --filter @happier-dev/tests run stress:compose:status
```

4. Tear it down when you are finished:

```bash
pnpm --filter @happier-dev/tests run stress:compose:down
```

UI E2E (Playwright) notes:
- Expo web is started via `expo start --web`; if you suspect stale Metro transforms, you can opt into cache clearing with `HAPPIER_E2E_EXPO_CLEAR=1` (default is off because `--clear` can occasionally crash Metro).
- UI E2E artifacts live under `.project/logs/e2e/ui-playwright/...` and include screenshots + videos on failure.

## Core e2e suite: what each test ensures

These tests always boot a real local server (local files backend) and use real sockets/HTTP.

By default, core e2e runs against embedded Postgres via `pglite`, but you can opt into other providers:

- `HAPPIER_E2E_DB_PROVIDER=pglite pnpm --filter @happier-dev/tests run test`
- `HAPPIER_E2E_DB_PROVIDER=sqlite pnpm --filter @happier-dev/tests run test`

Extended (requires an external DB URL):

- `HAPPIER_E2E_DB_PROVIDER=postgres DATABASE_URL='postgresql://...' pnpm --filter @happier-dev/tests run test`
- `HAPPIER_E2E_DB_PROVIDER=mysql DATABASE_URL='mysql://...' pnpm --filter @happier-dev/tests run test`

Local convenience (auto-provision Docker DB):

- `pnpm run test:e2e:core:postgres:docker`
- `pnpm run test:e2e:core:mysql:docker`
- `pnpm run test:extended-db:docker` (Postgres + MySQL, includes db contract suite)

For selected browser flows with the same disposable PostgreSQL lifecycle, run
`./apps/stack/bin/hstack-exec -- env HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1 node packages/tests/scripts/run-extended-db-docker.mjs --db postgres --mode ui --ui-file suites/ui-e2e/automations.authoring.feat.automations.spec.ts --ui-grep P04`.
The runner passes its database to the existing Playwright owner and removes only
the container it created. Source mode uses the existing workspace source loader;
this command never uses the retained development database.

Core e2e across *all* supported DBs (embedded + docker):

- `pnpm run test:e2e:core:all-db`

Shortcuts:

- `pnpm run test:e2e:core:embedded` (pglite + sqlite)
- `pnpm run test:e2e:core:docker` (postgres + mysql)

Reconnect + catch-up:
- `suites/core-e2e/reconnect.multiDevice.test.ts`: device B goes offline; messages arrive while offline; on reconnect, HTTP transcript includes all messages; no duplicate `localId`s.
- `suites/core-e2e/reconnect.multiDevice.agentMessages.test.ts`: agent (session-scoped socket) writes while UI device B is offline; on reconnect, `/v2/changes` hints + `/v1/sessions/:id/messages?afterSeq=` catch device B up to the agent messages.
- `suites/core-e2e/reconnect.midstreamStorm.test.ts`: message “storm” while device B is disconnected; on reconnect transcript converges to expected seq head; no duplicate `localId`s.
- `suites/core-e2e/changes.catchupHints.test.ts`: `/v2/changes` includes a session hint (`lastMessageSeq`) that reliably signals missing transcript data for offline devices.
- `suites/core-e2e/sessions.list.catchup.test.ts`: sessions list catch-up via `/v2/changes` + `/v2/sessions` pagination (ensures “new session appears” after reconnect).

Messages (socket + HTTP) contract/idempotency:
- `suites/core-e2e/messages.socketAck.schema.test.ts`: socket `message` ACK matches the shared schema (`@happier-dev/protocol/updates`).
- `suites/core-e2e/messages.socketAck.didWrite.test.ts`: ACK includes `didWrite=true` on first commit and `didWrite=false` on idempotent duplicates.
- `suites/core-e2e/messages.socketIdempotency.noRebroadcast.test.ts`: re-sending the same `localId` returns an ACK but must **not** broadcast a second `new-message` update.
- `suites/core-e2e/messages.socket.echoToSender.test.ts`: sender socket is skipped by default, but receives updates when `echoToSender=true`.
- `suites/core-e2e/messages.http.v2messages.emitsSocketUpdates.test.ts`: POST `/v2/sessions/:id/messages` persists and broadcasts to connected sockets.
- `suites/core-e2e/messages.http.v2messages.idempotencyKey.test.ts`: `Idempotency-Key` is treated as `localId` and duplicates do not rebroadcast.

Permissions lifecycle:
- `suites/core-e2e/permissions.lifecycle.encrypted.test.ts`: encrypted agentState permission requests are published; UI approves via encrypted RPC; offline device reconnect sees `completedRequests` converge correctly.

Provider drift detection (unit-level, no server):
- `suites/core-e2e/providers.toolSchemas.test.ts`: validates provider fixture payloads (canonical tool schemas + raw Claude envelopes).
- `suites/core-e2e/providers.baselines.test.ts`: baseline semantics (missing keys, strict keys, shape drift, `_raw` masking).
- `suites/core-e2e/providers.traceSatisfaction.test.ts`: correlation logic used while waiting for provider traces (tool-result ↔ tool-call mapping, caps).

## Stress suite: what it tests

These are intentionally slower and are meant for nightly/on-demand runs.

- `suites/stress/reconnect.repeat.test.ts`: repeats a multi-device offline/reconnect pattern `HAPPIER_STRESS_REPEAT` times.
- `suites/stress/reconnect.chaos.test.ts`: seeded chaos runner that injects disconnect patterns and occasionally resends the same `localId` to simulate client retry noise.
- `suites/stress/rpc.multiReplica.test.ts`: drives concurrent RPC listener registration/call churn and records routing stability under the configured topology.
- `suites/stress/rpc.duplicateListenerPolicy.test.ts`: proves duplicate listener registration remains deterministic and flags ambiguous routing policy drift.
- `suites/stress/presence.pressure.test.ts`: creates session + machine heartbeat pressure and records presence lag/ack behavior.
- `suites/stress/mixed.realistic.test.ts`: combines session creation, machine-bound sockets, transcript writes, reconnect churn, and cross-socket RPC calls into one representative full-stack workload.
- `suites/stress/stickyAffinity.validation.test.ts`: proves sticky polling continuity under correct affinity and proves degradation when affinity is removed.
- `suites/stress/reconnect.crossReplicaFailover.test.ts`: kills the connected API replica and verifies reconnect, re-auth, room rejoin, and resumed session-scoped RPC behavior on another replica.
- `suites/stress/redis.interruption.test.ts`: interrupts Redis and validates RPC, reconnect, and transcript recovery after the backplane returns.
- `suites/stress/proxy.longIdleTimeout.test.ts`: verifies an unsafe proxy idle timeout drops realtime connections while a safe timeout preserves them.
- `suites/stress/rollingRestart.test.ts`: restarts the configured service in the active topology and verifies reconnect/RPC convergence afterward.

Focused full-compose entrypoints:
- `pnpm --filter @happier-dev/tests run test:stress:sticky-affinity`
- `pnpm --filter @happier-dev/tests run test:stress:cross-replica-failover`
- `pnpm --filter @happier-dev/tests run test:stress:redis-interruption`
- `pnpm --filter @happier-dev/tests run test:stress:long-idle-proxy`
- `pnpm --filter @happier-dev/tests run test:stress:duplicate-listener-policy`
- `pnpm --filter @happier-dev/tests run test:stress:mixed-realistic`

Built-in capacity profiles:
- `capacity.small`: `1 API / 1 worker`, `250` users, `250` msg/s, `10` rpc/s
- `capacity.medium`: `2 API / 1 worker`, `500` users, `500` msg/s, `20` rpc/s
- `capacity.large`: `2 API / 2 workers`, `1000` users, `1000` msg/s, `40` rpc/s
- `capacity.presence-heavy`: `2 API / 2 workers`, `1500` users, low message/RPC pressure, intended to isolate presence/worker ceilings
- `capacity.rpc-heavy`: `2 API / 1 worker`, `40` users, `80` listeners, intended to isolate multi-replica RPC routing
- `capacity.mixed-realistic`: `2 API / 1 worker`, `250` users, `250` msg/s, `10` rpc/s, plus reconnect churn

Reference mixed-load observations from the latest `full-compose` runs:
- `1 API / 1 worker` passed `250`, `500`, `1000`, and `1500` mixed-load users with proportional `250/500/1000/1500` msg/s and `10/20/40/60` rpc/s
- at `1500` mixed-load users, the scenario sustained `30000` acknowledged messages, `1500` routed RPC calls, and `1500` concurrent machine-bound sockets without duplicate local IDs or RPC routing drift
- these runs indicate that the first current ceiling is still the high-cardinality presence/socket fan-in path rather than transcript writes or cluster RPC routing

Recommended knobs:
- `HAPPIER_STRESS_REPEAT=...` (repetitions)
- `HAPPIER_STRESS_SEED=...` (deterministic repro)
- `HAPPIER_STRESS_FLAKE_RETRY=1` (retry once to classify flaky vs deterministic failure)

Legacy compatibility:
- `HAPPIER_E2E_REPEAT`, `HAPPIER_E2E_SEED`, and `HAPPIER_E2E_FLAKE_RETRY` are still accepted through the canonical stress config reader.

## Real CLI check (opt-in)

One short check per Agent against its real CLI: a turn with an exact reply, Stop during a running
answer, then reopen and a second message in the same vendor conversation. It starts a local Home and
daemon and uses the Agent's default route (Codex through its app server). The scenarios themselves
are covered with simulated vendors in `apps/cli/src/testkit/engines`.

```bash
pnpm --filter @happier-dev/tests run providers:run codex check
pnpm --filter @happier-dev/tests run providers:run codex,cursor check
pnpm --filter @happier-dev/tests run providers:all:check
```

- It uses the CLIs and sign-ins of the computer it runs on, or the vendor's own key variable
  (`ANTHROPIC_API_KEY`, `CURSOR_API_KEY`, ...). Never put a key in a file.
- `HAPPIER_<AGENT>_PATH` selects another executable, for example `HAPPIER_CURSOR_PATH`.
- Each Agent ends as `passed`, `failed`, `no account` or `not installed`. The command succeeds only
  when nothing failed and every Agent you named ran. With `all`, at least one must have run; the last
  line says how many were checked and names the others.
- The default model per Agent is in `src/testkit/providers/realCli/agents.ts`. Override it with
  `HAPPIER_E2E_PROVIDER_MODELS=codex=<model>,cursor=<model>`.
- The Agents come from the catalog. A new one without an entry in that file fails
  `suites/agents/realCliCheck.rules.test.ts`.

## Providers suite (opt-in)

### What the provider suite is testing

Provider tests are **contract drift** detectors:
- they run a real provider CLI through the Happier CLI
- they drive the agent by sending real session messages
- they capture a **tool-trace JSONL** file from the running agent (`HAPPIER_STACK_TOOL_TRACE_FILE`)
- they extract small “fixture” samples from that tool trace using the same code path used for curated allowlists
- they validate:
  1) invariants for the scenario (required tool calls / permission requests / side effects)
  2) schema correctness for canonicalized tools (where applicable)
  3) baseline drift (fixture keys + payload shape)

The goal is to fail loudly when a provider changes its tool formats or our normalization changes in a breaking way.

By default, `test:agents` is a fast no-op. Enable explicitly:

```bash
HAPPIER_E2E_PROVIDERS=1 HAPPIER_E2E_PROVIDER_OPENCODE=1 pnpm --filter @happier-dev/tests run test:agents
```

### Provider matrix runner

The entrypoint is `suites/agents/provider.matrix.test.ts`, backed by:

- `src/testkit/providers/harness/index.ts`
- `src/testkit/providers/scenarios/scenarioCatalog.ts`
- `src/testkit/providers/scenarios/scenarios.acp.ts`
- `src/testkit/providers/scenarios/scenarios.claude.ts`
- `src/testkit/providers/scenarios/scenarios.codex.ts`
- `src/testkit/providers/scenarios/scenarios.opencode.ts`

Current Codex scope note:
- `HAPPIER_E2E_PROVIDER_CODEX=1` exercises the Codex ACP provider lane only.
- Codex app-server behavior is covered by the real CLI check above and in targeted CLI/plugin-runtime tests (for example `apps/cli/src/capabilities/probes/agentModesProbe.codexAppServer.test.ts`, `apps/cli/src/capabilities/probes/agentModelsProbe.codexAppServer.test.ts`, and `packages/plugins/codex/src/agent/runtime/appServer/**` tests).

### Environment flags

- `HAPPIER_E2E_PROVIDERS=1`: enable provider contract matrix
- `HAPPIER_E2E_PROVIDER_CLAUDE=1`: enable Claude scenarios (requires a working Claude auth/config)
- `HAPPIER_E2E_PROVIDER_OPENCODE=1`: enable OpenCode scenarios
- `HAPPIER_E2E_PROVIDER_CODEX=1`: enable Codex scenarios
- `HAPPIER_E2E_PROVIDER_KILO=1`: enable Kilo scenarios
- `HAPPIER_E2E_PROVIDER_QWEN=1`: enable Qwen scenarios
- `HAPPIER_E2E_PROVIDER_KIMI=1`: enable Kimi scenarios
- `HAPPIER_E2E_PROVIDER_AUGGIE=1`: enable Auggie scenarios
- `HAPPIER_E2E_PROVIDER_WAIT_MS=...`: scenario timeout (default: 240000)
- `HAPPIER_E2E_PROVIDER_FLAKE_RETRY=1`: retry once and fail as `FLAKY` if it passes on retry
- `HAPPIER_E2E_PROVIDER_UPDATE_BASELINES=1`: write/update baseline snapshots under `packages/tests/baselines/providers/*`
- `HAPPIER_E2E_PROVIDER_STRICT_KEYS=1`: fail if scenarios observe unexpected fixture keys (default: allow extra keys for forward-compat)
- `HAPPIER_E2E_PROVIDER_YOLO_DEFAULT=1|0`: default whether provider CLI is started with `--yolo` (default: `1`)
- Scenario selection:
  - `HAPPIER_E2E_PROVIDER_SCENARIOS=execute_trace_ok,execute_error_exit_2`
  - `HAPPIER_E2E_PROVIDER_SCENARIO_TIER=smoke` (or `extended`)
  - A malformed filter is refused before anything starts; it never means "all scenarios"
- `providers:run` and `providers:run:parallel` take one engine, a comma-separated list or `all`. After a failure the
  parallel command repeats that engine's whole selection once. Its summary lists the requested engines, the engines
  that ran, any engines with no result and why, and any that passed only on the repeat. A selected engine with no
  result makes the command exit with status `1`, including when the scenario filter leaves it no matching scenarios.

Scenario IDs are source-of-truth in provider registries:
- `packages/plugins/opencode/src/agent/e2e/providerScenarios.json`
- `packages/plugins/claude/src/agent/e2e/providerScenarios.json`
- `packages/plugins/codex/src/agent/e2e/providerScenarios.json`
- `packages/plugins/gemini/src/agent/e2e/providerScenarios.json`
- `packages/plugins/kilo/src/agent/e2e/providerScenarios.json`
- `packages/plugins/qwen/src/agent/e2e/providerScenarios.json`
- `packages/plugins/kimi/src/agent/e2e/providerScenarios.json`
- `packages/plugins/auggie/src/agent/e2e/providerScenarios.json`
- `packages/plugins/pi/src/agent/e2e/providerScenarios.json`

Two quick examples (current at time of writing):
- OpenCode smoke: `execute_trace_ok`, `execute_error_exit_2`
- Claude smoke: `bash_echo_trace_ok`

### What the harness does (high level)

- Starts a real local `server-light`
- Creates auth via `/v1/auth`
- Creates a session with legacy encryption and writes a session-attach file
- Spawns `pnpm --filter @happier-dev/cli run dev <provider> --existing-session <id> ...`
- Sends encrypted prompts to `/v2/sessions/:id/messages`
- Waits for tool trace (`HAPPIER_STACK_TOOL_TRACE_FILE`)
- Extracts fixtures using `@happier-dev/cli tool:trace:extract`
- Asserts scenario invariants (fixture keys + optional workspace file checks)
- Optionally compares extracted fixture keys + payload shapes against committed baselines

### How the provider harness works (step-by-step)

Implementation: `src/testkit/providers/harness/index.ts`

1) Start server-light (selected DB provider + migrations + readiness)
2) Create a real auth token via `/v1/auth`
3) Create a session via `/v1/sessions` using **legacy encryption** (for now) and write a session attach file
4) Spawn a real agent via the Happier CLI:
   - `pnpm --filter @happier-dev/cli run dev <provider> --existing-session <id> [--yolo]`
5) Send the prompt via POST `/v2/sessions/:id/messages` (encrypted)
6) If YOLO is off, auto-respond to permission requests via `${sessionId}:permission` RPC
7) Wait for the tool trace file to contain the events required by the scenario (correlated by callId/tool_use_id)
8) Extract fixtures from the tool trace using:
   - `pnpm --filter @happier-dev/cli run tool:trace:extract --out <fixtures.json> <trace.jsonl>`
9) Validate:
   - schema validation (canonical tools where available, plus raw Claude envelope checks)
   - baseline drift (fixture keys + payload shape)
   - scenario-specific verification (e.g. file exists / contains sentinel)

### Schema validation vs baselines (both are important)

Provider drift detection uses two layers:

1) **Schema validation**
   - Implemented in `src/testkit/providers/toolSchemas/validateToolSchemas.ts`
   - Uses `@happier-dev/protocol/tools/v2` for canonical tool schemas
   - Only enforces `_happier` + per-tool schemas for protocols that actually emit canonical V2 tool envelopes today (`acp`, `codex`)
   - Claude currently records raw `tool_use`/`tool_result` blocks; we validate a minimal raw envelope for those without requiring `_happier`.

2) **Baselines**
   - Stored under `packages/tests/baselines/providers/<provider>/<scenario>.json`
   - A baseline contains:
     - `fixtureKeys`: the expected fixture key set (e.g. `acp/opencode/tool-call/Bash`)
     - `shapesByKey`: stable JSON “shape” strings for payload drift detection
   - Shapes are computed from extracted fixture example payloads (first sample per key).
   - `_raw` subtrees are intentionally treated as opaque during baseline comparisons to avoid noise from provider-added raw fields.

### What are “fixtures”?

Fixtures are extracted from the tool trace JSONL into a small JSON file:
- `v: 1`
- `examples: Record<string, ToolTraceEventV1[]>`

Keys look like:
- `<protocol>/<provider>/<kind>/<toolName?>`
  - `acp/opencode/tool-call/Bash`
  - `acp/opencode/tool-result/Bash`
  - `acp/opencode/permission-request/Edit`
  - `claude/claude/tool-call/Read`

The extractor lives in the CLI codebase and is reused here so tests match real production behavior:
- `apps/cli/src/agent/tools/trace/extractToolTraceFixtures.ts`

### Updating baselines (when and how)

Baselines should be updated when:
- a provider CLI legitimately changes tool payload shapes/keys
- we intentionally adjust the normalization pipeline (schema changes, canonical names, etc.)

To update baselines:
- run the scenario(s) with `HAPPIER_E2E_PROVIDER_UPDATE_BASELINES=1`
  - easiest: `pnpm --filter @happier-dev/tests run providers:opencode:smoke:update-baselines`
  - or: `HAPPIER_E2E_PROVIDER_UPDATE_BASELINES=1 HAPPIER_E2E_PROVIDERS=1 HAPPIER_E2E_PROVIDER_OPENCODE=1 pnpm --filter @happier-dev/tests run test:agents`

After updating:
- review the baseline JSON diff (keys and shapes)
- commit baseline updates alongside the corresponding code change

Optional strictness:
- set `HAPPIER_E2E_PROVIDER_STRICT_KEYS=1` to fail when **new** fixture keys appear (default allows extra keys for forward-compat).

## Adding a new provider

Providers are plugin-owned and projected into the CLI catalog. The test harness discovers providers by reading JSON specs from plugin agent e2e folders.

1) In the provider plugin folder, add:
   - `packages/plugins/<providerId>/src/agent/e2e/providerSpec.json`
   - `packages/plugins/<providerId>/src/agent/e2e/providerScenarios.json`
2) In the tests package, add a scenario module:
   - `packages/tests/src/testkit/providers/scenarios.<providerId>.ts`
   - Register IDs in `src/testkit/providers/scenarios/scenarioCatalog.ts` so each id maps to a scenario factory.
3) Keep scenarios small and explicit (single tool call, deterministic commands/paths).

Practical tips:
- start with `tier: smoke` scenarios only (fastest feedback)
- include `maxTraceEvents` caps in scenarios that require “exactly one tool call”
- keep prompts extremely explicit to reduce LLM/tool choice variance


### Warm resume through a network fault

Start the existing `startInterruptibleTcpProxy` with `{ latencyMs: 10 }` to
delay byte delivery by 10 ms in each direction while preserving TCP ordering.
Route the client through the proxy and keep a direct publisher on the upstream.
After the client reaches live sync and enters the background, call
`proxy.blackhole()` and assert that it affected at least one connection.
Publish an update upstream, foreground the same app runtime, then verify the
replacement connection and that the update materializes. The incumbent stays
open on the client side and silently loses traffic. New connections remain
reachable. Close the proxy in the scenario teardown.
