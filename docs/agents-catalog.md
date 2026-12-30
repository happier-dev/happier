# Agents catalog (CLI + app + `@happier-dev/agents`)

This doc explains how the **Agents catalog** works end-to-end in Happier, and how to add a new agent/provider.

The goal is that both surfaces:
- stay **catalog-driven** (no screen-level `if (agentId === ...)`),
- stay **capability-driven** (runtime checks come from daemon/CLI capability results),
- stay **explicit and reviewable** (no filesystem scanning, no side-effect self-registration),
- share a stable **AgentId contract** across packages.

---

## Key concepts (shared language)

- **AgentId**: canonical id for an agent across packages (CLI + app + server).
  - Source of truth: `@happier-dev/agents` (`packages/agents/src/manifest.ts`).
- **detectKey**: CLI executable name used for detection UX and `command -v <detectKey>`-style probes.
  - Source of truth: `@happier-dev/agents` (`AGENTS_CORE[agentId].detectKey`).
- **cliSubcommand**: the primary CLI subcommand for this agent (usually the same as `AgentId`).
  - Source of truth: `@happier-dev/agents` (`AGENTS_CORE[agentId].cliSubcommand`).
- **flavorAliases**: extra strings we accept for parsing/migration (e.g. `codex-acp`).
  - Source of truth: `@happier-dev/agents` (`AGENTS_CORE[agentId].flavorAliases`).
- **Capabilities**: machine/runtime checks produced by the daemon (implemented by CLI) and consumed by the app.
  - Convention (CLI): `cli.<agentId>`, `tool.<name>`, `dep.<name>`.
- **Checklists**: higher-level groupings of capabilities that the app can render as guided setup steps.
  - Convention: `new-session`, `machine-details`, `resume.<agentId>`.

---

## What lives where (sources of truth)

### 1) Shared manifest + runtime metadata: `@happier-dev/agents`

Where:
- `packages/agents/src/manifest.ts`
- `packages/agents/src/localCli.ts`
- `packages/agents/src/auth.ts`
- `packages/agents/src/acp.ts`
- `packages/agents/src/sessionModes.ts`

What belongs here:
- canonical ids/types (`AgentId`, `AGENT_IDS`)
- CLI identity contract (`detectKey`, `cliSubcommand`, `flavorAliases`)
- local CLI UX metadata (`machineLoginKey`, login support, docs URL, login launch defaults)
- declarative auth probe metadata
- built-in generic ACP launcher/runtime metadata
- resume contract (`resume.vendorResume`, `resume.vendorResumeIdField`)
- cloud-connect mapping (when applicable): `cloudConnect`

What does **not** belong here:
- app-only visual assets (images/icons)
- app navigation/routes
- CLI implementation details (argv/env/paths)

ACP transport support and session-mode semantics are related declarations with
different purposes. `acp.ts` describes the transport; `sessionModes.ts` controls
preflight discovery, accepted initial mode selection and UI mode semantics. A
mode-bearing transport must not be contradicted by a `none` mode descriptor.
Antigravity uses the shared model/mode probes and startup overrides, with no
provider-owned picker or static mode catalog.

ACP model selection has one resolver in
`apps/cli/src/agent/acp/configOptionChoiceNormalization.ts`, shared by runtime
metadata publication, preflight probing and model application. It prefers the catalog's exact
`acpModelConfigOptionId`, then an unambiguous Model id/name, then a single
selector with category `model`. Several model-category fields are not a model
catalog: agents may use that category for provider or fast controls too. Other
configuration fields remain available through generic configuration controls;
observed model-scoped choices apply to the observed model. An agent that reports
model-scoped choices only for its selected model declares
`acpModelScopedOptionsDiscovery: 'select_each_model'` (agy); the preflight probe
(`probeModelsFromAcpBackend`) then selects each listed model through the
`agent/acp/applyAcpModelSelection.ts` owner, shared with primary sessions and
execution runs. In development source, this owner prefers the advertised model
config selector, including for Custom ACP backends without a built-in catalog
entry; sessions without one retain their catalog-declared `acpModelSetMethod`
and legacy model method. An advertised selector's rejection is propagated,
never retried through the legacy method. Startup model failures stop admission;
definitively rejected live overrides use the existing session notice channel
and clear the failed override. The probe records that model's choices and restores the original
selection, all within the probe's existing deadline and without a model turn. Full successful
`set_config_option` response snapshots refresh dependent choices even without
notifications; rejected setters preserve the previous observed state.

Generic ACP permission mappings may declare ordered native mode candidates.
The catalog backend uses `resolveAcpPermissionModeId` from `packages/agents` to
resolve those candidates against the session's advertised modes on both new and
load, failing closed when none matches. UI permission explanations use the same
resolver with the matching session's advertised modes. Agent-specific
candidate ids stay in `packages/agents/src/acp.ts`; string mappings and null
delegation retain their existing semantics.

The session-control compatibility reader derives an implicit Plan request from
legacy permission metadata only when the advertised or static options actually
contain that mode. Explicit requested modes retain their pending state even when
discovery is unavailable.

In development, Antigravity's composer reports active context from ACP
`usage_update` occupancy. The transcript reducer keeps that reading when ACP
sends turn totals in the prompt response or in a session update. Those totals
remain available as token usage.

### ACP startup failures (development source)

The generic CLI `AcpBackend` owns MCP startup recovery for both new and loaded
sessions. It serializes stdio servers in the ACP v1 shape without a transport
discriminator; the SDK types check that boundary. A provider rejection naming
exactly one passed MCP server permits one
new start request without that server. A successful retry publishes an ordinary
session notice with the server name and sanitized provider reason. An unnamed,
ambiguous, or persistent rejection fails with the same bounded issue preview;
deterministic JSON-RPC request rejections are not resent unchanged. Transport and
other transient failures retain the existing retry policy. No MCP pre-probe is
performed.

The session runtime records startup failures even before a prompt has opened a
turn. Issue-bearing `turn_failed` records project through the UI's existing
transcript notice row; the session lifecycle still owns failure and recovery
state. New-session model selection is scoped to the backend target, so changing
Agents adopts the new Agent's default or remembered selection. An explicit
model choice made with that target change remains authoritative.

### Session identity in UI (development source)

Session presentation reads `resolveAgentIdFromSessionMetadata` from
`@happier-dev/agents`: a declared runtime identity wins over `flavor`, followed
by an unambiguous vendor resume key. Resolve this identity before projecting
compact list metadata or writing its warm cache; the compact `flavor` field
carries that resolved identity, not a competing interpretation of raw metadata.
Unknown Session identity uses the neutral `AgentIcon` mark in lists, cockpit
navigation, and composer controls, and has no avatar provider badge. Composer
engine marks describe the selected or armed continuation Agent, while runtime
policy reads the running Session's canonical identity. A policy default for an
unidentified existing Session is not presentation evidence; an explicit new-Session
selection or armed continuation still supplies its own identity.

### 2) Cross-boundary contracts: `@happier-dev/protocol`

Where:
- `packages/protocol/src/*`

What belongs here:
- daemon RPC request/result shapes the app must interpret deterministically
- stable error codes (spawn/resume failures, capability errors, etc.)

Example:
- `packages/protocol/src/spawnSession.ts` defines `SpawnSessionErrorCode` + `SpawnSessionResult`.

### 3) CLI agent catalog: `apps/cli/src/backends/catalog.ts`

This is the CLI’s explicit assembly of backends into a deterministic map:
- `export const AGENTS: Record<CatalogAgentId, AgentCatalogEntry> = { ... }`
- helper resolvers such as `resolveCatalogAgentId(...)`

True provider-specific backend folders live under:
- `apps/cli/src/backends/<agentId>/**`

Generic ACP runtime/catalog machinery lives under:
- `apps/cli/src/agent/acp/**`
- `apps/cli/src/agent/acp/catalog/**`

That split is intentional:
- `apps/cli/src/backends/**` is for provider-owned implementations
- `apps/cli/src/agent/acp/**` is for provider-agnostic ACP plumbing
- built-in generic ACP agents such as Kiro are declared in `@happier-dev/agents` and consumed by the generic ACP layer

### 4) App agents catalog: `apps/ui/sources/agents/catalog/catalog.ts`

This is the app’s single public surface for screens:
- screens import from the `@/agents/catalog` entrypoint backed by `apps/ui/sources/agents/catalog/**`
- it composes:
  - **core registry** (`registry/registryCore.ts`) for identity + app config
  - **UI registry** (`registry/registryUi.ts`) for assets/visuals (lazy loaded for Node-safe tests)
  - **behavior registry** (`registry/registryUiBehavior.ts`) for provider-specific hooks

Provider code lives under:
- `apps/ui/sources/agents/providers/<agentId>/**`

---

## App registries (mental model)

There are three layers inside `apps/ui/sources/agents/`:

1) **Core registry** (`registry/registryCore.ts`)
   - identity + app-facing config (translations, settings gating, permissions, connected service UX, resume config, etc.)
   - consumes canonical ids from `@happier-dev/agents`

2) **UI registry** (`registry/registryUi.ts`)
   - app-only visuals (icons, tints, avatar overlay sizing, glyphs)
   - imported lazily by the catalog entrypoint so Node-side tests can import `@/agents/catalog` without loading native assets

3) **Behavior registry** (`registry/registryUiBehavior.ts`)
   - provider-specific hooks for:
     - experimental resume switches,
     - runtime resume gating/prefetch,
     - preflight checks/prefetch + issues,
     - spawn/resume payload extras,
     - spawn env var transforms,
     - new-session UI chips + options.

---

## Capabilities + checklists contract (CLI ↔ app)

### Capability id conventions (CLI)

Defined/used in the CLI capability system:
- `cli.<agentId>`: base “agent detected + login status + (optional) ACP capability surface” probe
- `tool.<name>`: tool capability (e.g. `tool.tmux`)
- `dep.<name>`: dependency capability (e.g. `dep.codex-acp`)

In development source, `tool.executionRuns` uses the execution-run backend registry
to decide which built-in Agents can run in the background. It reports an explicit
unavailable entry for each Agent without an execution-run factory. The review
picker treats omitted entries as unknown for older capability responses.

### Agent CLI updates (`cli.<agentId>`)

Every `cli.<agentId>` capability is wrapped by `apps/cli/src/capabilities/cliUpdate/providerCliUpdates.ts`, so update behavior is provider-agnostic and driven by catalog facts in `packages/agents/src/providers/providerCliRuntime.ts` (`managedInstall`, `npmPackageName`, `nativeUpdate`):

- Detect, when the CLI is available, adds `installSource` (`managed | native | npm | pnpm | bun | brew | other`), `updateSupported` and `updateCommand`. The single classifier is `classifyProviderCliInstall` (`packages/cli-common/src/providers/update.ts`). It attributes the exact executable the capability reports. `native` requires a real executable file at or under a catalog `nativeUpdate.installPaths` entry relative to the canonical home. Proven package-manager ownership takes priority. A vendor npm package path or a Windows npm shim next to `node_modules/<pkg>` identifies an npm-family install. A Homebrew install resolves to a `Cellar` or `Caskroom` keg. An executable directly under the configured `PNPM_HOME` can still be attributed to `pnpm` with a command for the user to run, even without package ownership evidence. Other unproven installs are `other`, with no command.
- `includeLatestVersion: true` adds `latestVersion: string | null`: the newest version this install's owner would install now. The source is the managed owner's source (GitHub latest release for `github_release_binary`, npm for `managed_package`), else the vendor npm package. For a Happier-managed `managed_package` install, it follows the managed pnpm's release-age rule (`readManagedPnpmMinimumReleaseAgeMs`: the configured `minimumReleaseAge`, else that pnpm's built-in default, 1 day from pnpm 11). That makes it the newest stable version up to npm `latest` that is at least that old. npm, native and other installs report the registry's own `latest`. `null` means there is no source or the lookup failed. The cache is keyed by that policy. Successes are cached per daemon for the installables update-check interval (`HAPPIER_INSTALLABLES_AUTO_UPDATE_CHECK_INTERVAL_MS`). Failures are not cached, and `bypassCache` refetches.
- Update action: `install` with `{ intent: 'update', allowVendorRecipeExecution? }`. A `managed` install is reinstalled through the managed install owner. A `native` install runs the vendor updater (`claude update`, `codex update`, `opencode upgrade`, `agent update`) on the resolved executable, and only with `allowVendorRecipeExecution: true` (the UI's confirmation). Every other owner returns `update-not-available`, and its message includes the owner's command. Happier never spawns a package manager. The action succeeds only when a fresh detect reports a different version. That re-read uses the snapshot's slow-probe budget (`verifyVersion`), so a slow `--version` is not mistaken for "no version". If the version is unchanged because the managed installer's release-age rule still holds the newer version, the error is `update-held-by-release-age` (for example "0.24.6 is less than a day old; Happier installs it once it's a day old."). Otherwise it fails with `update-not-verified`.
- Old daemons do not report these fields. Clients must offer the update action only when `updateSupported === true` is present, because an old daemon ignores `intent` and runs a plain install.

### CLI inventory version reuse (development source)

`apps/cli/src/capabilities/snapshots/cliSnapshot.ts` owns the daemon's CLI inventory.
After the ordinary snapshot expires, recognized native installations can reuse a
successful version while the real executable's filesystem identity is unchanged.
Eligibility uses the existing install classifier and native executable headers;
opaque scripts, package-manager shims and unclassified overrides keep probing.
Concurrent ordinary version probes share the existing bounded execution path.
Explicit `bypassCache` and `verifyVersion` requests always probe afresh, and
invalidation retires pending observations so they cannot restore stale facts.
Banners from failed executions remain best-effort metadata for that observation,
but are not retained as version facts. This is development-source behavior,
with no new request fields or persistent storage format.

### Checklist id conventions

Checklist ids are treated as stable API between daemon and app:
- `new-session`
- `machine-details`
- `resume.<agentId>`

### Native resume identity publication (development source)

A newly allocated native id is not necessarily a resumable session. Claude's
`SessionStart` can precede its transcript, and Codex's `thread/start` can precede
native rollout materialization. The CLI's shared
`session/metadata/sessionIdentityPublication.ts` rule preserves explicit existing
resumes but publishes fresh identities only with Agent-native resume evidence:
a matching Claude transcript, or an accepted Codex turn/native attachment
materialization. Observed ids remain available inside the live runner for hook
and transcript correlation while provisional.

Both Claude terminal modes use the transcript scanner to request a new proof
check when the first matching native record arrives for a trusted session. The
unified terminal can do this after `UserPromptSubmit` has already confirmed the
first prompt. The session metadata writer validates the native file before
publishing the id and path together.

This changes publication timing, not the recorded identity format or resume
failure policy. Established identities are retained; unavailable native state
still fails closed without starting a replacement conversation or consuming the
queued prompt. These are development-source contracts, not loaded-runtime or
release validation claims.

### ACP resume (static policy, runtime negotiation)

We do **not** launch an ACP subprocess merely to probe `loadSession` support in normal UI/CLI flows.

Instead:
- resume eligibility is driven by the selected backend's static agents-catalog `supportsLoadSession` declaration
- when a declared-capable backend is actually resumed, its ACP `initialize` response must also negotiate `agentCapabilities.loadSession`; a mismatch fails before `session/load`
- explicit “resume inactive session” is **fail-closed**: if `loadSession` fails, we surface the error instead of silently starting a fresh vendor session
- any ACP capability probing (e.g. `includeAcpCapabilities`) is reserved for opt-in diagnostics / e2e probes, not day-to-day UX

In development source, the custom ACP backend editor exposes **Supports session resume**, which writes the existing boolean `capabilities.supportsLoadSession` declaration. It defaults to disabled. Enable it before starting a session with an agent that supports `session/load`; the runtime publishes `customAcpSessionId` only when both the declaration and the negotiated capability allow it. Changing the declaration does not recover a missing provider session id from an older session. The setting does not bypass backend identity, enablement, or handshake checks.

In development source, the editor also exposes **Supports messages during a turn**, which writes the optional boolean `capabilities.supportsInFlightSteer`. Absent or `false` keeps in-flight steering off, as for settings saved before the field existed. When it is `true`, `createConfiguredAcpRuntime` enables `inFlightSteer`, and `AcpBackend` sends a steered message as a second `session/prompt` in the running turn. ACP has no capability to negotiate this, so the declaration is the only gate. The earlier prompt's response can leave the turn open while the steer runs. Delivery settles from the steer’s own response. JSON-RPC request validation can return it to Pending for retry. A refusal, cancellation, or other unconfirmed response keeps delivery uncertain without ending a still-running primary prompt.

Interactive Custom ACP sessions enable ACP form elicitation through the same `AcpBackend` and `AskUserQuestion` path as built-in ACP sessions. The configured runtime and the catalog runtime for `happier customAcp` both opt in when launching an interactive session. For Custom ACP, execution runs, probes, and history replay keep the capability disabled.

Kimi Code discovery is a development exception for executable identity: current Kimi Code and legacy Python `kimi-cli` share the command name and cannot be distinguished by version ordering. Its provider-owned discovery uses a no-auth `initialize` fingerprint (including close/delete/fork and SSE), honors explicit executable overrides, and refuses unknown or legacy launches. This does not create a second resume policy. Probe cache identity includes the effective process environment, hashed in memory to avoid retaining credentials in cache keys.

In development source, the shared ACP catalog maps Happier’s **Default**, **Safe YOLO**, and **YOLO** to Kimi’s native `default`, `yolo` (Ask When Needed), and `auto` (Never Ask). New, loaded, forked, and reopened sessions apply the selected approval mode before accepting prompts. Automatic approval modes require the live ACP advertisement. Kimi Code 2.8.1 and 2.9.0 both advertise them.

For Kimi Code 2.9.0 and newer, the Mode picker offers **Build** and **Plan** when the session advertises Plan. Approval modes belong to **Permissions**. Kimi enters Plan with manual approval and stays manual if it continues work in the review turn. Kimi’s return to Build clears the applied Plan override, and Happier reapplies the selected permission mode before the next Build prompt. Model controls continue to come from the active session.

In development source, Kimi's ACP connection remains the execution and filesystem owner. A provider-owned reader of that same session's versioned wire journal supplies task-origin continuations omitted by Kimi 2.4.1's ACP stream. The supported journal protocol is 1.5; unknown protocols, replacement, truncation, and read errors fail the session. Historical records are skipped on load. The shared ACP turn owner captures permission context at admitted parent tool calls, registers their exact task descendants, and consumes each registration once. Continuations retain that context across intervening foreground turns and use the existing transcript, plan, activity, and terminal publishers. Native terminal records settle them after earlier updates; arbitrary late ACP chunks do not establish a new turn. Cancellation closes and reloads the native session, stopping pending tasks as well as active continuations. An idle detached shell alone does not create another activity owner.

In development, every Antigravity session, resume, execution run and probe runs the CLI's own ACP server (`agy acp`); the pinned `agy_acp_server` is retired. `backends/agy/acp/agyAcpLaunch.ts` owns the single launch decision. Machine login strips `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` from the child and passes a configured `GEMINI_HOME` as `--gemini-dir`. A launch carrying an Antigravity connected-service selection runs `--gemini-dir <materialized home> --app-data-dir antigravity-cli` with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` scoped to that child; without it an empty profile silently falls back to the machine keyring login. Only `agy` 1.5.16 and newer honor the variable (the first release binary containing it), so the launch hands the ACP backend an `admitInitializedAgent` check that rejects an older `agentInfo.version` after `initialize` and before any session request with a `ProviderCliVersionUnsupportedError`; machine-login launches get the same check at 1.5.1 (the 1.5.0 ACP server offers non-Gemini models only to allowlisted editors; a peer reporting no version is admitted); the primary-session classifier reports it as a `dependency_failure` issue (code `provider_cli_version_unsupported`) whose preview is the error's update message. A missing materialized home fails instead of using the machine login. Daemon admission runs `agy acp --help` for both. Every agy version floor (sessions 1.5.1, the 1.5.15 background-command change, connected accounts 1.5.16, `agy usage` 1.5.22) lives in `backends/agy/cliReleases.ts`. Processes Happier starts on its own (`agy acp --help`, the capability `--version` probe through the catalog `CliDetectSpec.probeEnv`, and the usage read) carry `AGY_CLI_DISABLE_AUTO_UPDATE=true` (`AGY_BACKGROUND_PROBE_ENV` in `agyAcpLaunch.ts`; agy ignores `1`), so a background check never starts agy's self-updater; sessions keep the user's own update behavior because Happier does not own the agy install and runs `agy update` explicitly. The path requires the requested ID to appear in `session/list` before `session/load`, because `agy acp` can otherwise accept an unknown ID and open empty history. When the requested ID is absent from `antigravity-cli/conversations` but present in the retired server's `antigravity-acp/conversations` in the same profile, launch copies its SQLite sidecars, `.meta` and `brain/<id>`, then the `.db` last (the CLI store's presence marker, so an interrupted import is retried), into the CLI store through the shared session-file import owner and loads it natively; sources stay, and an existing CLI copy is never replaced. A shared connected profile also finds the machine profile's retired store through its CLI conversations link. The retired store has no `annotations/`, so the CLI derives its own title for an imported conversation; Happier's session title is unaffected. Model application uses `session/set_model` when a session reports its config options without the provider's model option. Both kinds of login share one store layout, so session auth switching follows the shared-state rule (native↔connected and connected↔connected).

In development, Antigravity also declares ACP session listing (`sessionListing: 'supported'`, `sessionListingSource: 'acp'`) and conversation fork (`sessionFork.conversation`) in `packages/agents/src/manifest.ts`, so the generic owners serve it: direct-session browsing through `backends/directSessions/acpSessionListProviderOps.ts` (agy 1.5.20 and newer list only this CLI's conversations; older releases also list other Antigravity apps' conversations, which fail on the first prompt) and native fork through the daemon's `acp_fork_latest` route (`api/machine/rpcHandlers.ts`). `AcpBackend.forkSession` dispatches `session/fork` only when the live `initialize` advertised `sessionCapabilities.fork` (agy 1.5.23 and newer), else it throws `AcpSessionCapabilityNotNegotiatedError` before any request, and an explicit native fork request reports that refusal instead of degrading to Replay. For a parent bound to connected services, the daemon launches that fork agent inside the parent's connected-service materialization, resolved by the daemon's `resolveExistingStateEnvironment` handler (the same `resolveConnectedServiceAuthForSpawn` owner existing-state handoff uses, with the daemon's refresh coordinator and the Account's state-sharing policy); this is generic for every catalog ACP agent (agy, Codex ACP). If that materialization is unavailable the fork fails before dispatch rather than opening in the machine login (`auto` then falls back to Replay). Reopening an existing session is generic: `AcpBackend` uses `session/resume` (no history replay) whenever the live `initialize` advertised `sessionCapabilities.resume`, and `session/load` otherwise or when a caller needs the replayed history (`loadSessionWithReplayCapture(id, { historyRequired })`; the runtime asks for history only when importing it, sidechain import and other callers keep the default). Agents report their default model after either call (agy 1.5.25 does), so the runtime's existing startup re-application (`applyStartupModeOverride`, `applyStartupModelOverride` from session metadata, and the config-option synchronizer) restores the Session's mode, model and effort after every reopen. agy's `session/list` ignores `cwd` and answers every conversation in one page (1.5.25: 300, no cursor), so `AcpBackend.listSessions` drops listed sessions whose `cwd` names another folder (`normalizePathForComparison`); a session without a `cwd` is kept.

After a native prompt returns, an observed background tool can wake Antigravity and send further ACP updates or permissions. The shared ACP tracker keeps the original tool call open across prompt completion and publishes its eventual result under the same call ID. The Antigravity adapter keeps the continuation open across context-usage reports until it has seen assistant output and blocking tools have settled. Agy versions before 1.5.15 can leave ordinary commands with `WaitMsBeforeAsync` running after generation, so the adapter reads the connected peer's version from ACP initialization to identify those commands. Completion relies on a quiet period because the observed ACP stream carries no terminal event for autonomous work. A workspace `Stop` hook can resume execution after that period. The shared ACP backend captures the permission policy of each background task when it is admitted. Unattributed ACP tool approvals and filesystem writes inherit that policy only when all possible live owners share the current session policy; differing policies require an explicit decision. Composer permission changes apply immediately to the foreground turn, including its pending requests, while background and subagent work retain their admitted policy. A provider-abandoned permission is withdrawn when its tool call ends; a subagent request the provider still waits on is retained past foreground turn completion. A subagent launch whose child still works is held open like a running background tool, so the session stays busy and a continuation cannot time out while any launched (or re-messaged) child works; the adapter reads agy's parent inbox, child records, swarm board and roster when ACP shows the session moving on (usage reports, tool calls, config updates, a resumed turn) and closes each launch as its children stop. When the turn source attaches after a restart or session load, it reopens the cards of children agy still records at work as background tasks; agy's stopped notice on the next turn settles them cancelled. Usage published by the shared ACP backend carries `modelId` from the provider turn source's `readExecutedModelId` when ACP names none; agy implements it by following the session's `transcript.jsonl` (the latest `PLANNER_RESPONSE.model` since the last user input).

Account-usage reads (development): every connected service whose quota/usage Happier reads itself declares it once, on the agent that owns the reader, in `connectedServices.accountUsageReads` (`packages/agents/src/manifest.ts`): `{ serviceId, defaultEnabled, confirmBeforeEnabling, learnMoreUrl? }`. claude declares `claude-subscription` and codex `openai-codex` (default on, no dialog); gemini declares `gemini` and agy `antigravity` (default off, confirm dialog, agy with Google's FAQ link). `createConnectedServiceQuotaFetchers.test.ts` fails when a catalog reader's service has no declaration. `packages/agents/src/connectedServices/poolConsent.ts` owns the rule. The switch value is the account setting `connectedServicesAccountUsageReadsByServiceIdV1[serviceId]`, else a released 0.2.23 per-agent value `connectedServicesAccountStatusByAgentIdV1[agentId]` of an agent declaring the service (read-only fallback), else `defaultEnabled`. Reads are allowed when the switch is on, or, for a default-off service only, when the account is a pool member; for a default-on service off stops reads for pool members too. The CLI host asks one function, `daemon/connectedServices/consent/isConnectedServiceAccountReadConsented.ts`, from the quota coordinator (which drops unconsented bindings before any credential read or fetch, reads pool membership only for default-off services the switch has not already consented, returns an empty `complete` group probe when reads are off so selection proceeds on runtime evidence and classified failures, and pauses polling of an account whose backoff reaches its cap until next use or a forced refresh), and the runtime-auth `probeQuota` adapters. Runtime-event snapshots (for example Claude `rate_limit_event`) are not reads and are never gated. The coordinator also skips an account's endpoint poll while the daemon holds a fresh runtime-event snapshot for it (an entry in the runtime quota snapshot store or the profile's account-usage record whose source classifies as `runtimeSignal` through `accountUsage/fromConnectedServiceQuotaObservation.ts`; its own reads keep the persisted-snapshot path) under the same freshness budget as a persisted snapshot (`staleAfterMs`, at least the fetcher's `minPollIntervalMs`); forced refreshes still poll. The UI renders one switch per declared service generically (`components/settings/connectedServices/consent/**`) on the service's detail page and on the declaring agent's settings page, and shows the declared confirm dialog before turning on a `confirmBeforeEnabling` service or creating its pool. Antigravity quota comes from the installed CLI (`agy usage --json`, agy 1.5.22+, `backends/agy/connectedServices/quotaFetcher.ts`) with a throwaway `HOME`/`USERPROFILE` holding only the account token under `.gemini/antigravity-cli` and file-only token storage (top-level agy ignores `GEMINI_HOME`; environment from `buildAgyAccountProbeEnv`, token file from `writeAgyNativeTokenFile`, both shared with session materialization). An older or unrecognized `--version` fails the read before any token is written with `providerCode: 'agent_cli_update_required'` (`provider_backoff`), and agy's `please sign in` refusal is an `auth_failure` that takes the coordinator's refresh-probe path; Happier no longer calls `onboardUser` or reads Antigravity quota over HTTP. Quota model families: agy meters each model group apart (Gemini vs "Claude and GPT"), so the `accountUsageReads` entry may declare `modelFamilies: [{ id, modelIdPrefixes }]` (agy: `gemini` ← `gemini-*`, `3p` ← `claude-*`/`gpt-*`); the fetcher sets meter `modelFamilies` from the bucket id prefix (`gemini-weekly`, `3p-5h`), `packages/agents/src/connectedServices/quotaModelFamilies.ts` maps a model id to its family, and protocol `isConnectedServiceQuotaMeterApplicableToModel` is the one predicate the composer gauge uses (exact `modelId`, else declared family, every family while the model's family is unknown). Account pages, pool ranking and recovery stay account-wide: pool member quota state is one account projection, so an exhausted Gemini group still counts against the account there. Happier makes no Antigravity entitlement request: a verification link comes only from the failure evidence below.

Turn failures: `agy acp` sends no structured error for a failed turn; it streams one assistant chunk `⚠ <error>` and ends the prompt with `end_turn` (observed on 1.5.18), except an exhausted quota, which the CLI ends with the ACP stop reason `refusal`. The provider-neutral ACP turn hook `classifyAssistantTurnFailure` (`agent/acp/runtime/createAcpRuntime.ts`) receives the turn text, the stop reason and the provider session id. `backends/agy/connectedServices/classifyAgyRuntimeFailure.ts` classifies a `refusal` or a terminal failure chunk. After assistant prose, a terminal-looking line without a `refusal` is checked against the current turn's native error record. If the store is readable and has no current error record, the turn completes normally without an automatic continuation. If the store is unreadable, Happier keeps the warning in the transcript and surfaces a generic failure. That warning alone cannot trigger account recovery, automatic quota waiting, or turn continuation. The evidence is the chunk plus the error agy recorded for the turn, read-only from the conversation's own CLI store (`backends/agy/acp/readAgyTurnErrorRecord.ts`: `<profile>/antigravity-cli/conversations/<id>.db`, the last error step, type 17, after the latest user-input step, type 14, that no planner response, type 15, followed; other bookkeeping steps may trail it; observed on 1.5.x). Invalid API key (`reason:API_KEY_INVALID`, observed) is an authentication failure; `Individual quota reached.` (observed), `You have exhausted your quota on this model.`, the ErrorInfo reason `QUOTA_EXHAUSTED` (Go-map or recorded JSON body, observed), a `RESOURCE_EXHAUSTED` status and a `refusal` are a usage limit, with the reset from the shared `parseProviderResetAt` (`quotaResetDelay`, `retryDelay`, `quotaResetTimeStamp` or `Resets in`, Go duration syntax); the empty prepaid wallet is a plan failure; identity verification (`VALIDATION_REQUIRED`) is `validation`, with the recorded ErrorInfo `validation_url` (or a printed Google link) as the issue action; the Terms of Service block is `account_disabled` with its appeal link. Any other failure fails the turn unclassified, which the shared runtime-issue classifier surfaces as a provider error. An upstream 404 (`NOT_FOUND (code 404)`, one local sample) after the model had already written output in the turn, typically right after a mid-turn steer, is transient: the classifier attaches `turnFailureContinuation` (`agent/runtime/session/recoverableTurnFailurePolicy.ts`), and the provider-neutral ACP runtime continues the turn once instead of failing it. `AcpBackend.setFailedTurnContinuation` keeps an answered turn open while the runtime decides; the runtime re-runs `classifyAssistantTurnFailure` (which also receives the whole turn's output, `turnText`), asks `resolveRecoverableTurnFailureRetryDecision` (budget one per turn, prompt `GENERIC_CONTINUATION_RESUME_PROMPT`), logs, posts the provider's notice ("Continued after a temporary Antigravity error.") as a session event, and the backend sends the continuation through the in-flight steer path. The continuation's own answer settles the turn: a second failure, a 404 before any output (unknown or unentitled model) or any other failure fails the turn as usual, and a continuation the provider refuses settles the turn on the original failure. Connected-account failures are reported to daemon recovery with the classification the turn carried; without a verification link the session is told to verify with Google in the Antigravity app or `agy`. The selected account's quota probe still reports exhaustion independently. Two prompt facts in `AGENTS_CORE`: `connectedServices.accountSlashCommands` (agy `/login`, `/logout`) are answered by the standard prompt loop (`agent/runtime/providerAccountSlashCommands.ts`) with a notice and never sent or steered to the agent, because they would change its sign-in underneath Happier's account state; `promptSlashCommandsRunAnywhere` (the agy built-in commands; agy 1.5.25 runs any known command, built-in or skill, found anywhere in every prompt) declares that Happier-authored prompt text must keep commands inert. The one transform is `agent/runtime/prompt/happierAuthoredPromptText.ts` (U+2060 after the slash of the declared commands plus the commands the live session advertised in `metadata.slashCommands`; paths such as `/tmp` and other `/word` text keep their bytes; `resolveAgentPromptSlashCommandsRunAnywhere` in `packages/agents`). It is applied to the replay seed (`buildProviderPromptWithReplaySeed`), to the relayed-message, Session-reference and provider-context blocks of `resolveProviderPromptForDispatch` (every send and steer), to the fresh-session system prompt the prompt loop prepends, and to every prompt sent to a catalog execution-run backend (`createCatalogDefinedExecutionRunBackendFactory`: run instructions, ephemeral tasks), all keyed by the receiving agent. The user's own typed message is never transformed, so a command they type keeps its meaning. Steering: agy answers the steered prompt with `end_turn` at once but keeps streaming the reply it was writing, ends it with a `usage_update`, then answers the steer (1.5.25). The catalog fact `runtimeInput.inFlightSteerReplyBoundary: 'usage_report'` makes the generic ACP runtime close the assistant row at that usage report instead of at the steer, so the first reply keeps its tail and the steer's answer starts a new row (when a reply has streamed and already reached its usage report, the row closes at the steer as before; a steer that arrives before the reply starts waits for the usage report that ends that reply, skipping the empty one agy sends at turn start). Auto-review: in accept-edits mode agy puts `_meta.antigravity.autoReview` (`{ decision: approved|escalated, mode, trigger?: { type } }`) on a call's `pending` update and on its `session/request_permission`; the agy transport's `readToolCallAutoReview` hook projects it to the provider-neutral `AcpToolCallAutoReview`, which the ACP tool-call lifecycle keeps on the call and publishes as `_acp.autoReview`; the UI tool header shows auto-approved or asked (with the no-matching-rule reason). agy's `update_steps` checklist, a generic `Run update_steps` call with `{ steps: [{ title, status }] }`, is named `TodoWrite` by its transport (`backends/agy/acp/transport.ts`) and read by the shared todo family. Model controls are provider-owned (`backends/agy/acp/modelControls.ts`): the standard `model` config option carries model families and `thought_level` the effort, while the legacy `models` list repeats each family per effort. The adapter projects families with the current effort control, applies models through `session/set_config_option`, maps saved `<family>-<effort>` ids to family plus `thought_level`, and maps the provider-neutral `reasoning_effort` override to `thought_level`; catalog-defined execution runs receive the same resolvers. Released clients still detect and prewarm `dep.agy-acp-server`; the daemon answers that id as installed with a no-op install.

The development Antigravity connected-service adapter writes the CLI consumer token envelope to `antigravity-cli/antigravity-oauth-token` through the codec shared with the native credential reader, and returns the selected profile's durable home (`GEMINI_HOME` in the materialized env) through the existing materialization result, including when that profile is a pool member. It uses the existing destination lock and validates group currentness before writing credentials, with the same profile identity used to resolve the home. A superseded selection returns a blocking diagnostic without replacing the current credential files. Probe materialization uses the passed temporary root and isolated configuration/state. The common materialization and descriptor/import owners retain lifecycle and adoption authority; the adapter has no old-attempt-root adoption flow. That AGY connected-home transition is unreleased, while same-account history preservation in the durable home has owner-test coverage. Authenticated continuation and the evolved 0.3 selected-account-home contract remain pending integration validation.

### Native-login import

Native-login import in development uses each cloud-connect catalog target's optional `importSources` and `importCredentials` hooks. `runConnectedServiceImport` admits the selected service and the relay's revision-guarded write capability before invoking a provider reader, normalizes its result through the existing OAuth credential-record builder, and stores it through `storeConnectedServiceCredentialForAccount` with `same_account_or_empty`. The CLI and `daemon.connectedService.import` consume that same owner; the machine response contains status and source/profile identifiers, never credential material. There is no shared mandatory refresh or native credential write. Provider readers retain authority over native file/Keychain/keyring selection. A lost storage acknowledgement is `storage_result_unknown`, requiring profile reconciliation before another import; the app holds imports and uses its existing profile refresh path. Owner and rendered tests cover these contracts; actual native-platform reads and authenticated imported-account launches remain unverified.

### ACP session listing (resume-only candidates)

Agents whose ACP server advertises `session/list` expose their own sessions as **resume-only** candidates through the existing direct-sessions RPC family, using the generic `{ kind: 'acpSessionList', cwd? }` source instead of a provider-owned session store.

- Static policy: `isAcpSessionListingDeclared(agentId)` in `packages/agents/src/acp.ts` — true only when the manifest declares both `sessionCapabilities.sessionListing: 'supported'` and `sessionListingSource: 'acp'`. Generic and provider-owned ACP catalog entries project that same declaration into `getDirectSessionProviderOps`; the UI default behavior adds the browse source under the same declaration. No shared code branches on agent ids.
- Runtime authority: `AcpBackend.listSessions` checks the negotiated `agentCapabilities.sessionCapabilities.list` from `initialize` and fails with `AcpSessionCapabilityNotNegotiatedError` before dispatching `session/list`; the daemon reports it as `provider_unavailable`.
- UI/daemon compatibility: the canonical UI machine-direct-sessions operation probes `daemon.directSessions.acpSessionList.capability.get` before requesting candidates. The capability covers the resume-only source kind. The picker offers an update when the selected daemon predates the capability or rejects the candidate request for a newer provider ID. See [ACP session-list browse source](./compatibility.md#acp-session-list-browse-source).
- Candidates are opaque provider identifiers preserved byte-exactly after nonblank validation, plus title/cwd/updatedAt. They feed the new-session **resume** picker only. Transcript paging, activity, follow leases, linking and takeover are intentionally absent for this source (optional members on `DirectSessionProviderOps`), and `listDirectBrowseProviderIds()` excludes `resumeOnly` browse sources so the link/open browse list never offers them.

### Direct-session local history

The optional `DirectSessionProviderOps.retention` member handles the machine-scoped
`daemon.directSessions.retention` RPC. Claude uses the daemon-validated config
source and its existing settings lock and atomic editor. The direct write checks
managed settings and the released account preference before publishing an edit.
The app's Local History settings lists providers with a `localHistory` capability
in the UI agent registry. The capability supplies the RPC source and account settings route.

In 0.2, the Claude local-history operation owns Keep, Let go, and due-session
reads. Keep changes the transcript's modification time and records the original
activity and filesystem-confirmed timestamp in the Machine's server-scoped
`daemon/agent-sessions-kept.json` file. Let go removes the record. A due read
checks the kept entries' file metadata and removes records for missing or
changed transcripts. The daemon publishes the earliest seven-day notice in
Machine `daemonState.keptDueAtMs`. The session-list footer and the Local history
settings read due sessions on demand. The footer gives the cloud notice priority.

Codex transcript paging and browse metadata recognize both rollout formats and
prefer the plain file when both variants exist. Direct paging uses a private
seekable decode for compressed rollouts and retains the provider file identity in
its cursor. The active follow lease reuses a decode while the source version
matches and releases its scratch files on detach. Native history still owns
paginated rollouts with a history base.
- `session/close` is dispatched at `AcpBackend.dispose()` for the active session when negotiated, so agents that own session resources beyond the local process release them. When the live handshake also negotiates `session/delete`, the resume picker advertises a provider-owned candidate action and dispatches exactly one generic delete request after destructive confirmation. Agents that omit the capability remain valid and see no delete action; deleting a persisted Happier session never deletes the provider-owned candidate.

### Dynamic model lists

Whether a provider's model list is resolved at runtime is one catalog fact:
`AGENT_MODEL_CONFIG.<agentId>.dynamicProbe` in `@happier-dev/agents`.

- `'static-only'` — the curated `staticModels` list is the whole truth. The app does not run the
  preflight models probe and ignores any `sessionModelsV1` the session publishes.
- `'auto'` (default when omitted) — the app runs the preflight models probe on the new-session
  screen and on demand in an existing session's engine details, and consumes the runtime's
  `sessionModelsV1` list. These readers share this flag.

Model discovery is owned by `apps/ui/sources/sync/ops/modelDiscovery.ts`, shared by the picker
hook and voice catalog requests. Its existing persistent probe cache serves stale choices while
revalidating; failed refreshes retain the last successful observation and its timestamp. Discovery
is scoped to the machine/server, backend target, working directory, profile, runtime and connected
service context. Existing-session details probe only while mounted, including inactive sessions;
refreshing choices does not resume the session or claim that a requested model has been applied.

Manual refresh passes `bypassCache` through the capability RPC and generic probe to provider-owned
caches. Results distinguish the successful observation time (`observedAt`) from a failed latest
attempt (`refreshError`). This prevents a daemon cache hit or failed refresh from acquiring a new
24-hour success lifetime in the UI. Older daemons safely ignore the optional bypass parameter but
cannot guarantee a forced provider refresh; both client and daemon must support it for that behavior.
Successful empty catalogs remain authoritative, while an unavailable observation retains previous
choices or the curated fallback. A stale catalog's omission is not rejection of an already requested
or applied model.
Runtime catalog timestamps describe model-list observations. Current-model-only updates preserve
that timestamp, so applied-model telemetry cannot make an old list override a newer probe.

A provider that publishes `sessionModelsV1` from its runtime and is left on `'static-only'` has an
active producer with its consumer gated off — the published list is silently discarded. Flipping
that flag is a user-visible change: the app switches to the dynamic row builder, which carries less
per-model metadata than the static one, so audit what the dynamic path drops before flipping.

Dynamic providers whose runtime starts lazily (Pi starts its process on the first prompt) publish
`sessionModelsV1` only after that first prompt, so the in-session model picker would offer nothing
but the current model and freeform custom until then. To close that window, the new-session screen
seeds the server-persisted `sessionModelsV1` from the wizard's own preflight probe at spawn
(`sync.publishSessionModelsSeedToMetadata`, wired in `useCreateNewSession`). The seed is
deliberately seed-only: if the runtime has already published for this session, the write is a
no-op, and the runtime re-publish stays authoritative. It only applies to `dynamicProbe !==
'static-only'` agents with no curated static list, and to built-in-agents spawns (not ACP custom).

Pi's preflight probe waits for its asynchronous registry refresh within the
existing probe deadline. A pending request is not an empty successful catalog. Session refresh uses
the same machine probe, so discovering choices does not require sending the first prompt to Pi.
When an agent provides a raw preflight models hook, that hook owns discovery and its fallbacks;
failure retains the last good result instead of starting another generic backend probe. Cursor's
CLI fallback lives inside its raw adapter. Agents without a raw hook retain generic discovery.

In development source, Codex app-server preflight reads the working directory's effective
`model_reasoning_effort` via `config/read`. The applicable model's **Thinking** control uses
that value when the model advertises it. During a session, **Default** collaboration carries
the effort Codex reports when opening the thread. An explicit Happier selection takes
precedence.

ACP publication distinguishes a complete catalog (including `[]`) from a current-model-only
update. Complete observations replace membership in both metadata aliases; partial current-model
updates preserve the existing catalog and its observation time. Producers can supply the original
`observedAt` when reprojecting options in a previously observed catalog; this does not renew its
freshness. Config-derived model catalogs use
the same distinction. Cursor's backend owns its merged standard/proprietary catalog, so the generic
config publisher does not publish a competing standard-only list.

Pi catalog discovery (development source) runs through a shared extension inside the selected Pi
process. Preflight uses a no-input, no-session print invocation; runtime refresh runs in the background
on Pi's session-start event. Both await the same authenticated Pi model registry refresh before
publishing structured descriptors, preserving upstream names and reasoning support. The runtime's
early `get_available_models` snapshot is not a new catalog observation. Explicit refresh passes
`force` to Pi's existing registry; ordinary refresh retains Pi's cache policy. Only providers with
configured auth are refreshed, and the preflight uses the same broker-extension arguments as the
session launcher. No Happier-side provider catalog HTTP client or extra catalog cache is added.
Offline or failed discovery does not create a fresh observation. Older Pi refresh APIs without a
completion receipt return structured local choices through the existing static/error fallback;
these cannot replace a previous successful dynamic observation. The shared discovery resource
retains its last good result and exposes the failure.
The preflight subprocess remains bounded by the containing probe deadline and cannot send a prompt
or resume the user's session.

The installed Pi 0.84.4 registry has an upstream limitation: a refresh superseded by another internal
refresh can return a successful receipt before its replacement completes. Happier uses the public
registry contract and cannot detect that case reliably; no private-registry workaround or additional
retry loop is added. Correcting that receipt at Pi's refresh owner is required for a complete freshness
guarantee under concurrent internal refreshes.

OpenCode preflight, runtime selection and compaction share the provider's model-eligibility rule:
an active text-input model is selectable without requiring tool support. Successful empty inventories
replace old choices; failed or malformed inventories retain the last successful observation.

A provider with both surfaces needs **one owner** for the model list. Claude's is
`apps/cli/src/backends/claude/models/resolveClaudeModelCatalog.ts`: the preflight probe adapter and
the in-session `sessionModelsV1` publisher both read it, so the two pickers cannot disagree about
which models exist or which effort tiers they report. Its provider-owned cache identity is the
normalized endpoint, credential kind, and full SHA-256 credential hash, plus the pinned certificate
fingerprint for a gateway sign-in. A warm cache entry avoids a
network request; a cold session start may fetch the catalog before publishing the resolved models.
In development source, the same target resolver reads user-scoped Claude Code `apiKeyHelper`
settings and executes the configured shell command when the canonical launch settings-source policy
includes `user`. Explicit auth tokens/API keys precede the helper; `CLAUDE_CODE_OAUTH_TOKEN` and saved login follow it. The existing
`ANTHROPIC_OAUTH_TOKEN` bearer alias remains supported. A configured helper failure is terminal
for credential selection: it cannot substitute another account. Without caller cancellation, this
unavailable target returns the built-in catalog for the current call and leaves cached observations
untouched. Malformed JSON, non-object user settings roots and non-string helper settings are
skipped, matching Claude Code's non-interactive settings loading. Project helpers are not executed without
Claude Code's workspace-trust decision. The helper receives the effective profile/session
environment and selected session directory, and its credential kind and value remain part of the existing endpoint-scoped cache identity. Helper, HTTP
and installed-runtime parser phases share the caller's deadline, cancellation and owned-resource
cleanup. Helper output uses both API-key and Bearer headers without the subscription OAuth beta
header. Custom endpoint path prefixes are preserved, while saved subscription credentials remain restricted to Anthropic.
The saved enterprise-gateway sign-in takes precedence over an earlier saved Claude.ai login.
The resolver selects between them from the same keychain item or `.credentials.json`. That gateway token is used only with
the gateway URL stored beside it, and only when `ANTHROPIC_BASE_URL` is unset or names the same
origin. It is sent as `Authorization: Bearer` without the subscription OAuth beta header, over a
connection whose leaf certificate matches the SHA-256 fingerprint Claude Code pinned for that host
in `gatewayTrust`. The standard chain and hostname checks still run, each request does a fresh
handshake so session resumption cannot skip the pin, and the request is not routed through an
HTTP(S) proxy. A sign-in with no pin, a non-https URL, or a passed `expiresAt` is not used; the
resolver never refreshes it or substitutes a previous Claude.ai login.
Saved-login reads, including the macOS keychain commands, run inside the discovery deadline and
are cancelled with it.
For Claude, a successful account response is authoritative for membership and API capability/context
facts; curated rows only enrich matching ids and serve as the fallback before the first success. A
later failed refresh retains the bounded last successful account snapshot, serves it during the
failure cooldown, and retries discovery after that cooldown without replacing it on repeat failure.
The session publisher combines the latest catalog contribution with the latest Agent SDK
contribution; historical persisted unions do not establish current membership. Replacing a
contribution removes its withdrawn rows and optional controls.
Effective-current-model observations supply the selected model's context facts through that same
reconciler without granting historical catalog rows membership again.
In development source, observed reasoning effort follows that same current-model contribution:
statusline reports, verified terminal-control results, and explicit SDK/legacy launch effort after
successful provider initialization update the active control value. Catalog refreshes preserve that
observation without renewing catalog freshness or treating a pending metadata request as applied.
When no effort has been observed, the existing catalog default remains a control fallback rather
than a verified runtime observation. Override retirement uses the same alias-aware model support
policy as launch, so a missing bare-alias catalog row cannot erase a supported request.
In development source, explicit Claude effort selections remain explicit in native launch flags,
Agent SDK options, and launch hashes even when they equal the catalog default: resumed sessions
and native user settings may have a different effort. The unified terminal verifies startup effort
through its existing runtime controller before committing that selection. Model changes and
ultracode-off controls carry the selected effort so native history cannot substitute another level.
Effort tiers are resolved once when the session mode is built and travel on the mode, so spawn-time
resolution and launch-option hashing see the same value and hashing stays pure.

Claude dynamic discovery is one canonical allow/deny decision at that catalog owner. The account
setting `claudeDynamicModelProbeEnabled` defaults to `true`; setting it to `false`, or setting
`HAPPIER_CLAUDE_DYNAMIC_MODEL_PROBE_ENABLED=0` in the CLI/daemon environment, returns the static
catalog before resolving any credential or reading the provider-owned cache. The environment value
is a local kill switch and cannot re-enable discovery after the account setting disables it.

Provider-owned probing:
- The CLI capability RPC resolves the selected backend profile once before any model, mode, or
  config-option or native-catalog probe. It uses the same profile environment and Saved Secret resolver
  as session startup, layers selected session environment overrides, then prepares connected-service
  materialization. A native-catalog request with an explicit GUI-materialized environment map uses
  that map as the profile authority, including an empty map for machine-environment secret choices.
  Provider adapters consume the
  resulting `processEnv`; they must not rebuild a competing profile environment from ambient state.
- In development source, adapters declare selected-account preparation for each discovery method:
  `provider-owned` resolves credentials inside its account-aware owner, `materialized-env` uses
  the shared materializer, and `not-required` describes authentication-independent static data.
  Claude model discovery uses its account-aware model catalog; its modes and config-option queries
  return static data without launching Claude. Gemini ACP discovery uses the selected materialized
  OAuth account. Its runtime auth owner excludes ambient API-key, Vertex and gateway controls when
  that exact connected account is selected; native API-key launches retain their normal behavior.
  Materialized probes pass `materializationPurpose: 'probe'` through the common owner. Provider
  materializers consume that purpose to isolate config and state in the temporary probe root
  without adopting persisted provider state.
- Implement the probe in `apps/cli/src/backends/<provider>/preflight/**` and register it through
  `getPreflightSessionControlsProbeAdapter`. Type it as `PreflightSessionControlsProbeAdapter` —
  that is the shape the caller invokes, and its params carry `connectedServices` and
  `accountSettings`. Typing it as the narrower `PreflightModelsProbeAdapter` compiles but silently
  drops those inputs.
- Set `resolveModelsProbeVariant` on the catalog entry whenever the probe result depends on
  something other than the agent id — runtime flavor, auth method, or the bound connected account.
  The returned string partitions the probe cache; without it, results computed for one account or
  runtime mode are served to another. Codex uses this generic cache variant; Claude instead declares
  provider-owned caching and keys its catalog by the effective endpoint and credential identity.
- Model probes fail closed to the static catalog. A probe that cannot authenticate returns `null` rather than
  probing with whatever credential happens to be in the daemon's environment.

In development source, `capabilities.invoke` exposes `probeCatalogs` on each CLI capability through
the same preflight adapter. Its `PreflightSessionCatalogsV1` result separates native slash commands
from typed skills, with explicit support flags and normalized items. Codex app-server reads
`skills/list` without starting a thread; OpenCode V1 server reads native command and skill endpoints
using a temporary managed server; Claude initializes its native command catalog; Pi uses
`get_commands` in ephemeral RPC mode. ACP transports observe `available_commands_update` after
an ephemeral provider session opens, without submitting a prompt. A slash skill is still a slash
command unless the transport exposes a typed skill catalog. Unavailable discovery returns
`preflight-catalog-unavailable`, allowing recovery rather than presenting it as unsupported.
Concurrent requests share one preflight launch only when their complete resolved launch scope
matches; the composer lifecycle owns the successful selection snapshot.

Catalog requests use one deadline for account settings, profile and connected-account preparation,
backend readiness, and native discovery. Expired or cancelled preparation cannot start a native
probe. A cancelled caller leaves a shared launch running for its remaining callers; the final caller
awaits cleanup of native resources and authentication materialization already acquired. A fresh
request can start a new ephemeral launch while an aborted launch finishes cleanup. Malformed
connected-account bindings fail at catalog ingress rather than falling back to ambient credentials.
A selected connected account also fails before native discovery when its adapter cannot materialize
that scope; explicit native-only bindings continue to use native authentication.

The new-session composer demands discovery only for `/` or `$` suggestions and scopes that snapshot to the selected machine,
server/account, backend, project, profile, and authentication context. Local slash rows remain
available while discovery is pending. A selected native skill retains any agent-supplied identifier
and its source reference through structured input rather than becoming a library import. Catalog
reference identifiers synthesized for lookup are not native invocation identifiers; entries without
a native identifier retain name/source-path resolution.

Pre-session discovery requires managed prerequisites to be ready: the canonical launch installable
owner runs in readiness-only mode and does not install or start background updates. Actual session
launch retains its configured installation policy.
Gemini readiness-only backends set the native `CI` control to suppress OAuth browser launch;
cached authentication remains usable, while missing authentication reports discovery unavailable.

In development source, OpenCode V2 pre-session discovery and existing sessions use the same native
client for the selected project's provider, model, agent, command, and skill catalogs. The client
waits for the project plugin inventory through `GET /api/plugin` before issuing catalog reads
with the same directory and credentials. This follows the OpenCode 2.5.1 CLI's startup check.
OpenCode 2.5.1 can return successful integration and model responses before startup has populated
the catalog. If the readiness check fails, model discovery reports a refresh error and can keep
the last successful catalog. A ready catalog can legitimately contain zero models. Pre-session
discovery creates no Happier session and sends no prompt or inference request. OpenCode V1
pre-session model discovery retains `opencode models --verbose`.

In development source, an existing OpenCode server session publishes its native command catalog
through the same slash-command metadata owner. Known names execute through OpenCode's command
endpoint with their arguments preserved; unknown slash text remains an ordinary prompt. Structured
skill selection still resolves through the shared prompt finalizer, while native commands skip
replay and fresh-system-prompt seeding. OpenCode V1 command requests accept file attachments and
wait for command completion; unsupported structured extras or in-flight delivery fail explicitly
before submission. V2 command requests preserve native skill and agent selections and support
in-flight delivery. The semantic skill reader honors the newer catalog's
`idSource: 'generated'` marker: generated composer references use native name/path lookup,
while provider-supplied IDs retain their exact bytes.
A successful V2 command response completes the callback, which can produce a parent
turn, a subtask, or no inference. Actual provider status and assistant events keep resulting parent
work visible and steerable through the existing stream and transcript owners. Built-in V2 config
subtasks deliver their completion into the parent as internal synthetic input and resume its
normal assistant continuation.

For a native background subagent, a successful OpenCode tool acknowledgement closes
the parent card as **Submitted**. The child execution owns its outcome and streams
into the same child transcript when the parent sends a follow-up. One child execution
can process more than one submission. On V2, Happier records an outcome only when the
accepted stream witnesses the start and terminal state of the same execution. A reconnect
invalidates that evidence for still-active runs. An acknowledgement without a witnessed run
leaves the child outcome unknown.

The same catalog is also refreshed after a real prompt is accepted. V2 catalog reads await the
same read-only activation barrier before the first prompt and after refresh.

## Adding a new agent/provider (end-to-end)

### Step 0 — pick the id contract (critical)

Choose a new canonical id (example): `myagent`.

Prefer:
- `AgentId === cliSubcommand === detectKey`

If you need variants, use `flavorAliases` (and keep canonical ids stable).

### Step 1 — add/extend the canonical manifest (`@happier-dev/agents`)

Edit:
- `packages/agents/src/manifest.ts`

Add/update:
- `id`, `cliSubcommand`, `detectKey`
- `flavorAliases` (if needed)
- `localCli.ts` metadata when the agent has a local CLI/auth surface
- `auth.ts` declarative probe metadata when the auth status can be described centrally
- `acp.ts` built-in ACP metadata when the built-in agent runs through generic ACP
- `resume.vendorResume` (`supported | unsupported | experimental`)
- `resume.vendorResumeIdField` (optional)
- `cloudConnect` (optional)

### Step 2 — choose between provider-specific backend code and generic ACP

If the agent needs provider-specific behavior, create:
- `apps/cli/src/backends/myagent/`

Common files (as needed):
- `cli/command.ts` (subcommand handler)
- `cli/detect.ts` (version/login probe spec)
- `cli/capability.ts` (override for `cli.myagent`, if needed)
- `daemon/spawnHooks.ts` (daemon wiring tweaks, if needed)
- `acp/backend.ts` (ACP backend, if applicable)
- `cloud/connect.ts` (cloud connect, if applicable)

If the built-in agent is generic ACP-backed, do not add a bespoke backend folder just to shell out to ACP.

Instead:
- add its built-in metadata in `@happier-dev/agents`
- let `apps/cli/src/agent/acp/catalog/**` instantiate it generically
- when provider-owned ACP behavior needs the live Happier session, expose it through the catalog entry's `getAcpRuntimeBackendOptionsResolver`; the generic catalog runner is the single place that resolves and passes those backend options. Do not branch on the agent id in the generic runner or create a second session-notification path.
- keep static ACP differences on the built-in ACP definition: model config-option application, permission-intent-to-agent-mode mapping, and whether Happier MCP descriptors are passed through the standard ACP request. `formElicitation` opts an agent into ACP form elicitation: the backend then advertises `clientCapabilities.elicitation.form` (only when the session has a permission handler) and `apps/cli/src/agent/acp/elicitation/acpFormElicitation.ts` projects each `elicitation/create` form onto the same `AskUserQuestion` owner that Claude, Cursor and Grok questions use, replying with the schema's values; a `<key>_other` text field becomes that choice question's free-form answer. A `null` permission mapping is an intentional no-op, not a fallback mode. When an agent ignores the standard ACP MCP field but has a native MCP config model, keep that wire fact as `drop` and use one provider-owned, process-scoped config adapter rather than disabling Happier tools or mutating the user's files.
- For catalog ACP agents with permission-mode mappings, the backend owns applying that mapping on start, load, replay-load, and explicit mode-override clear. The runtime applies an explicit session-mode override after the initial mapping; permission-triggered restarts preserve that precedence. Clearing uses the latest permission intent through the same mapping function, with failures handled by the existing override synchronizer. A null mapping retains provider policy. The UI reuses negotiated mode metadata to describe the reported native policy separately from selected permission intent and pending overrides.

Configured user-defined ACP backends/presets do not become `AgentId`s.
They live in:
- `packages/protocol/src/acpCatalog/*`
- account settings `acpCatalogSettingsV1`
- CLI generic ACP catalog loaders under `apps/cli/src/agent/acp/catalog/configured/**`

Tool normalization (if the agent emits tools):
- Ensure the CLI normalizes provider tool calls/results into canonical V2 tool shapes (so the app can render them).
- An agent that reports its exact tool identity in the tool-call `_meta` instead of a specific ACP `kind` exposes it through the transport's `readToolCallName` hook; the tool-call lifecycle keeps that name across later updates. goose is the reference: `apps/cli/src/backends/goose/acp/transport.ts` reads `_meta.goose.toolCall`, and its catalog entry stays the generic catalog-defined ACP entry with only that transport supplied.
- See: `docs/tool-normalization.md` (V2 schemas + normalization entrypoints + trace/fixtures workflow).

### Step 3 — export one catalog entry and wire it into the CLI catalog

For provider-specific agents, create:
- `apps/cli/src/backends/myagent/index.ts`

Pattern:

```ts
import { AGENTS_CORE } from '@happier-dev/agents';
import type { AgentCatalogEntry } from '../types';

export const agent = {
  id: AGENTS_CORE.myagent.id,
  cliSubcommand: AGENTS_CORE.myagent.cliSubcommand,
  vendorResumeSupport: AGENTS_CORE.myagent.resume.vendorResume,
  getCliCommandHandler: async () => (await import('./cli/command')).handleMyAgentCliCommand,
  getCliDetect: async () => (await import('./cli/detect')).cliDetect,
  // other hooks as needed...
} satisfies AgentCatalogEntry;
```

Then edit:
- `apps/cli/src/backends/catalog.ts`

Add:

```ts
import { agent as myagent } from '@/backends/myagent';

export const AGENTS = {
  // ...
  myagent,
};
```

### Step 4 — add the app provider folder + registries

Create provider modules:
- `apps/ui/sources/agents/providers/<agentId>/core.ts`
- `apps/ui/sources/agents/providers/<agentId>/ui.ts`
- `apps/ui/sources/agents/providers/<agentId>/uiBehavior.ts` (optional; only if you need overrides)

Wire them into registries:
- add `*_CORE` to `apps/ui/sources/agents/registry/registryCore.ts`
- add `*_UI` to `apps/ui/sources/agents/registry/registryUi.ts`
- add `*_UI_BEHAVIOR_OVERRIDE` to `apps/ui/sources/agents/registry/registryUiBehavior.ts` (only if you have overrides)

### Step 5 — update `@happier-dev/protocol` only when the boundary truly changes

If you need new daemon/app fields, add them to:
- `packages/protocol/src/*`

Then update both sides (CLI implementation + app consumer) to match the new stable contract.

### Step 6 — verify (repo-local and happy-stacks)

Repo-local:

```bash
yarn typecheck
yarn test
```

Scoped:

```bash
yarn --cwd apps/cli typecheck
yarn --cwd apps/ui typecheck
```

If you’re running this repo via happy-stacks, prefer:
- `happys typecheck happy`
- `happys test happy`

---

## Connected-account quota recovery (development)

Codex app-server reports accepted failures from its terminal turn boundary,
including provider-started native goal turns. See
[usage-limit reset continuation](cli-architecture.md#usage-limit-reset-continuation-development)
for daemon binding authorization, native-login ownership and goal reactivation.

Claude pool sessions can proactively switch accounts during a turn through the
shared `CLAUDE_CONFIG_DIR` home. The catalog's provider-owned auth descriptor
declares in-turn application; the shared generation writer and verifier prove
the selected profile, generation and native auth using that account's current
credential. Spawn and shared generation application use the same Claude config
reconciler to repair an account or organization mismatch and clear stale account
caches while preserving workspace trust. Credential revisions fence token writes.
A missing committed revision or a refresh after commit does not reject
application to the same account. The current request finishes on the old account
and the next request reads the new credentials
(maintainer live proof, 2026-07-08). External token injection, such as Codex, still
requires exact runtime identity and refresh-selection resync. The shared predictive
policy retains suppression or turn-boundary deferral for descriptors that do not
support in-turn application, and predictive switching cannot fall back to a restart.
Quota suppression and request-failure reasons use the existing default-on daemon
quota diagnostic file log. Claude runtime quota snapshots use the event's timestamp
when supplied and fall back to receipt time for untimestamped evidence.

Claude OAuth profile normalization belongs to
`packages/protocol/src/providers/claude/oauthProfile.ts`; the agents package
re-exports that owner. Credentials retain the provider-attested organization UUID
alongside subscription metadata. Protocol owns the credential organization reader
and required-organization policy, so shared quota machinery uses one decision
rather than competing provider lists.

Claude usage records combine the provider user with the organization through the
existing `quotaScope: organization` and `quotaScopeId` key fields. Different
profile labels for that same context share evidence; the same user in another
organization has a separate record. Unknown organization identity remains
provisional and cannot establish shared profile ownership. The existing credential
refresh coordinator can qualify older credentials using the same token's matching
profile response, without rotating an unexpired token. It publishes the context
through the existing credential revision, lease and distribution lifecycle;
metadata enrichment does not clear quota cooldowns or credential-health failures.
Exact current-token and user proof can still authorize profile-local recovery
when the organization is unknown. The existing runtime quota entry retains the
actual verified token fingerprint; a different current token invalidates that
unscoped evidence. Local entries use the existing freshness and polling budget
without establishing global usage aliases.
Runtime failure attribution and direct-account recovery compare that same
context; an ambiguous live identity cannot authorize mutation of the runner's
old launch profile. The public Session runtime-issue shape is unchanged.

Claude runtime quota windows share the existing request-auth context. SDK/legacy
submission and authenticated `UserPromptSubmit` replace that context, so queued
read-ahead preserves the active request and measured windows cannot carry into the
next request or selected account. A later failure supplements
its scalar details with that request's observed windows; one resolved collection
feeds both the Session runtime issue and the account-usage snapshot. Matching
failure resets stay on their own window, and missing utilization remains unknown.
Sidechain failures retain their account-quota evidence without failing the parent
turn or replacing a complete observation with a single window.

Credential metadata projects the attested organization through the protocol
credential builder. The server invalidates usage-source aliases when that account
context changes, while ordinary same-context token rotations retain their usage.
Reset redemption rechecks the token's profile and refuses a different known
organization before sending a debit request.

The canonical UI quota store lives in the connected-services sync domain. It
checks current credential context, invalidates the exact binding after a changed
credential write and rejects late results from retired requests. Transient
credential-read failures retain accepted cached evidence; a successful credential
replacement with missing or changed context cannot keep the previous context's
quota.

Provider-owned quota fetchers discover recovery credits and implement the existing
consume hook. The daemon quota coordinator owns selection, operation joining,
receipts, ambiguous-debit holds, post-operation refresh and account-usage publication.
Account and Session UI consume those shared facts; they do not redeem directly.
The shared agent declaration supplies reset support to both pool policy admission
and UI configuration. Subscription support does not imply API-key or setup-token support.

Claude's OAuth integration evaluates reset programs through the usage endpoint with
the provider-native CLI HTTP identity. Its installed-version resolver is shared
with other Claude HTTP consumers. Supplemental reset reads preserve the ordinary
usage response. Grant balance and current usability are separate: only redeemable
units enter `availableCount`; saved unusable grants remain non-actionable details.
Redemption resolves the organization with the same OAuth credential and submits one
program-specific POST without retries. Automatic requests additionally carry the
exhausted allowance ids and require fresh matching provider evidence.

The canonical consume-key owner includes the inventory observation for named
credits when supplied, permitting another legitimate use of a multi-use grant.
Caller-supplied RPC keys remain unchanged. The coordinator joins overlapping uses
of the same selector and retains an uncertain debit across newer observations.
If an automatic operation proves no effect, a waiting manual request or request
for a different exhausted allowance re-enters that same consume owner. Successful
or uncertain debits remain shared, preventing a second redemption.
No newer snapshot alone proves that a lost reset response had no effect.

The external contract basis is the October 2026 read-only OAuth probe and
[oh-my-pi's pinned reset implementation](https://github.com/can1357/oh-my-pi/blob/ca18a903c5d7c946c26c728a66d3a9151f0c26b1/packages/ai/src/usage/claude-reset.ts).
The POST contract is source-backed; live redemption and server request-id
idempotency guarantees remain unverified.

## Node-safe imports (tests)

Some tests import the app agents catalog in a Node environment. Avoid importing native/icon modules from code that executes during those imports.

Patterns we use:
- the catalog entrypoint lazy-loads `registry/registryUi.ts` to avoid loading image files in Node.
- if a provider behavior needs a React Native component (e.g. action chips), lazy-require it inside the hook.

---

## Anti-patterns (please don’t)

- Don’t “auto-discover” backends by scanning the filesystem. We want deterministic bundling and explicit reviewable changes.
- Don’t do side-effect self-registration (“import this file and it registers itself”). It makes ordering brittle and behavior hard to audit.
- Don’t hardcode agent-specific logic in generic screens; add a typed hook in the provider’s `uiBehavior.ts` instead.
- Don’t import native assets from code that must run in Node tests (keep assets in `registry/registryUi.ts` and lazy-load).
