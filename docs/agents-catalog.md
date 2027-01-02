# Agents catalog (CLI + app + `@happier-dev/agents`)

This doc explains how the **Agents catalog** works end-to-end in Happier and how to add a new executable Agent. Model sources such as OpenRouter, Ollama, and DeepSeek are **Providers** and are documented separately in [Providers](./providers.md).

For the host-owned Session/turn lifecycle and the public native Agent seam, see [runtime core](runtime-core.md). Manifest admission, activation and projection belong to the [plugin platform](plugin-platform.md).

The goal is that both surfaces:
- stay **catalog-driven** (no screen-level `if (agentId === ...)`),
- stay **capability-driven** (runtime checks come from daemon/CLI capability results),
- stay **explicit and reviewable** (no filesystem scanning, no side-effect self-registration),
- share a stable **AgentId contract** across packages.

In 0.3 development source, `@happier-dev/agents/presentation` exposes
`readBundledAgentPresentation(agentId)` for hosts that need only a bundled
Agent's declared name and optional light/dark identity colors. The existing
bundled-plugin publisher derives these facts from the admitted manifest and UI
descriptor; the UI's generated hues consume that same projection. This reader
does not activate plugins, import app UI, or supply installed Agent metadata.
Unknown ids return `null`; the shared `getNeutralAgentIdentityColor` supplies
the existing neutral hue when a host has no admitted color.

In 0.3 development source, `agents.backends.list` publishes each resolved
selection as optional `agentTarget: AgentExecutionTargetV1`, retaining Custom
ACP's `definitionId`. The SDK's `/agents` entrypoint exposes the same strict
composable parser as `AgentExecutionTargetV1Schema`. Plugin `readSession`
returns its admitted metadata target separately from catalog presentation;
an unknown or unavailable target stays absent.

Callers selecting an Agent for a new Session can pass `sessionCreateOnly` to
`agents.backends.list`. The result includes targets whose Agent declares Session
creation, including configured ACP definitions, before applying Machine readiness.
The general inventory still includes execution-only Agents for Runs and Reviews.

Review engines that drive another Agent declare `runnerAgents` on their Agent
contribution in 0.3 development source. Each entry names an exact Agent target
and the Provider protocols that engine can drive. The Review inventory projects
that declaration, with `runnerSelection: 'perMember'` for panel engines. The
launcher uses the runner's existing model and account picker, including Team,
Provider, Connected Account and explicit Machine-login routes. Each engine
reviewer carries its `runnerAgentTarget`, `modelSelection` and `connectedServices`
in the ordinary mixed roster; repeated panel members retain independent choices.
The Execution Run host carries the admitted runner through start and resume to
the engine's SDK open request. Its existing Provider and Connected Account owners
prepare credentials and native home for that runner, while the runtime target
and Run identity remain the review engine.
The engine's execution-run capability describes the workspace-write policy its
native invocation actually enforces. A selected runner's direct Agent capability
does not replace that execution-surface guarantee.

Native Review runtimes read per-invocation options through
`readReviewEngineOptionsV1` from `@happier-dev/plugin-sdk/reviews` in 0.3
development source. Run profile admission uses the same Review input owner. The
selected reviewer's `options` take precedence; retained engine maps use that
reviewer's exact engine id. Direct Runs without a single engine reviewer retain
their explicit engine-map key. Live Review starts use `reviewers`. The legacy
decoder reads 0.2 `engineIds` in stored launcher choices and imported Action drafts.

For unnamed Voice Session creation in 0.3 development source, the inventory's
`defaultTargetKey` comes from the shared backend preference owner using the
selected Machine and Account's Agent readiness. The inventory Action acquires
that readiness through the existing Machine inventory owner, including a cold
Home call without a mounted Agent picker; the owner reuses its scoped projection
and probe caches. A ready Agent takes precedence over an unavailable automatic
default. Explicit Agent choices remain unchanged. If readiness is supplied but
no Agent is ready, the shared selector returns no automatic default and the
inventory omits `defaultTargetKey`; creation does not attempt an unavailable
remembered Agent. An inventory listing without a Machine also omits that key:
it cannot establish execution readiness. Preference-only selection without
Machine readiness still retains the remembered choice for display and repair.

Voice backend listing uses the Start-admitted Machine and Home when tool
arguments omit the Machine. Realtime and Local consume the same admitted
attempt snapshot and shared handlers; later execution preferences do not move
that context. An explicit Machine still takes precedence. Scoped listings
return their exact `executionTarget` and each row's inventory-owned `readiness`,
alongside the ready `defaultTargetKey` when available. Unnamed-Agent creation
omits `agentTarget` so the host binds this default; the Voice Provider's name
does not select a coding Agent.

---

## Local Voice Agent functions (0.3 development)

Voice keeps one fixed Agent selection. Switching targets clears its explicit
model and Connected Account choices. Start and carrier creation project
older saved bindings against the destination Agent's declared services before
execution. The persisted settings shape stays the same.

Legacy Voice Chat imports use the shared resolved Agent catalog for selection.
The existing Provider model picker admission decides whether both imported
models can be used with that exact Agent target. Voice preserves the selected
catalog identity and never substitutes a particular Agent for the import.
The shared settings Action owner imports the released Chat configuration through
`settings.invoke` on `voiceConversations.agent`. Public Agent selection through
`settings.set` also prepares the import and completes selection through that owner;
Saved Secret promotion retains its own approval admission.

Local Voice uses the same Happier Action catalog and admitted Session tool surface
as coding Agents. OpenCode (server and ACP), Claude, Pi, Muse and configured ACP
reach Actions through their existing MCP, native-extension or shell tool delivery.
Action discovery and execution preserve the Run's active-turn permission authority
and return canonical results; Voice does not need a separate ACP bridge.

An Agent may additionally declare `capabilities.sessions.functionTools: true` for
native host-function delivery on fresh Session creation. Codex uses that transport
to queue Actions for the connected Voice UI. The descriptor selects transport,
never Voice eligibility. Cold retained Sessions use the shared Action surface.
The runtime's `functionToolsDelivered` acknowledgment verifies delivery only when
native functions were requested.

Voice invocation authority belongs to the Account Action front door. Local Voice
Start captures that existing invocation once through the signed requester path;
the Run's tool binding and native UI transport consume the same admission.
Shared MCP calls retain the Voice surface, including mounted-client Actions,
without granting authority from the `voice_agent` intent. Ordinary Session MCP
calls retain Agent automation authority.

Voice follow-ups default to the app's bound coding Session. Shared MCP keeps
an omitted Session target open for the app to resolve. Choosing the
Session creation Action starts a separate Session. Voice passes a spoken model
name for that Session to the spawn Action, which resolves it against the
selected Agent and Machine before creation. If the name has no clear match,
Voice reads back the available choices and submits the exact selection after
the person chooses. Creation and input acceptance are receipts. The reply or
Session status supplies the work outcome and any typed failure cause. Voice preference
requests use `settings.list` with a title query and then `settings.get` or
`settings.set` with the returned anchor.

## Kimi background continuations (0.3 development)

Kimi's session-directory owner resolves indexed `sessions/<workspace>/<session>`
locations against the current native home. Journal attachment and external history
share that resolution, so an index written through a removed launch-home alias
still reaches retained state. The actual journal must remain inside current
session storage; a missing directory still reports the typed continuity cause.

Kimi's custom runtime leaf composes the shared ACP runtime with the host's
existing file-follow service through an exact journal-path grant scoped to the
active ACP source lifetime. ACP remains the execution, filesystem, and
permission transport; the plugin decodes the same session's versioned wire
journal to supply task-origin continuations omitted by Kimi 2.4.1's ACP stream.
Journal protocol 1.5 is supported. Unknown protocols, replacement, truncation,
and read errors fail the session; historical records are skipped on load.

After native `/compact`, Kimi can refuse a prompt before reading it
(`turn.agent_busy`) while manual compaction continues. The Session keeps the
same input pending until the native journal records completion or cancellation,
then submits it once in the original order. Stop or provider exit settles the
waiting input without submitting it again.

When Kimi 2.9.1 reports a terminal foreground `Agent` result, the plugin
matches its launch and child identifier to `subagent.spawned` in the active
journal. It reads that child's journal through the admitted member-Machine
file reader. The shared ACP sidechain importer keeps the child's reply and
tool activity under the existing Work row and uses the launch summary when
the child journal cannot be read.

The shared ACP and [host turn owners](runtime-core.md) correlate exact task
descendants to admitted parent tool calls. A continuation retains its original
permission context for host-mediated effects. Kimi applies its native approval
mode session-wide. New, loaded, and forked sessions verify native `default`
(manual approval) before applying the admitted Happier permission selection.
The plugin declares the mapping once for catalog and runtime use. Safe YOLO
selects advertised `yolo` and YOLO selects advertised `auto`, with manual
approval as the fallback. Native approval requests in either delegated mode
remain explicit.

For Kimi Code 2.9.0 and newer, the shared ACP runtime exposes **Build** and
**Plan** when the initialized session advertises Plan. The workflow picker and
permission control share the native transport and admit distinct inputs. The
shared interaction owner binds each plan review choice to its live request and
gives Kimi its exact option ID. Kimi's acknowledgement on exit consumes the
applied Plan override. The composer applies the current admitted Build approval
mode before the next prompt. Cancellation closes and reloads the native session
to stop pending tasks as well as active continuations. A detached idle shell
creates no second activity owner.

## Structured questions (0.3 development)

The canonical transient question declaration carries optional `minSelections`
and `maxSelections` for multiple-choice questions and `allowNote` for a separate
comment. Selection bounds count selected options only. Custom text and notes do
not satisfy a selection minimum or consume its maximum.

Session question responses keep their existing per-question `answers` arrays.
Optional `answerDetails` preserves `freeText` and `note` separately under the same
question ids through the public Action, Session RPC, SDK, and native interaction
result. Existing clients can continue sending the original answer arrays.

The shared ACP native permission policy keeps the `question` interaction
available in read-only and planning Runs. Asking the person does not permit
workspace changes: native edit, write and shell permissions remain denied.

## Session compaction capabilities and preferences (0.3 development)

The Agent definition owns `capabilities.sessions.compaction`: `events: true`,
optional `manual: true`, and optional `idle` support. Protocol's
`AgentSessionCompactionCapability` is the shared descriptor; bundled manifests,
Agents projections and the public runtime SDK consume that declaration. There
is no separate SupportLevel grammar or bundled manifest capability literal.
An opened runtime's published capability takes precedence over the catalog;
omitted or null compaction in that publication means unsupported. Before open,
the plugin's existing terminal-presentation selection can supply the selected
mode's descriptor without the host interpreting its opaque runtime descriptor.

The shared Session-controls owner projects manual compact availability as
`supported`, `unsupported` with the existing `unsupported` reason, or `unknown`
when capability evidence is absent. Session status, the plugin UI Session reader
and composer suggestions consume this result. A published events-only descriptor
does not enable manual compact; native compact execution retains its own refusal.

In 0.3 development, the opt-in `codingPromptBehaviorV1.sessionCompactionNudge`
preference defaults off. The shared base prompt reads the published Session
metadata's manual capability and, when the compact tool is available through
native delivery, adds a short reminder using its delivered name. Shell-bridge
delivery omits the reminder. Manual support does not imply support for optional
instructions; native implementations retain their typed refusal.

The base prompt's "Plan steps" block follows the Agent's declared work-state
sources (its own todo/task list, otherwise the Happier checklist tool). Native
plan guidance also appears with Happier tools disabled. The Account preference
`codingPromptBehaviorV1.planStepsGuidance` (default on) can turn off the whole
block. `codingPromptBehaviorV1.visualSuggestions` (default
on) controls only the "when to show a visual" paragraph of the visual guidance;
the authoring mechanics stay in every native and shell-bridge delivery so an
explicit request still works. `codingPromptBehaviorV1.sessionStatusGuidance`
and `codingPromptBehaviorV1.decisionRequests` (both default on) omit the
"Session status" and "Ask for a decision" blocks respectively; both blocks keep
the Happier-tools gate, and turning status off leaves "Plan steps" to
`planStepsGuidance`. A Session preset can override these preferences for its
launch. For example, the built-in Work preset turns off plan-steps guidance.

In 0.3 development, the Claude plugin declares `AskUserQuestion` through its
coding prompt behavior. With response options enabled, the shared composer
points Claude at the native tool for decisions needed in the current turn when
the runtime exposes it. Final-reply buttons cover optional next steps or a
question without the native tool. Required output formats take precedence over
response buttons. The Happier decision-request tool remains available for
decisions the session needs to track beyond the current reply.

Before a Session opens, the UI reads the configured runtime through the plugin's
`sessionExtras` behavior declaration and the shared registry resolver. A declaration
can omit `outputKey` when it selects a runtime without adding a spawn option;
`booleanValues` maps boolean preferences to runtime kinds and `defaultValue`
handles an absent preference. Claude maps `claudeUnifiedTerminalEnabled` to
`unifiedTerminal` or `agentSdk` here, so native mode omits the host cache-window row.

The host owns three deliberate per-Agent Account preferences through
`agentPreferenceStorage`: `sessionIdleCompactionEnabledByTargetKey`,
`sessionIdleCompactionMinContextTokensByTargetKey`, and
`sessionIdleCompactionCacheWindowOverrideMsByTargetKey`. The same
`resolveIdleCompactionPreference` resolves descriptor defaults and explicit
values for UI and CLI. The CLI captures the resolved preference once when a
Session starts and reuses it across native reopen. Preference changes apply to
the next Session. Observed context size, cache clocks and scheduling state never
belong in these maps.

Native-mode launch receives only enabled and a declared, honored minimum;
cache-window overrides apply to host scheduling. Host mode uses the default
minimum only when no explicit minimum is stored. Clearing a target restores its
descriptor default; **Automatic** clears only that target's cache window. The
maximum window is the platform's single-timer maximum, 2,147,483,647 ms; invalid
values are rejected rather than silently clamped. See the existing
[settings Actions](actions.md#idle-compaction-preferences-03-development) and
[runtime owner](runtime-core.md#idle-compaction-unreleased-03).

This describes unreleased 0.3 development behavior, not loaded-runtime or release
certification. Nondeclaring Agents and finite Execution Runs have no idle
Session preference or scheduler.

## Settings home (0.3 development)

`AgentSettingsIndex` renders the existing `AgentCollectionList` as a home beside
the rail or a page on narrow layouts. The root no longer redirects to a
last-visited or first Agent. The rail's All entry returns to that root;
explicit Agent routes retain their current details, setup, authentication and
model owners.

`useAgentAdministrationCatalog` remains the definition and exact administration
target authority. `useAgentCollection` joins that catalog with the selected
Machine's inventory; an Account definition does not prove an installed or
authenticated binary. The home reuses this collection rather than probing each
card. Beside the home, only the rail exposes the mounted filter/query Action
owner; the home withdraws its registration's presentation demand so one Action
cannot ambiguously select between two visible copies. See
[Settings column filters](actions.md#settings-column-filters-03-development).

The home’s Models section projects Provider rows from the same admitted
`projectProviderDeclarationDetail(...).worksWith` facts used by Provider Add.
It considers the home’s enabled Agent targets and exact selected-Machine
declarations, or bundled Account declarations when no Machine is selected.
An unanswered Machine projection supplies no compatibility evidence. Each row
retains the supporting Agent/model and experimental compatibility result; a
positive fit does not certify every model or an installed, authenticated Agent.
Opening a row uses the existing Provider authoring route. This projection adds
no connection read, model probe or catalog refresh; final Models composition
and loaded-runtime acceptance remain part of the 0.3 development UI work.

## Key concepts (shared language)

- **AgentId**: canonical routing id for an agent across packages (CLI + app + server).
  - Source of truth for bundled Agents: `@happier-dev/agents` (`packages/agents/src/manifest.ts`).
- **Durable Agent identity**: every contributed Agent is durably identified by `{pluginId, localId}` (`PluginContributionIdentityV1`), because two independently authored plugins may legitimately declare the same natural local id such as `assistant`.
  - The routing id is derived from that identity by the single owner `apps/cli/src/plugins/projection/registry/agentRoutingIdentity.ts#resolveContributedAgentRoutingId`.
  - A **bundled first-party** Agent keeps its unqualified released identifier (`claude`, `codex`, `ohMyPi`, …); those ids already travel in persisted Sessions, CLI subcommands and wire targets, and the bundled set is generated and collision-free.
  - An **installed** Agent is routed by its qualified key `"<pluginId>/<localId>"`, so its catalog entry, engine resolution, runtime lease, CLI subcommand and execution target are all plugin-scoped. Two plugins declaring `assistant` therefore both project and activate; neither displaces the other.
  - Consumers that need the author's local id read `contribution.identity.localId`. Never re-derive a local id from a routing id.
  - The inverse direction has one owner too: `packages/agents/src/agentRoutingIdentity.ts` owns `indexAgentRoutingIdsByContributionIdentity`, `readAgentRoutingIdForContributionIdentity`, and `resolveAgentRoutingId`; the CLI registry re-exports them. The resolver accepts either an existing routing id or an exact qualified contribution address and returns the routing id assigned by the supplied current catalog. In 0.3 development, the Session picker and daemon continuation owner share it: qualified picker identities can address bundled runtimes without stripping installed identities or conflating plugins with the same local id. External Sessions durable records use `apps/cli/src/api/session/external/linking/qualifiedLinkIdentityRegistry.ts#resolveCurrentExternalSessionAgentRoutingId`. Never compare a routing id against a bare `localId`: that comparison only ever matches bundled Agents and silently rejects every installed one.
  - In 0.3 development, selectable Agent targets use `agent:<pluginId>/<localId>`. `packages/protocol/src/backends/targets/backendTargetRefV2.ts#buildBackendTargetKeyV2` owns key formatting for both durable targets and routing refs; Custom ACP selections append `:definition:<encoded definitionId>` so two definitions of the same contribution remain distinct. Predecessor configured keys are read at the compatibility boundary. The CLI Action inventory emits contribution identity, and Action options and UI engine readers share that key owner. Enumerating or parsing an option does not resolve a runtime routing id: dispatch carries the structured Agent target to the host catalog, and the existing Agent-start admission policy still applies.
- **CLI executable**: the Agent's manifest `cli.executable.binaryName` and declared alternatives feed the canonical CLI resolver used by detection and launch. `detectKey` is a legacy bundled-Agent projection, not a separate executable-resolution authority.
  - Source of truth: the admitted Agent contribution's `cli.executable`, projected by `agentCliMetadata.ts` into the CLI runtime descriptor.
  - An Agent with a setting for a specific program names that `daemon`-scoped text setting in `cli.executable.programPathSetting`. The resolver reads it first, before `HAPPIER_<AGENT>_PATH` and any installed program, so the plugin never passes the path itself. A chosen program that is missing stops the start and names the path. Separated members of the computer ignore it.
- **cliSubcommand**: the primary CLI subcommand for this agent (usually the same as `AgentId`).
  - Source of truth: `@happier-dev/agents` (`AGENTS_CORE[agentId].cliSubcommand`).
- **flavorAliases**: extra strings we accept for parsing/migration (e.g. `codex-acp`).
  - Source of truth: `@happier-dev/agents` (`AGENTS_CORE[agentId].flavorAliases`).
- **Capabilities**: machine/runtime checks produced by the daemon (implemented by CLI) and consumed by the app.
  - Convention (CLI): `cli.<agentId>`, `tool.<name>`, `dep.<name>`.
- **Checklists**: higher-level groupings of capabilities that the app can render as guided setup steps.
  - Convention: `new-session`, `machine-details`, `resume.<agentId>`.

In 0.3 development, an Agent may declare `sessionModeDescriptor` on its public
contribution. The daemon carries that declaration into the resolved client
catalog. Permission intent normalization consumes the resolved descriptor;
`plan` retains its behavior selection only for declared `agent-modes`, while an
absent descriptor or other semantics normalize it to `read-only`. Planning
retains the read-only privilege ceiling. Native permission labels remain owned
by the Agent's declared native mapping rather than a host Agent-name group.
A descriptor may supply `agentModeIds` to identify the native modes that carry
Agent behavior. The shared resolver returns an empty Agent mode for other
native IDs when the list is supplied. Antigravity declares `plan`; its approval
levels continue through its permission mapping. A descriptor without the list
keeps its native mode IDs, except those its permission mapping sets: without
`agentModeIds` or `modePermissionModes`, every mode the mapping names (other than
its `plan` entry) is a level of asking. It isn't offered beside the permission mode, and
a saved or requested one counts as no Agent mode. `modePermissionModes` names, for a mode that also
approves actions, the strictest permission mode in which it counts. The same
resolver (`resolveSessionAgentModeId`) then returns no Agent mode under a
stricter one, so the App doesn't offer it and the runner applies the permission
mapping. When an ACP Agent maps permissions to native modes, the `mode` config
option belongs to that mapping. On open, Sessions and Runs ignore a saved choice
for that option, and the Session clears the matching saved selection. An Agent
can declare `readOnlyPermissionModeConfigOptionId` for a differently named
approval option.

The optional `planModeId` identifies an exact native Session mode for the
Happier Action ceiling. Session MCP uses that classification alongside the
existing effective permission. A Read-only permission still applies its own
ceiling when the Agent is in Plan. The catalog leaves unclassified mode IDs
to the existing permission policy.

In 0.3 development, an Agent's manifest `providerRequirements` also supports
Account-only Provider model browsing. The existing bundled-plugin generator
publishes those requirements alongside qualified Agent identity and admitted
Provider declarations; CLI readers obtain the same declaration facts from the
merged manifest registry without activating a plugin. Protocol's canonical
compatibility policy consumes these requirements, so browsing does not invent
an Agent protocol default or treat another plugin's matching local id as the
selected Agent. Missing declarations remain unavailable. Declared compatibility
is separate from executable adapter version, authorization, endpoint health and
runtime confirmation; Account-only rows do not prove that the Agent can run on
any machine. See [Providers](providers.md#provider-connections) for the Account
catalog writer and declaration-only model projection.

### Muse Agent (0.3 development)

The Muse plugin owns the `muse` Agent, its vendor installer, native MSP adapter
and model catalog. A selected Session launches `muse serve` through the admitted
Machine's Exec service. The SDK JSON-RPC client owns stdio transport; the plugin
checks the MSP envelope version once and treats the native fingerprint as
diagnostic information. Native login/home materialization belongs to the
Connected Account owner and is shared by model discovery and Session launch.

Muse is an executable Agent; the Muse account's model-source and gateway uses
remain separate contributions. Its demanded native model catalog preserves all
returned IDs, including contributor variants and their native descriptions.
An explicit unavailable default returns a typed model-selection failure rather
than choosing another account or rewriting the model. Install/update uses the
ordinary vendor recipe, with explicit consent and canonical executable resolution.
Ordinary native launches disable
auto-update. On isolated Machines, finite native-history callbacks use the
existing requester-native-operation owner to select the member identity and
workspace and retire its operation resources. Independent reads retain that identity's native
home; they do not borrow an active Session's launch.
Native resume identity remains the existing runtime descriptor's provider Session
ID. Reachability uses the declared native inspection hook, separately from
file-copy authority. Forks retain the source workspace; a managed child allocation
requiring relocation is unsupported. Message forks require an actual completed
native turn checkpoint in the existing transcript anchor; imported messages without
one return the existing typed invalid-request result. No host turn IDs or cuts are
reconstructed from history text.

In 0.3 development, `resolveManagedSessionDefaults` independently resolves the
native Agent sandbox selection. An Agent declaring native sandbox support defaults
that sandbox off on a Machine whose opened metadata has the O-MACH-owned
`isolationV1` fact, read through `readMachineIsolationV1`. The Machine's Isolation
policy may enable it with `isolationPolicyV1.agentNativeSandboxEnabled`; an absent
setting means off. An explicit sandbox choice wins. Enabling it requires both
the Agent's declared native sandbox capability and the selected sandbox type's
`sessionPlacement.supportsAgentNativeSandbox` declaration. For a retained enrolled
guest, the controller records that support in `isolationV1` at enrollment using
the qualified provisioner and its retained launch choices. Fresh Sessions and
detached Runs use the same capability decision. An incapable type
returns `unavailable` with `not_available_in_sandbox_type`, displayed before
launch. Hosts without the isolation fact retain their native defaults. The resolved
sandbox choice preserves permission intent; plugins translate it to their native
sandbox/profile, and the existing launch and Session permission presentation
reports it. Codex's canonical permission mapping pairs sandbox-off read-only turns
with `untrusted` approvals, including causal ceilings imposed by a source Session,
workflow or channel sender. Native command and write requests reach Happier's
existing approval owner. Writable turns retain their mode. A retained native resume
profile remains authoritative when no replacement configuration is selected.

Muse's permission mapping is shared by Session and finite Run startup, resume,
fork and runtime configuration. Default uses `:ask-me` with `promptUnmatched`;
safe-yolo keeps that sandbox with `onRequest`; yolo uses `:unrestricted` with
`allowAll`. Read-only, normalized plan and explicit workspace-write denial use
`:read-only` with `promptUnmatched`. An explicit resume selection replaces the
retained profile; omission preserves native authority. Fork profile selections
use the existing native release/resume construction before exposing the child.
Running Sessions can change approval mode within their admitted profile, including
during a turn for subsequent actions. Profile changes return the existing
unsupported configuration result and apply to the next Session; they never
silently restart a running Session.

Muse advertises native MCP delivery. The existing host resolver supplies selected
server descriptors; the adapter requires the native `sessionMcp` grant before
opening the configured conversation. For a fork with selected MCP servers, the
adapter waits for the child's native release outcome, then resumes that same
child with the selected configuration. A failed release returns a typed
client-start cause. Native approval choices retain their native IDs. A
catalog-persistent MCP choice uses the shared choice builder and applies the
catalog follow-up after the native grant succeeds; the adapter sends the
captured native grant ID to Muse.

For a completed turn with observed calls to configured MCP bindings, Muse
publishes partial Usage evidence with per-server call counts. The observed MSP
frames do not identify the tool inventory delivered to the model, so complete
coverage and schema byte counts remain unavailable.

These are unreleased development-source integrations, not stable-release or
authenticated native-platform certification claims.

### Additional Provider bindings (0.3 development)

Gemini CLI, Kilo, Droid and Copilot CLI contribute Provider
adapters through the same Agent registration and Protocol compatibility owner
as Claude Code, Codex and OpenCode. These are development-source integrations,
not claims about stable release availability or authenticated native CLI QA.
The Agent's declared wire protocols and credential transports determine which
connections it can use; a gateway's brand alone does not establish compatibility.

Kilo maps the selected model to its native qualified Provider/model id and maps native facts
back through the existing model projection hooks. Gemini and Copilot consume
process-only environment overlays. Provider changes use restart semantics.
Kilo acknowledges an exact launch-applied policy for attached input. Changing
that start-time policy requires a native restart.
Droid's ACP startup requires Factory authentication. Its Agent declaration
omits standalone Provider support, so the shared compatibility owner
reports `agent_external_providers_unsupported`.

DeepSec review Runs also consume this binding through the existing Execution
Run launch owner, rather than becoming general coding Sessions. Its development
adapter accepts credentialed OpenAI Responses through the Codex harness only;
the endpoint must end in `/v1`, with no query or fragment. Arbitrary public
headers, unauthenticated routes and other wire protocols are refused. The
selected key stays in the child environment; native private Codex configuration
contains an environment-key reference. Explicit conflicting harness choices
fail with `deepsec_provider_harness_mismatch`. Unbound gateway runs retain their
existing launch path.

Gemini selects API-key auth in the copied User settings only. Its native
System/defaults/workspace auth facts must preserve that selection, otherwise
the launch returns a typed refusal. Bound no-tools launches do not displace
native System policy. Gemini uses the native ACP `session/set_model` method,
not an assumed model config-option method.

Agent Provider adapter registration remains tied to the admitted plugin
occurrence and generation. Plugin-owned wrappers use the existing host ACP
composer when native configuration requires process-only launch arguments;
they do not create another Session lifecycle owner. Native configuration
substitution syntax in catalog data is escaped or refused where it would expand
an environment variable or file; only the adapter authors credential references.

Pi and Oh My Pi accept credentialed OpenAI Responses and Anthropic Messages
bindings in 0.3 development, and OpenAI Chat with or without a key. A connection
with several kinds uses them in that order. Both programs leave out a model
without a key, so a connection without one gets a placeholder key. Oh My Pi asks
each model it doesn't know seven test questions and keeps the result in
`models.db`; every private home links the person's own copy, so they are asked once.
Pi's MCP extension bounds flattened provider tool names to the published
[OpenAI function-name limit of 64 characters](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create),
also observed on Muse Spark. Oversized names receive a readable prefix and a
stable SHA-256 suffix. MCP calls retain the original server tool name; the Pi
RPC reader restores canonical names for approvals, transcripts and usage.
Their plugin adapters register the selected model in a private native home,
forward the admitted endpoint and public headers, and keep credentials in child
environment values referenced by native configuration. Native model owners
supply defaults for metadata the Provider did not declare. Oh My Pi retains its
native ACP launch and model acknowledgement path; changing the Provider binding
uses Session restart semantics. Its native string configuration cannot preserve
an empty public-header value, so materialization refuses that input; nonempty
values remain literal, including command and environment substitution syntax.
Native candidate catalogs remain unverified
until the canonical account catalog owner observes the selected account.

Custom ACP definitions do not inherit another Agent's Provider adapter merely
because their command launches that executable. Qwen's native Provider catalog
can override process endpoint choices, while replacing its System settings file would discard managed policy;
its native custom Provider support therefore does not yet supply a safe generic
binding. Kimi's current multi-Session ACP server requires native OAuth
before opening a Session. CodeBuddy's native managed product configuration can
override routing and also carries security policy, so it cannot simply be
cleared to force a binding. Cursor editor BYOK does not establish CLI support.
These paths retain native configuration rather than advertising a generic
Provider binding. See [Providers](providers.md#protocol-and-capability-matchmaking).

Cloudflare's development Responses contribution uses Codex's existing custom
header materializer and native OpenAI model spelling. Its isolated Codex
0.162.1/Linux check covers native model listing, streamed tool continuation and
explicit reasoning effort without an OpenAI key. Vendor/model capability stays
experimental until independently established. OpenCode's Responses driver
requires an upstream Authorization key; its Agent declaration and materializer
refuse gateway-only custom-header authentication through the shared matcher.
Chat retains its arbitrary validated secret-header support. OpenCode
1.19.0/Linux also completed isolated account Chat streaming, a real Read and
tool-result continuation with the exact `openai/gpt-4.1` wire id, account bearer
token, gateway-id and three public policies. This is native feasibility for
that configuration; vendor/model capabilities and other Agents stay unverified.
Copilot carries public
headers in `COPILOT_PROVIDER_HEADERS` and Grok in `extra_headers`, but both send
their key only in the headers their own drivers know. FX and Gemini retain their
own existing restrictions. See [Cloudflare Provider contracts](providers.md#cloudflare-ai-gateway-03-development).

### Session skills (0.3 development)

The lazy Agent declaration projects `capabilities.skills`; the host's single
runner resolver selects native session-directory delivery or the existing
Action-backed index. A documented mechanism alone does not enable injection.
The shared Session prompt producer includes full Happier built-in guides inline
only for explicit Session skill selections, for both delivery kinds. Inherited
skills keep descriptions; both native and index delivery advertise the existing
`skills_read` tool to load matching skills on demand. This session-bound read
returns the admitted body directly without a shell read of `SKILL.md` or a read
approval; Codex's existing first-party tool auto-approval includes it. Agents can
also use explicitly selected guidance directly. It consumes the same skill plan: Off, excluded,
masked and unavailable guides are omitted. Native files remain available; Account
and plugin skills retain their existing delivery. This does not change shell
approval policy.
Pi's probed `--skill` path supports session-directory delivery but not native
disables or live reload. Gemini 0.64.0's no-login discovery supports its private
home: session items join `.agents/skills`, existing native children remain linked,
and `skills.disabled` merges into the copied settings. Sessions and Runs share
that owner; Windows copies the delivered items into the private home. A failed
optional delivery preserves Session startup and reports refusal.
OpenCode 1.19.3 and Kilo 7.8.15 stay index-only: configured custom native roots
evade static masking and the injected same-name copy wins. OpenCode's inherited
wildcard permission can also override a specific deny. Oh My Pi 18.12.3 keeps
the native bare name but exposes the injected collision under a renamed alias,
so it also stays index-only. Cursor and Grok use a session-only plugin directory
after isolated no-login probes of their documented launch arguments.
Auggie 0.36.0 uses its existing custom ACP argv owner with `--plugin-dir`.
Its released marketplace scanner rejects linked plugin files, so the declaration
requests `materialization: 'copy'`; the runner passes that requirement to the
daemon's existing Windows copy branch on every platform. The daemon's single
Session tree carries both the Claude plugin manifest and a local Auggie
marketplace manifest pointing at that same tree. No plugin stages another copy
or writes a native skill folder. Auggie prefixes catalogue entries with
`happier:`; native disables and live reload remain unsupported.
Kimi Code 2.2.0 stays index-only: an additive `extra_skill_dirs` probe passed,
but placing injection in a private user-tier home overrides a same-name native
skill from a configured extra root. That layout is not a safe substitute for
the additive TOML mechanism.
Native roots are read-only discovery inputs, not proof that an unprobed launch
loads an injected directory. Authenticated model invocation and physical platform
confirmation remain release checks for these development-source contracts.

The Agent's optional `preflightSessionControls.resolveNativeSkillDirectories`
projects extra launch directories from its exact non-secret Settings and runtime
descriptor. Runner preparation, live reapply, Session-owned Runs and spawn
previews scan those directories through the same declared project-root patterns.
Claude uses its existing launch-settings resolver, including SDK
`additionalDirectories`; an explicit unified-terminal descriptor supplies no
SDK-only roots.
Discovery reads only regular `SKILL.md` files. An unreadable or special entry
retains failed-root uncertainty, so it cannot unmask a library skill. Found folds
physical directory aliases and combines their Agent coverage, while retaining
distinct copies, declared-root failures and plugin ownership/confinement.

In 0.3 development, Claude supplies plugin-owned Found roots through
`preflightSessionControls.resolveNativePluginSkillRoots`. Its native installed
registry and effective enable settings select the applicable install, including
project/local records for linked worktrees. Default and manifest-declared skill
directories stay confined to that real install. Cache modification times do not
select Claude plugins. Found downloads revalidate the recorded scope and current
enablement through the same contribution; plugin roots never participate in
native masking. Other Agents may still declare their own static plugin patterns.

Claude SDK launches keep their requested MCP isolation when organization policy
rejects strict or dynamic MCP configuration. In development source, that startup
refusal becomes non-retryable `claude_managed_mcp_policy_conflict`, including
public Session/Run rejections before input effects; there is no weaker retry.
Managed-file presence alone does not prove that native policy loaded. A terminal
launch still presents the native refusal because its inherited terminal output
does not enter the SDK error classifier.

Claude's development-source Session skill catalog uses the existing
`sessions.catalog` facet. Native initialization supplies membership, including
user-only skills; source-file metadata only attaches an unambiguous path.
The host's existing catalog projection and send-time identity resolver consume
those entries. Claude's shared native submission boundary preserves the user's
text and supplies references to explicitly selected skill files, so several
user-only invocations do not depend on the model-side Skill tool. Skill bodies
are not pasted, and literal dollar-prefixed words are not parsed as invocations.

Codex's development-source Session catalog reads skills and vendor plugins on
the Session's running native client, including during a turn. Startup and
successful skill reloads set `skills/extraRoots/set` on that same client;
catalog reads request a fresh native skill snapshot, start no additional
process and do not set roots. Disposing the
Session removes its catalog binding. Unbound controls retain fresh native
clients. Account and external-plugin skills use the same delivered tree,
including folders whose names differ from their frontmatter. Native catalog
membership still determines the returned rows.

Declarative ACP Agents use the same lazy normalizer and one host ACP composer.
The optional `skills.sessionDelivery` block selects `env_path_list`,
`defaults_file_env`, or `native_config_skills_dir`; it accompanies a matching
`session_dir` capability rather than creating another runtime carrier. The
composer preserves inherited paths/defaults and user configuration, owns private
launch files, and releases them with the launch. The native skills subdirectory
is a portable component inside the private Agent directory. Copilot and
CodeBuddy's source leaves append their documented extra-directory environment variables; Qwen
uses a private defaults file, including native disables; Devin uses a private
config root containing retained native skills and session skills. The matching
lazy manifest projection must be published before these paths are selected.
No-login discovery or launch acceptance, together with launch contract checks,
establishes these development-source declarations.
Authenticated model use remains a release check after enablement. These contracts
do not claim released availability or completed live QA.

In development source, Claude's SDK `Skill` tool events and Codex's dispatched
skill input items provide declared usage evidence. Claude's terminal path and
other native-delivery Agents do not promise native usage coverage. Index Agents
record successful Session-scoped `skills.read` calls. The captured Claude Code
2.1.296 tool event verifies the `input.skill` shape and accepted native invocation;
it was produced against an isolated loopback model fixture, not a real tenant.
Codex parsed shell reads remain unreported until a real native vector establishes
their contract. Account `lastUsedAt` is therefore a recorded-use fact, not a
guarantee that every native Agent's use has been observed.

The bundled `happier` skill uses the same library list and read Actions as Account
skills, with a content-digest revision and read-only first-party provenance.
Session-scoped `skills.read` can serve its bundled bytes without an Artifact;
the current Session plan still must match its id, name and digest. Turning it
off changes the existing reach rules and never reseeds them.

Delivered library skills use their library id in the registered Session skill
catalog. Native skills keep their Agent catalog identity. This lets the composer
deduplicate session and library rows, and lets its identity-only mention resolve
against the same current catalog at send time. Library picks delegate selection
to the existing Session/draft owner; P8's sheet controller supplies the single
apply notice shared with the composer. Composer mounting remains Lane 12 Main's
integration work; these are development-source contracts, not release claims.

---

## Configured ACP definitions (0.3 development)

The configured ACP storage contract has one private Account catalog owned by
`packages/protocol/src/acp/catalog/catalogRowsV1.ts`, with a strict definitions
record and the `account_acp_catalog` envelope domain. Definitions are instances
of one declared **Custom ACP Agent** contribution, owned by
`packages/plugins/custom-acp/src/agent/**` and declared by that plugin's manifest.
Its identity is `{ pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }`;
each strict authored Agent target also carries its `definitionId`. A definition
does not create another Agent identity or runtime registry. The tolerant stored
target reader maps the 0.2 `{ kind: 'configuredAcpBackend', backendId }` selection
to this contribution and the same definition id; new requests and writes use the
strict current target.

The current configured selection owner also supplies the qualified contribution
key, runtime descriptor, runtime authority and Session flavor. Machine inventory
and install jobs retain that key with the definition id, within the admitted
Account's existing namespace. CLI dispatch resolves the declared routing id
separately; a local `custom-acp` routing or retained descriptor does not become
the current published instance identity.

A configured definition offers in-turn steering only when its saved
`capabilities.supportsInFlightSteer` switch is enabled. Sessions and background
Runs use the capability projected from that definition.

Configured definitions can declare `runtime.permissionModeMapping`, using the
same strict permission-intent mapping schema as authored ACP contributions.
Each value may be a native mode id, `null`, or an ordered nonempty list of
native mode ids. Lists choose the first candidate advertised in the opened
Session's `availableModes`; an absent advertisement or no matching candidate
refuses configuration before prompting. The order is the declaration's
preference, independent of the Agent's advertised order. A native mode override
continues to take precedence until cleared.
The Account launch owner projects it through
`configuredAcpRuntimeConfiguration` into the existing ACP definition; catalog
edits and transfers preserve it. `runtime.stderrRules` remains optional and
independent, so a mapping does not require unrelated stderr rules. Older
definitions still parse without either field. A retained detached input requires
a concrete native mapping for its resolved intent and refuses before prompting
when that mapping is absent or null; a default native mode or capability hint
does not establish permission semantics. This is a 0.3 development-source
extension of the existing Account catalog, not another policy or runtime owner.
Candidate lists require the matching development host; older strict readers
reject this new authority-bearing shape rather than ignoring it. The Manifest V2
declaration and SDK runtime API 1 remain closed under the unpublished
[SDK direct-cut contract](compatibility.md#sdk-protocol-evolution); this adds no
released client update floor or rollback adapter.

Custom ACP currently declares no Connected Account purposes. In 0.3 development,
Connected Account discovery and launch options therefore return no compatible
services for a configured definition; explicitly supplying a binding is refused
by the qualified-purpose authority before Connected Account credential lookup. The spawn
result retains `connected_service_qualified_purpose_authority_unavailable` as
its launch-error code, rather than treating the selection as malformed input.
A command such as `opencode acp` uses its
own native authentication configuration. It does not inherit the OpenCode
Agent contribution's Connected Account purposes or Provider-binding adapter.
Use the OpenCode Agent target when selecting its supported Connected Accounts.

In 0.3 development, requester launches that cannot inherit the custodian's native
Account state use the shared native-home materializer with an isolated `HOME`.
The Custom ACP contribution declares no native configuration, state or credential
files to import into that home. Because nothing in it is declared, a reopening keeps
the existing home as the Agent left it instead of replacing it. On Windows the launch
also points `USERPROFILE` at that home.

In 0.3 development, configured definitions carry a typed `launch` (`command`,
`npm`, `archive`, or `uv`); the stored reader folds predecessor `command`/`args`
into a command launch. `resolveAcpLaunch` is the single CLI launch owner.
Command Node and package runners use the shared managed runtime normalizer under
`packagedRuntime/packageRunner`; pinned npm definitions use the existing managed
Agent CLI installer and its declared package bin, while archive definitions use
the descriptor-taking runtime installables adapter. Session launch installs a
missing managed definition on first use, then resolves it again before spawning.
Probes resolve installed launches without installing a missing definition.
The development command editor's **On your machines** check invokes
`agents.acp.backends.upsert` with `dryRun: true`. It checks the unsaved command
through the existing machine capability probe and writes no definition or
install. Each row distinguishes found, missing, offline and unknown; an explicit
check retries the probes, and editing the draft invalidates the displayed result.
Pinned uv definitions use host-managed uv with managed Python and tool directories
inside the definition's version root; a system uv or Python is not required.
Managed launches use Account + definition id + version roots. Pin changes acquire
another root and leave an older Session's executable intact. Archive and npm
acquisition share the existing promotion lock, preserving a version another
acquisition already installed. Captured requester contexts use their authenticated
Machine actor's namespace, including when that actor differs from the custodian.
Absent admission or unstamped private requester-child custody returns
`ACP_CATALOG_UNAVAILABLE` before managed acquisition. A damaged retained version
requires the daemon's guarded repair/removal; Session first use cannot replace it.

Definition install/update jobs refresh the admitted Account catalog before
capturing the requested pin. Custodian jobs use the installed daemon Account's
existing hydration owner; guest jobs use their captured requester Account ports.
An older background catalog observation cannot decide that a just-added
definition is missing. Uninstall retains its ability to remove an owned managed
install after the definition has been deleted.

Executable inventories expand contributions through
`packages/protocol/src/agents/executionTargetV1.ts#listAgentExecutionTargetsV1`.
An ordinary Agent contributes one target; Custom ACP contributes one qualified
target per configured definition, or none without definitions. The declaration
catalog can retain the container for administration, but selection, allow-list,
review and Voice inventories use concrete targets. Target schemas and key
formatting remain strict and require the definition id.

In unreleased 0.3 source, review eligibility is projected by the CLI's
`buildReviewEngineInventoryItems` owner for executable Session and Run Agents,
including configured ACP targets. Native JSON support is not an admission
requirement for a generic review: the shared ReviewProfile prompt, parser and
repair turn remain the output contract. Native schema delivery is an optional
transport improvement. Review starts consume the selected Run profile's inventory
retention policy; ephemeral engines do not acquire follow-up support merely
because they were launched through `review.start`.

The demanded `review.engines.list` result consumes the existing Machine Agent
readiness owner for setup and unavailable reasons. Setup-required reviewers stay
in the roster; Account-disabled filtering remains a separate explicit choice.
A capability snapshot alone does not establish the Machine's authentication
readiness. Clients consume the projected readiness rather than probe again.
The inventory offers narration when the selected launch model has structured
output support in its native or Provider catalog. A selectable engine whose
model lacks that evidence still supports findings.

Captured review scope belongs to `reviews/scope/resolve.ts`, which consumes
the retained comparison metadata or admitted PR revision range before ambient
workspace state. All adapters consume that resolved scope. Finding
`scopeAttribution` belongs to the shared strict-output normalizer, not the
engine or a UI reader: it uses positive captured before/after location evidence
and keeps incomplete, conflicting and unlocated findings unknown. Review
history and a Seen before link do not establish pre-existence.

In 0.3 development, `backendTargetRefV2.ts#readBackendTargetKeyV2` is the
presentation reader for retained or derived targets. It returns the canonical
key or `null` for an unresolved target, without selecting a replacement Agent;
unexpected source failures still propagate. Session preset compatibility and model
presentation consume that result, while requests and writes keep strict
validation. The Protocol Account-settings parser normalizes target-keyed maps
before validating their values, so an invalid stored target does not discard
valid neighboring preferences. Explicit canonical entries take precedence over
predecessor aliases.

Voice settings use the same catalog target projection as Voice execution for
model preflight, preserving the configured definition instead of reconstructing
a target from the presentation id. The public Voice Agent setting resolves
catalog keys through the Protocol target reader before capturing the selection
tuple. An unresolved presentation target stays unavailable in settings and the
Session composer; it never becomes a substitute executable Agent.

In 0.3 development, Voice Settings and readiness Actions read the canonical
Agent inventory rather than overlaying a failed Voice attempt. A typed Agent
sign-in refusal refreshes that inventory for the admitted Account and Machine,
recomputing native and Account-pool readiness together. A different selection
does not inherit the refusal.

In 0.3 development, the Voice picker and public Settings Actions share bundled
choices from `listSelectableBundledAgentExecutionTargets`. Saving a bundled
preference does not require a reachable execution machine or a ready configured
ACP catalog. Installed choices use the answering client's selected-machine
catalog; configured ACP choices also require the Account's ready ACP catalog.
The existing headless Settings Action path still serves bundled choices.
Saving a preference does not establish execution readiness.

The definition id survives picker selection and draft persistence/reopening,
then the daemon admits the installed contribution and the exact catalog row.
Admission refreshes that row through the scoped Account catalog owner; a ready
cached projection is not proof that a definition just saved on another client
is absent. UI New Session and `session.spawn_new` use this same daemon admission.
The host's existing runtime descriptor carries the selected definition into the
runner. `accountConfiguredAcp.ts` owns captured Account custody and configured
command, arguments, environment, authentication metadata, runtime options and
capability resolution; the contribution uses the public ACP runtime. There is
no configured-only host runtime or synthetic per-definition identity. A deleted
definition or unavailable catalog refuses launch and requires selection repair;
it never silently selects another definition or a bundled Agent.

Daemon launch in 0.3 development carries that admitted selection and captured
Account context into execution-surface resolution. Runner bootstrap retains the
admitted runtime descriptor when terminal presentation supplies none. Session
CLI preconditions validate the definition's resolved command through the same
Account ACP launch owner, rather than requiring a synthetic `custom-acp` binary.
A missing executable returns the existing `agent_cli_missing` setup refusal.
Other launch failures retain a redacted `launch_error` code and message through
daemon transport and the optional `launchError` on `session.spawn_new` errors;
the existing outcome and retry policy remain authoritative. These are source
contracts; loaded-daemon launch and first-reply acceptance require live QA.

Configured definitions use one typed `launch`: a user-authored command, a pinned
npm package, a per-platform pinned archive or executable, or a pinned uv package.
The stored reader folds 0.2's top-level `command` and `args` into the command
launch; current writers emit only `launch`. Package-runner commands share the
managed runner owner with MCP servers. npm acquisition uses the existing managed
Agent installer, and Account-defined archives use the descriptor-taking
installables adapter and first-use ensure path without registering another Agent.
uv acquisition uses the same job and first-use launch owner. It installs the
exact package pin through managed uv and resolves its named or sole installed
executable; other ambiguous package bins require an explicit launch command.

Registry archives verify a published SHA-256 digest on download. An absent digest
is reported as `not_published`; manifest-declared pinned archives still require a
digest. Raw executable assets use the same install, integrity and promotion owner
as extracted archives. These contracts are development source, not a release or
composed-runtime certification claim.

The Account row is authority only for those configured definitions. Bundled and
plugin Agent projections remain available while that row is absent, loading,
partial or unavailable; configured entries appear only from a ready scoped
catalog. New Session waits for this readiness only when its selected entry is a
configured backend. A genuinely empty Account can become ready-empty, but a
failed read or envelope admission must retain its unavailable reason rather than
publish an empty success.

Retained authored transport semantics use the existing typed ACP `stderrRules`
contribution seam. The CLI reads these facts from the current Agent catalog;
the UI reads the admitted bundled Agent declaration published by the canonical
generator. Neither imports an Agent package to translate a retained recipe.
Missing declarations or rules leave transport translation unavailable rather than
changing optional bundled-plugin membership. The predecessor Kiro recipe's status
command/parser is retained
as closed compatibility data, not promoted into a new executable authentication
runner. Private SavedSecret references remain under the shared reference and
resource mutation owner. Consumer cutover and composed runtime validation are
still being integrated; the row contract alone does not certify Agent startup.
See [private catalog encryption](encryption-account.md#private-agent-provider-and-connected-account-catalogs-03-development).

## What lives where (sources of truth)

### 1) Shared manifest + runtime metadata: `@happier-dev/agents`

Where:
- `packages/agents/src/manifest.ts`
- `packages/agents/src/localCli.ts`
- `packages/agents/src/auth.ts`
- `packages/agents/src/acp.ts`

What belongs here:
- canonical ids/types (`AgentId`, `AGENT_IDS`)
- CLI identity contract (`detectKey`, `cliSubcommand`, `flavorAliases`)
- local CLI UX metadata (`machineLoginKey`, login support, docs URL, login launch defaults)
- declarative auth probe metadata
- built-in generic ACP launcher/runtime metadata
- resume contract (`resume.vendorResume`, `resume.vendorResumeIdField`)
- cloud-connect mapping (when applicable): `cloudConnect`
- prompt slash-command facts: `accountSlashCommands` names the Agent's own sign-in commands, which the
  host prompt loop (`apps/cli/src/agent/runtime/providerAccountSlashCommands.ts`) answers with a notice
  and never sends or steers to the Agent (Antigravity: `/login`, `/logout`); `promptSlashCommandsRunAnywhere`
  lists the built-in commands an Agent runs when found anywhere in a prompt, so `buildProviderPromptWithReplaySeed`
  applies `makeHappierReplaySlashCommandsInert` (U+2060 after the slash of those quoted commands only; paths
  such as `/tmp` and other `/word` text keep their bytes), keyed by the Session's current `flavor` plus the commands
  the live session published (`metadata.slashCommands`). The one owner is
  `apps/cli/src/agent/runtime/prompt/happierAuthoredPromptText.ts`; it covers every Happier-authored block and
  never the user's typed text: the replay seed, the in-prompt Session system prompt and agent composition
  prompt, every block `renderSessionInputContextPromptV1` adds (relayed agent messages, references, follow and
  worker updates, returned answers) through its `inertHappierText` parameter, and Execution Run input. A plugin
  declares both in its Agent definition's `core`.
- in-flight steer reply boundary: `runtimeInput.inFlightSteerReplyBoundary: 'usage_report'` (Antigravity)
  says the Agent acknowledges the steered prompt at once but keeps streaming the reply in progress until its
  ACP `usage_update`; the host transcript projection keeps that reply's tail in its row and starts the steer's
  reply after the usage report. A steer that arrives before the reply starts waits for the usage report that
  ends that reply, not the empty one agy sends at turn start.
- tool auto-review: an ACP definition's `sessionUpdates.project` may return
  `toolMetadata.autoReview` (`{ decision: approved | escalated, mode?, trigger? }`); the host keeps it on the
  tool call (`_acp.autoReview`) and the UI tool header shows auto-approved or asked (and why).
- ACP session reopen: the generic ACP backend reopens with `session/resume` (no replay) when the Agent
  advertises `sessionCapabilities.resume`, and with `session/load` while a caller captures replayed history;
  the composer re-applies the Session's model, effort and mode after either. `session/list` results are
  filtered to the requested folder, because an Agent may ignore `cwd`.

What does **not** belong here:
- app-only visual assets (images/icons)
- app navigation/routes
- CLI implementation details (argv/env/paths)

### 2) Cross-boundary contracts: `@happier-dev/protocol`

Where:
- `packages/protocol/src/*`

What belongs here:
- daemon RPC request/result shapes the app must interpret deterministically
- stable error codes (spawn/resume failures, capability errors, etc.)

Example:
- `packages/protocol/src/spawnSession.ts` defines `SpawnSessionErrorCode` + `SpawnSessionResult`.

The retained CLI library's Claude `RawJSONLinesSchema` and `RawJSONLines` exports
share `packages/protocol/src/agents/claude/rawJsonLines.ts` with native transcript
ingress. Claude's settings policy and predecessor outbound message-metadata
normalization live in the same Protocol domain; the plugin owns the settings
contribution and its derived defaults.

### 3) CLI agent catalog: `apps/cli/src/agent/catalog/**`

This is the CLI’s deterministic projection of Agent plugin contributions into catalog entries:
- `apps/cli/src/agent/catalog/registry.ts` exposes `AGENTS` from the resolved contribution registry
- helper resolvers such as `resolveCatalogAgentId(...)` live under `apps/cli/src/agent/catalog/**`

First-party Agent-specific runtime leaves live under:
- `packages/plugins/<agentId>/src/agent/**`

Generic ACP runtime/catalog machinery lives under:
- `apps/cli/src/agent/acp/**`
- `apps/cli/src/agent/acp/catalog/**`

That split is intentional:
- `packages/plugins/<agentId>/src/agent/**` is for Agent-owned implementations
- `apps/cli/src/agent/acp/**` is for Agent-agnostic ACP plumbing
- built-in generic ACP agents such as Kiro are declared in `@happier-dev/agents` and consumed by the generic ACP layer
- `apps/cli/src/backends/**` is retired host-backend residue and must not be recreated

#### One catalog projection for bundled and contributed Agents

`apps/cli/src/plugins/projection/registry/projectManifestAgentContribution.ts`
projects each manifest Agent into the canonical catalog entry. Focused executable
fields from the matching `definePlugin({ agents: { <localId>: ... } })` entry are
bound by generated activation and supplied to the catalog's existing hook owners;
there is no broad Agent-runtime contribution object or parallel catalog path.
Bundled and installed Agents therefore enter through the same manifest and
registration contracts.

A Session host warms its runner modules during a hold. When a reader names the
Agent, the catalog uses the current admitted registry or loads the Agent's bundled
plugin and its referenced manifests. Readers that list Agents acquire the full
catalog.

In 0.3 development source, `catalog.acpRegistryIds` declares the ACP Registry
identities corresponding to an Agent. The same catalog projection carries these
discovery facts into the daemon's Agent projection and the generated cold UI
declarations. `resolveBuiltInAgentForRegistryId` matches those declarations only
on built-in catalog entries; the identities never select an executable runtime.

In 0.3 development source, a bundled Agent's `nativePermissionModes` definition
projects the same native permission vocabulary used by its execution code.
Claude's runtime and shared presentation both consume its plugin-owned mapping;
the UI does not reconstruct native labels from the Agent's mode group. Explicit
native tokens such as `acceptEdits` remain distinct from canonical permission
intent aliases. This does not change persisted intent normalization or make
`plan` a permission: the shared permission layer still falls back to Read-only
for that legacy selection.

A bundled Agent carries facts such as its vendor-resume level in the host's own
`@happier-dev/agents` tables. An installed Agent has no host table, so it declares
those facts in the manifest `catalog` block
(`PluginAgentCatalogV2Schema` in `packages/protocol/src/plugins/contributions/v2.ts`)
and reaches the identical catalog contract. `catalog.vendorResume.support` is the
Agent's declared level; without it the host infers `supported`/`unsupported` from
`capabilities.sessions.open`, which cannot express `experimental`. An Agent whose
level resolves to `experimental` without a catalog-owned resume hook fails closed at
`apps/cli/src/session/runtime/catalogHooks.ts#getVendorResumeSupport` and therefore at
the daemon spawn resume gate. In the current development runtime, asynchronous
Session resume and runtime-preference lookups use
`apps/cli/src/agent/catalog/runtimeEntry.ts#readCurrentCatalogHook`, shared with
Connected Account catalog lookups. It acquires the current runtime lease and
its demanded Agent entry before reading executable hooks; the initial declaration
snapshot alone cannot establish whether a lazy hook is available.
Session capability-apply facts use the Session's captured registry, matching
its skill delivery declaration. Experimental resume predicates are demanded
from that same leased Agent entry through the catalog hook owner; the global
current catalog cannot override an incumbent Session's captured support facts.
Connected Account launch projections qualify declaration-local state-sharing service IDs
with their owning plugin ID before host continuity decisions compare account selections.
In 0.3 development, the account-settings parser also normalizes persisted Agent flavor aliases
through the generated presentation identity owner. An `agy` state-sharing choice and risk
acknowledgement become `antigravity`; an existing canonical entry takes precedence when both
keys are present. Readers preserve the user's isolation choice, and current parsed settings use
the canonical Agent key.

Connected Account generation application uses the explicit launch continuity contract.
`continuity.generationApplicationScope` distinguishes per-session process authentication
from a genuinely shared live auth surface; declared request-time auth uses retain their
own application scope. A native credential directory does not establish live adoption.
Qualified credential revisions use the existing refresh/distribution owner and preserve
the exact service, profile and revision through rematerialization. Each Session or Run
still needs its own application evidence.

The current plugin-preview source contract also keeps two narrowly data-only
facts in that same `catalog` declaration without routing them through a runtime
aggregate or catalog-entry hook. `codingPromptBehavior.blocks` is an ordered,
strictly validated list of bounded prompt text; the only conditional form is
`when: 'disableTodos'`, which the canonical coding prompt composer evaluates.
`resumeChecklist` is equally closed: its sole allowed declaration is
`{ includeLoginStatus: true }`, which the existing checklist merger translates
into that Agent's `cli.<agentId>` resume probe. An Agent cannot declare an
arbitrary callback, prompt hook, checklist id, or host capability list through
either field.

An Agent declares Session Runtime Activity through
`capabilities.sessions.runtimeActivitySnapshots`. This projects to
`runtimeActivityApplicability: 'supported'` and starts the Agent's Activity slot
at `unknown` until the runtime reports a snapshot. Use the declaration when every
supported runtime mode can report its initial snapshot. Without an Agent-wide
declaration, the slot starts at `idle` and accepts `runtime-activity-snapshot`
events from the bound runtime. Both paths use the same slot and publish observed
changes to `runtime.activity`.

Session token accounting has its own positive declaration,
`capabilities.sessions.usageReporting: true`. The bundled definition projects
this fact through the same manifest as an installed Agent. Omission does not
promise reporting, and usage-limit recovery is a separate capability. The UI
reads the current declaration through `supportsAgentLifecycleCapability` with
`capability: 'usageReporting'`; an opened runtime's published support refines
that answer, so an unverified runtime mode cannot inherit another mode's promise.
This is a 0.3 development source contract, not a claim of released availability.

In the 0.3 development source, Claude usage observations retain the native
record UUID, so transcript replay keeps the same ingest key. Available native
timestamps also retain a replayed row's original coverage position. Observations without a
native record, including freshly fetched Pi usage snapshots, receive a UUID
instead of a counter that restarts on reopen. The server counts the latest final
snapshot plus subsequent turn deltas; total contribution IDs name only counted
rows. The CLI usage publisher returns a sent, skipped, or failed result and logs
sanitized warnings for transport failures, including a disconnected legacy transport.
It does not retain a retry outbox.

Pi reports each completed assistant response against its active Happier turn.
The live observation uses Pi's persisted message entry ID, which the native
usage importer also uses. A turn that makes several model calls can therefore
carry several usage observations. Session stats keep their cumulative scope
and supply context and any history that the runtime did not witness, including
usage before a resume.

Claude's foreground assistant usage carries the explicit request turn from
its SDK or unified terminal operation through the native runtime event and
Session usage publisher. Historical replay, unbound sidechains and whole-Session
summary residuals do not acquire the current foreground turn. Previously stored
rows without a turn remain visibly unallocated; observing a later commit does
not backfill their attribution.

Plugin authors bind executable Agent behavior through one
`definePlugin({ agents: { <localId>: ... } })` entry. Current public fields on
a custom Agent entry include `providerBinding`, `sessionRunnerFactory`,
`daemonSpawnHooks`, `providerCliAttach`, `cliSessionCommand`, `cliAuth`,
`connectedAccountLaunch`, `preflightSessionControls`,
`terminalPromptSubmitVerification`, `sessionStartup`, and
`vendorResumeSupport`. Generated activation registers only the selected
focused fields together with the factory. `cliSessionCommand` is the public
owner for Agent-native `happy <agent>` argument projection: its optional
builder receives parsed Agent arguments plus host-resolved settings,
environment, and start origin, and returns bounded JSON Session options.

In the current development source, the admitted Session factory's asynchronous
`resolveTerminalPresentation` selects `runner`, `managed_terminal`,
`provider_attach`, or `none` using the requested host and admitted settings and
features. It captures its Agent-owned runtime descriptor before Session creation;
the private runner bootstrap carries that launch intent separately from Agent
authority. Fresh Session metadata and the selected opener consume the same
descriptor. An existing Session's accepted descriptor wins over fresh process
defaults. An explicit Workflow launch choice for the same Agent goes through the
canonical inactive-Session runtime snapshot: it may select a different driver
while retaining native Session recovery identities and handles. A different
Agent is refused, and adoption of a retained live process keeps its actual
descriptor. Current feature admission still fails closed.

The opened Session's `prepareTerminalPresentation` then prepares its exact native
identity and returns an optional-client attach target, a terminal launch plan, or
the actual managed terminal handle. The host never substitutes a static terminal
launch for a missing selected-session operation. ACP-only runtimes without a
presentation surface remain headless. Bare terminal authoring remains a distinct
service, not a second selected-session launcher.

Session-control preflight uses one host-owned environment boundary. The capability RPC resolves
the selected Session preset through the same preset and Saved Secret owners as Session launch,
then layers selected Connected Account materialization on top. The cold-probe sanitizer still
removes unrelated ambient credentials; only explicitly selected preset and account material is added
back before the Agent contribution runs. This applies to the probe only: a person's own Session or
Run gets the variables they exported on the Machine, including a provider key when nothing is picked,
and a picked account, key or Provider excludes the Agent's other sign-in names (see
[Launch environment](runtime-core.md#launch-environment)). Model, mode, config-option, and passive-setup probes all
consume that same environment and include the selected preset identity in their cache scope.
The capability request carries the preset ID in `profileId`.
In 0.3 development source, the sanitizer takes executable overrides, native-home keys and
declared control keys from the selected Agent contribution. It preserves common operating-system
keys without scanning the Agent catalog or admitting ambient authentication declarations. The
shared passive-setup result is `AgentPassiveRealtimeSetupResultV1`; its wire shape is unchanged.
In development source, every discovery method validates supplied Connected Account bindings;
malformed input returns `connected-service-preflight-failed` before credential resolution.
The app's shared capability invocation keeps CLI preflight replies under the daemon's native
operation lifetime, including preparation and cleanup; the transport budget bounds setup only.
This applies equally to installed Agent plugins. A lost reply retains `outcomeUnknown` rather
than claiming that the native inventory failed or is empty.

In 0.3 development source, Session-caller start admission owns omitted Session
preset and Connected Account inheritance for Session spawn, attached Runs,
Review/planning/delegation/Voice, Approval reviewer Roles and Workflow leaves.
The same Agent on the same Machine inherits the authenticated baseline per field,
even when a caller or Role chooses a model. Explicit source/native/default choices
retain precedence; incompatible attached inheritance requires a typed child choice.
This applies to installed Agents through their declared identity and compatibility
adapters, without Agent-id branches. Each child rematerializes the selected account
or pool under current credential admission. See [attached child selection](providers.md#attached-child-selection-03-development).

In development source, native execution-run structured-output admission uses that same preflight owner
with the Run's Connected Account selection and Saved Secret overlay. A retained
Run probes under its requester Account and plugin occurrence, rather than the
daemon's foreground credentials. The host-private offered-model request carries
those selections. Its offered-model reader returns the published descriptor,
including a last-good descriptor after a failed refresh even when structured-output
support is unknown. Voice reads the same descriptor's published context window;
an absent window does not acquire a default. A required read of an unreadable catalog,
or a failed refresh with no selected-model fact, returns `model_catalog_unavailable`.
Typed snapshot or transport failures retain their cause. Only the separate
structured-output admission gate requires supported structured output for intents
that require native schema delivery, returning `model_structured_output_unsupported`
for unknown or unsupported capability. Generic Review uses its shared prompt,
parser and repair path when native support is unknown, unsupported, or the catalog
cannot be read. On a catalog read failure, a Review with a walkthrough leaves
the model context window unspecified and uses the prepared runtime's input
budget when available. The Run still requires its requester's credentials for
the selected runtime.
Reading a model fact does not make that admission decision.

In development source, an Agent's optional `preflightSessionControls.prepareLaunchEnvironment`
reuses its native account preparation after the host admits the exact selected-account operation.
It receives that operation's Connected Accounts service, sanitized launch environment
and selected model ID when the caller has one;
ordinary catalog callbacks continue to receive environment presence facts. The host removes
prepared assets before retiring account materialization. Its complete prepared environment also
retains explicit key removals; the daemon cannot reintroduce a removed native home.
Preparation may append native command arguments containing public configuration or
environment references, and may return the runtime's model catalog confidence.
All command-backed catalog paths consume those prepared arguments; unverified
account models remain withheld before static or fallback catalogs are considered. OpenCode,
Pi and Oh My Pi use the same qualified-account preparer for this path and Session launch, so
pre-start discovery sees the selected account's native configuration and request-auth assets.
Oh My Pi declares its native credential environment destinations from its Connected Account
purposes. Catalog probes and daemon launch prerequisites consume the same qualified launch
materializer before running `omp models --json`; neither path performs separate account
preparation or model discovery. Native AuthStorage inventories remain static candidate diagnostics;
they do not establish selected-account model entitlement. Direct Session and execution-run opens use that same account
preparation. A fresh native Oh My Pi launch with a selected Connected Account requires an
explicit model or an admitted Provider model. Without one, preparation refuses before credential
materialization or ACP startup with `agent_startup_model_reconciliation_failed` and the startup
failure reason `model_selection_required`. Resume preserves the native model, and preflight
listing remains available without a launch model. Sessions retain authority-change observation;
finite runs release observation after native admission and retain their admitted credentials
until explicit disposal.
An unavailable catalog preserves an Agent's declared freeform selection capability, allowing
an explicit model choice without treating discovery failure as proof that selection is unsupported.
Explicit CLI model probes, including configured ACP definitions, run on the selected Machine.

In 0.3 development, the New Session and Session model pickers reuse the model-list
observation across model choices in the same launch context. Their list probes keep
the Session preset, runtime and credential selection. Mode and configuration probes still
carry the selected model ID so the controls can follow that choice.

OpenCode server-mode model discovery reads the managed native server's provider inventory through
the same client and model normalizer as bound Sessions. Standalone CLI model listings are no longer
a second discovery source. Runtime-id and equivalent concrete Agent-target probes share one cached
observation; selected accounts, Session presets, runtime variants and configured definitions retain their
separate scopes. OpenCode ACP discovery uses the host's native Session-controls snapshot instead.

In 0.3 development source, OpenCode's qualified account descriptors own its
purpose, service, credential kind and native delivery facts. Its manifest,
supported-service projection, request-auth origins and native credential
suppression derive from those same descriptors. Adding account support changes
that declaration and its native serializer together; it does not add a second
eligibility list in model discovery or launch.

In development source, a declared stdio ACP preflight command also supplies model, mode and
config-option discovery through the same host process and authentication owner. These reads
use the initial `session/new` snapshot immediately; command discovery alone waits for the
matching `available_commands_update`. Model choices fall back to config options only when the native
model snapshot is absent or invalid; an explicitly empty native model catalog is authoritative.
Mode choices retain their config-option fallback for empty or malformed legacy arrays, using the
existing ACP control normalizers. Explicit Agent-owned control callbacks override this shared ACP behavior.
The same config-option owner resolves the model selector for preflight and running Sessions:
an explicitly declared `modelConfigOptionId` is authoritative; without one, a dedicated model
id/name takes precedence and a category fallback is usable only when unambiguous. Categories
(`mode`, `model`, `model_config`, `thought_level`) are optional presentation hints, not required
correctness inputs. Other `category: 'model'` options remain ordinary adjacent controls. For example,
a Provider selector scopes the available models without becoming a model choice itself.
The full advertised catalog keeps its array order, native ids, labels, descriptions, categories and
groups. Controls for the observed current model project into that model's existing `modelOptions`;
session-wide selectors remain independently discoverable in the config catalog.
Native model ids are nonblank opaque strings: in development source, the model Action, Session
selection references and transition coordinator preserve their exact bytes, including surrounding
spaces. Provider-connection model ids retain their separate Provider validation rules.
The catalog's optional `modelConfigOptionId` carries the producer-resolved selector identity through
runtime events, Session metadata and preflight. An absent identity remains unresolved; clients do
not infer it from category, names or a literal `model` id.
Draft discovery carries optional `configOptionOverrides` through the existing preflight request and
cache scope. The host applies standalone controls in native advertised order to its temporary
`session/new`, consumes each successful setter's complete snapshot before the next control, then
derives the model catalog again. The canonical model selector and model-scoped controls are excluded
from this standalone pass. A failed setter returns the last accepted config/model observations with
`refreshError` and the native `refreshErrorMessage`, preserving actionable guidance instead of
presenting a static fallback as an applied choice.
An accepted model snapshot, including an empty catalog, remains authoritative if a later setter
fails; the existing same-scope cache cannot resurrect earlier choices. Its existing observation
timestamp records that accepted snapshot, not a separate freshness or ordering guarantee.
As in an opened Session (`composeDeclaredSelectorModelState`, shared with `AcpBackend`), a declared
model selector owns preflight model membership; legacy `models` only add controls for the same
ids. A custom-runtime Agent declares that selector as `catalogs.modelConfigOptionId` on its ACP
preflight declaration. An Agent that reports model-scoped options only for the selected model
declares `catalogs.modelScopedOptionsDiscovery: 'select_each_model'`: the models read alone
(`probeAcpSessionControls`) selects each other listed model once with `session/set_config_option`
in its temporary Session, records that model's options, then restores the original selection,
all under the probe's existing signal and never with a turn. A model that cannot be selected keeps
no options. Antigravity declares both (`packages/plugins/antigravity/src/agent/runtime/preflight.ts`).
An Agent choosing ACP at runtime can use the optional host
`probeDeclaredAcpSessionControls` method to consume that same normalized snapshot. Codex uses
this path for ACP and its native `model/list` reader for App Server; a host without the optional
method leaves ACP discovery unavailable rather than substituting App Server's catalog.
Declared control hooks own readiness of their selected executable; mode and config-option discovery
does not require a separate interactive CLI when those hooks exist. Native probes without a declared
hook retain their CLI readiness check. The host closes the temporary native session when supported
and disposes its process after inspection.

In development source, native composer discovery uses `probeCatalogs` through the same host
preflight boundary and each Agent's `preflightSessionControls` contribution. Agent-native leaves
live in `packages/plugins/<agentId>/src/agent/**`; host consumers receive separate native command
and typed skill catalogs. A slash command remains a command unless the Agent exposes a typed
skill catalog. The new-session composer demands discovery only for `/` or `$`, retains the
successful snapshot for its mounted launch scope, and leaves local slash rows available while
native discovery is pending. The scope includes machine/server/account, operational backend and
runtime descriptor, project, Session preset, Connected Service bindings, and selected authentication.
Preset selections carry the strict V2 `SecretReferenceOverlay`; the daemon materializes those
references through the launch secret owner.
Explicit Connected Account selections require a declared native credential destination and usable
materialized credentials; unsupported selections fail before native discovery. Native-only and empty
bindings continue to use native authentication without account materialization.
Catalog cancellation waits for native cleanup and already-started host filesystem work before
returning, removing acquired temporary authentication artifacts. Pending credential retrieval is
not joined; cancelled preparation cannot start further host artifact work.
Selected native skills retain any agent-supplied identifier and source reference through structured
input. Catalog reference identifiers synthesized for lookup are not native invocation identifiers;
entries without a native identifier retain name/source-path resolution. An older daemon without
`probeCatalogs` contributes no native pre-session rows.

Pre-session discovery requires managed prerequisites to be ready: the canonical managed-dependency
executable resolver requires readiness and does not install missing dependencies. Actual session
launch retains its configured installation policy.
Gemini pre-session probes receive the host's native `CI=1` control to suppress OAuth browser launch;
cached authentication remains usable, while missing authentication reports discovery unavailable.

In development source, the OpenCode V2 native catalog client waits for the selected project's
plugin inventory through `GET /api/plugin` before reading models, commands, or skills. OpenCode
can return empty catalogs while activating a cold location. The client follows the activation
wait used by the OpenCode V2 CLI. Each client shares an in-flight activation wait per directory
and remembers a nonempty plugin inventory. If the plugin route returns 404 or the inventory
stays empty through the wait, the requested catalog determines the result. A later read can
retry an inconclusive wait. Model and Agent discovery still surface transport and server failures.
Each catalog read fetches current data from that location. Startup model
reconciliation, pre-session discovery, existing-session catalogs, refresh, and legacy skill lookup
use the same client. Discovery creates no Happier session and sends no native prompt or inference
request. OpenCode V1 retains its direct native catalog reads.
[OpenCode V2 CLI activation wait](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli/src/services/plugin-startup.ts)

The current development Copilot plugin probes `copilot --acp` through that host-owned JSON-RPC
client, passing the host-selected working directory to `session/new`. It projects observed effort
choices onto the current model only; it does not infer other models' reasoning support. Model
selection uses the existing `projectSetModelResponse` seam on the config-option path, retaining
previously observed controls on unselected models. A complete authenticated per-model probe walk
remains separate follow-up work.

In development source, the generic ACP backend accepts the legacy
`session/set_model` success response without a repeated model catalog. An empty
acknowledgement selects the requested model from the already observed catalog,
preserving its model controls and publishing `current_model_update`. Returned
model state must still agree with the request; an Agent's explicit response
projector remains responsible for its own acknowledgement format. This legacy
response contract has only optional metadata in the
[ACP v0.10.8 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/v0.10.8/schema/schema.unstable.json);
the current protocol prefers
[session configuration options](https://agentclientprotocol.com/protocol/v1/session-config-options).

In development source, ACP Agents declare model catalog provenance with
`models.catalogConfidence`. The shared catalog membership owner withholds
unverified rows and model configuration choices while retaining native
active-model state and controls for acknowledged model changes. Grok declares
`account_unverified` for selected Connected Accounts because its native ACP
catalog can contain bundled fallback rows without exposing whether account
discovery succeeded. Its separate model-list preflight uses the normal native
`models` command for selected accounts, as it does for native login.

In the current development source, daemon model, mode and config probes demand the exact Agent
registration from the authoritative plugin runtime and retain its lease for the operation.
`withAgentPreflightCatalog` serves both capability RPCs and in-process Action inventories. The
acquired catalog entry owns the settings, native/selected authentication context, probe variant and
executable adapter together; reading
only the cold manifest projection cannot discover a lazily registered adapter. Cache scope includes
the existing plugin occurrence, so replacing that occurrence cannot reuse the predecessor's probe
result. Standalone CLI probing without an authoritative runtime retains its declaration-only
behavior. Capability ingress normalizes current V2 and predecessor V1 backend targets through the
canonical target normalizer before resolving probe context.

In development source, native Claude model preflight resolves one endpoint and credential target
from the Agent's ordered declaration. Explicit auth environment values precede the user settings
`apiKeyHelper`; setup OAuth and the saved native login follow it. The plugin interprets effective
settings sources through the canonical Claude settings reader. Only an enabled user settings helper
runs during preflight, since project and managed helpers require separate workspace authority.
Malformed JSON, a non-object user settings root, or a non-string helper setting is skipped, matching Claude's noninteractive settings behavior.
The host executes an eligible helper as a shell command on the execution machine in the selected workspace directory. A configured helper failure shows the built-in catalog and an unavailable refresh without selecting another account.
The host retains the containing request's cancellation and deadline through helper execution and HTTP
body completion. Gateway prefixes and declared auth headers share the existing observation and cache
owner. A file-backed Claude Cloud gateway sign-in takes precedence over a saved Claude.ai sign-in.
Discovery uses the gateway's saved origin and requires its recorded TLS certificate pin in addition
to standard verification. An expired credential, missing or changed pin, or conflicting explicit origin
makes discovery unavailable. A saved Claude.ai sign-in is eligible only for the default endpoint.
An explicitly selected Connected Account uses its existing authenticated observation path.

Native model discovery in the app shares `sync/ops/modelDiscovery.ts` between the existing preflight
hook and voice catalog requests. The same hook serves new-session details and the current session's
deferred model picker, including inactive sessions. Opening the detail demands discovery; refreshing
uses the existing machine capability RPC and does not resume the conversation. The native results
remain integrated with the session picker's existing Provider groups and exact model-selection
action. Display and native selection admission consume the same resolved catalog context.
When the Machine returns a typed model-probe cause, the picker exposes it in Technical details.
An unavailable Codex executable and an invalid app-server model-list response carry distinct
diagnostics. A classified Codex model-list authentication refusal carries `agent_signed_out`
for the probed Machine. A valid empty model list is still a successful observation.

In the current development source, a custom native Session publishes its live model and mode
facts through `context.session.services.models.bind(source)` and
`context.session.services.modes.bind(source)`. The Session publication scope owns one binding
per catalog and retires subscriptions with that scope. The host projects modes through the
existing current-publisher metadata writer into `sessionModesV2`; plugins do not write owner
metadata. Mode inventory is distinct from model Provider membership and selection policy.
The replaceable Session adapter forwards both catalogs to those same host publishers and
rebinds them on native replacement, ignoring callbacks from the retired runtime.
`null` inventory means unknown or unbound, while a successful `[]` is an authoritative withdrawal.
Current mode facts come from native observation or accepted application, never a desired override.
The canonical V2 catalog permits an unknown current mode while preserving known selectable
options. Readers prefer it over retained V1/ACP aliases; the same writer projects strict
`sessionModesV1` compatibility only when the accepted current mode is known.
In development source, the host checks an explicit native mode against this observed inventory
at Session open and before configuration updates. A missing mode returns
`native_agent_session_mode_unavailable` before prompt delivery; an unobserved inventory or the
native accepted current mode retains the Agent's authority. A mode named `default` is an explicit
native identifier, not a host-selected fallback for another Agent's configuration.
Session-owned Runs carry the same live catalog binding into admission. OpenCode's native
configuration owner also consumes the shared selection rule for detached execution contexts,
which have no Session catalog-publication service.

Host-managed ACP Sessions use those same model and mode bindings at startup, on
resume and for live ACP updates. Initial selections are applied before publishing
the accepted startup state. Execution runs do not overwrite their parent Session
catalog. The UI compatibility reader derives a legacy implicit `plan` mode only
when the advertised or static catalog offers it; explicit requested mode IDs retain
their pending state even when discovery has not confirmed them.

OpenCode server Sessions observe their location-scoped native inventories at startup and on
connection/catalog events. Failed reads retain the previous inventory and emit a default-on
diagnostic; successful empty reads clear it. V2 zero-turn model, agent and reasoning selections
use the exact native Session writers before reporting application. V1 selections remain deferred
until the next prompt. A fresh V1 Session seeds only its initial native default from the ordered,
visible-primary Agent inventory; a resumed Session does not guess that default or treat staged
intent as accepted current state. V1's local TUI selection is not an ongoing server observation.
Before a Session exists, OpenCode's declared mode probe reads that same native Agent inventory
through the scoped managed server and shared normalization. It does not invent a `default`
mode. An ACP selection uses the host's existing ACP Session-controls probe instead.

OpenCode prompt admission retains its authoritative native user-message identity while its
storage write is pending. Native idle may project the exact-parent response during that write,
but successful turn completion waits for admission to settle. An idle already observed at that
boundary rejoins the existing completion owner, including when the native prompt response has
no body. Cancellation and native failure keep their existing interruption paths. This is a
development-source correction; loaded-runtime replay is separate evidence.

In development source, OpenCode publishes native commands through the SDK `available-commands`
event and the host's existing slash-command metadata owner. Known names use the native command
endpoint with their arguments preserved; unknown slash text remains an ordinary prompt. Native
commands resolve structured selections while skipping replay and fresh-system-prompt seeding.
V1 accepts file attachments and waits for completion; unsupported extras or in-flight delivery
are rejected before dispatch. V2 preserves native skill and agent selections and supports steer.
Skill catalog normalization marks synthesized reference IDs with `idSource: 'generated'` and
preserves legacy `location` as `path`. Those reference IDs remain composer identities; native
V2 dispatch resolves their name/path against OpenCode's skill inventory. Supplied opaque IDs
remain unchanged, including values that resemble generated references.
A successful V2 command response completes the callback, which can generate parent work,
a subtask, or no inference.
Actual execution and assistant events supply provider-origin lifecycle and streaming evidence;
the response alone supplies neither a native user message ID nor proof of parent inference.
Built-in V2 config subtasks deliver internal synthetic input to the parent and resume its normal
assistant continuation. Commands are also refreshed after a real prompt is accepted; V2 catalog
reads await the same read-only activation barrier before the first prompt and after refresh.

The existing dynamic-model cache owns stale-while-revalidate, in-flight sharing and exact-key
subscriptions. Scope includes the machine, server, target, working directory, selected Session preset,
connected-service selection and probe context. A successful observation retains its `observedAt`;
failed attempts expose failure while retaining that data and timestamp. Successful empty lists are
authoritative. Noncacheable results stay in memory, and disabled/closed detail consumers do not
start probes or retry timers. Manual refresh forwards `bypassCache` to the owning daemon/Provider
probe rather than only clearing UI state. An older daemon can ignore the optional force input,
so forced freshness requires compatible app and daemon implementations.

For existing sessions, the UI forwards the canonical opaque `runtimeDescriptorV1` through the same
probe context. The host validates its Agent identity and passes it to the Agent's existing probe
variant and adapter callbacks. Agent-owned readers interpret runtime settings; generic UI/host
code does not parse Agent-specific descriptor fields. This lets Codex probe the session's actual
runtime even when the current account default selects another runtime.

In current development, Codex app-server MCP approval requests use the existing normalized
`mcp__<server>__<tool>` subject from the preceding native tool lifecycle event. A session grant
therefore applies to that server/tool rather than every `requestUserInput` approval. Requests
without a correlated MCP item receive a unique per-call subject; completed items and turns
release the correlation. The host permission handler remains the grant owner. It reapplies a grant
through an Agent's own offered choices only for an exact MCP server and tool. A server in the MCP
catalog must also resolve there at that moment; while it doesn't, the tool asks again. In Read only and
Plan no Session grant counts, except for calls known to only read; it counts again after leaving the mode. Plan is
meant either way: as the permission mode or as the Agent's own mode (`resolveSessionModeKind`), also when the Agent
entered it by itself. The Agent's definition names that mode in `sessionModeDescriptor.planModeId`; use the exact id
the Agent announces. Droid and Kiro have none yet, so their own Plan isn't recognised. A server's request
to open a link is a new question each time: it offers no Session answer, and no grant or mode approves it.

Only the host remembers a Session answer. The Agent hears a single yes, because one that remembers by itself
stops asking and would go on in Read only and Plan. For prompts other than MCP tools, the Agent's plugin names what
the Session answer covers in that choice's `allowedTools`, and the host repeats the answer only for an offer whose
names were all answered before. Codex file changes name each file; OpenCode requests name the patterns OpenCode
itself would keep and the working folder, because a Run of the same Session may work in another one. A choice that
names nothing asks again. An answer also decides equal requests that are already waiting. It lasts through a mode or
model change that restarts the Agent, and `/clear` forgets it. Where a repeat can't be recognised, no Session answer is
offered: Codex commands, network access and extra permissions get "Allow once" and the refusals. Lasting choices the
Agent offers in its own words, such as an ACP "always" option or a Codex command rule, stay with the Agent. Older
versions, 0.2 included, stored OpenCode Session answers in OpenCode for the whole project; those apply until removed
in OpenCode.

A successful capability response acknowledges a supplied descriptor with
`runtimeDescriptorV1Accepted: true` after validating and using that context. The shared app
discovery operation requires this acknowledgement for descriptor-scoped requests. A predecessor
daemon that ignores the descriptor therefore follows the existing refresh-failure path, retaining
last-known choices rather than promoting an account-default result into the session's cache.
Requests without a descriptor keep their existing compatibility behavior.

The supported 0.2 predecessor also sends the scalar `runtimeKindOverride`. The host forwards it
unchanged through the existing preflight input and cache scope. Agent-owned mode readers interpret
it without rewriting generic account settings. Codex gives the current descriptor precedence,
then a valid predecessor scalar, then the account default; its variant and actual probe use that
same decision. OpenCode uses its existing backend-mode resolver for both the probe variant and
native discovery, selecting the managed server or declared ACP Session-controls owner consistently.

In 0.3 development source, Codex app-server preflight reads the working directory's effective
`model_reasoning_effort` for the applicable model. Native Session controls use the effort
reported by the opened thread. Each model advertises its supported **Thinking** choices, and an
explicit Happier selection takes precedence over the observed value.

The shared runtime model publisher treats a complete Agent snapshot, including an empty list, as
replacement membership. Canonical and legacy ACP metadata are observations of that same catalog;
the newer observation wins instead of unioning historical rows. Current-model or context-only
facts preserve the catalog timestamp; `observedAt: 0` denotes facts without a catalog observation.
Failed discovery retains the last successful observation at its producer. Static descriptors may
enrich names and descriptions of an authoritative Provider probe, but cannot restore omitted
capabilities or controls. Native requested/applied model facts remain separate from catalog
membership, so catalog refresh does not silently change a saved selection.


Pi model discovery (development source) uses one plugin-owned extension to read structured model
names, search priorities, and reasoning support from Pi's registry. The model picker uses Pi’s
priority between equally relevant search results and preserves catalog order when browsing.
Preflight runs a no-input, no-session print command;
the host materializes its declared temporary extension and selected request-auth extension arguments
through the existing scoped execution lifecycle. Runtime discovery runs in the background on Pi's
session-start event. Both use Pi's registry refresh and cache; explicit refresh forwards `force`,
and only configured providers are selected. Current-model and thinking-value updates preserve the
catalog observation time rather than reporting new membership.

Pi's native registry supplies model candidates, not proof of ChatGPT account entitlement.
Preflight labels these candidates as static diagnostics; runtime snapshots declare
`catalogConfidence: 'account_unverified'` for the shared host membership owner to withhold.
Current-model facts and explicit model commands remain separate from that membership.
A new Session or finite Run with a Connected ChatGPT account therefore requires a concrete
model choice and returns the existing `agent_startup_model_reconciliation_failed` refusal for an automatic default,
with the closed `failureCause.failureReason: model_selection_required` and no automatic retry.
The runner diagnostic, durable Session issue and launch Action retain that reason;
choose a model through the existing model selector before retrying. Retained
Sessions can resume their native model, and an explicit choice still uses Pi's model-selection
path; the provider remains authoritative for whether that account accepts the chosen model.

The additional Pi native account purposes (Kimi Code key, xAI key, Meta Model API
key, Gemini key/Vertex service account and GitHub Copilot) use the same preparation
for preflight, Sessions and finite Runs. Fresh launches require an explicit model
qualified by one of the selected native providers; the same typed refusal covers
an automatic default or a model from another provider. Vertex selects
`google-vertex`; Gemini API keys select `google`. Resume reachability and
next-prompt model changes retain their existing Pi owners. Muse subscription and
Antigravity native routes remain undeclared pending their separate transport proof.

Older Pi APIs without a completion receipt expose their structured local choices as a static/error
fallback. That fallback cannot replace a previous successful dynamic observation. Offline, failed,
or malformed discovery retains the last good list. Pi 0.84.4 can incorrectly report a successful
receipt when another internal refresh supersedes it; this upstream limitation prevents a complete
freshness guarantee in that case. Happier does not inspect private registry state or add retries to
hide the missing receipt semantics.

In 0.3 development source, `capabilities.tools` may declare
`mcpToolControl: { off: 'hidden' | 'blocked', approval: 'native' | 'host' }`
and `mcpToolLoading: 'every_turn' | 'on_demand'`. These facts use the same
manifest admission and catalog projection as other Agent capabilities; a
consumer must not guess control support from delivery alone. An absent control
declaration means unproven, not host approval. The SDK open/configuration carrier
is `mcpToolPolicy` beside `mcpServers`. Host-controlled Agents receive Allow as
Ask and rely on the canonical live host decision. Native approval requires
actual same-mode Allow-to-Off and Allow-to-Ask revocation through that leaf's
configuration path; a declaration or synthesized permission request is not
proof. Development launch paths that accept tool policy request native Ask
instead of granting native Allow until revocation is proven. Emitting Ask is
not proof that a path reaches host approval; for example, Claude's native
`dontAsk` confinement does not provide that mediation. A host session grant must
not become a native
“always” grant that bypasses the next host decision: the OpenCode and Codex MCP
reply adapters return a one-call native approval while the host owns the grant.
Native detached Runs likewise need proven revocation before native approval is
declared; the open-request carrier alone does not provide it. The MCP contract
kit distinguishes launch-time hiding from live call-time blocking and observes
real server receipts as well as approval ordering. Source fixture evidence does
not by itself admit a first-party declaration or certify a vendor launch path.

Kilo's development ACP path refuses ambiguous server aliases and tool aliases
that lose the raw MCP name. For example, `file.read` and `file_read` both become
`file_read` in its native spelling, so neither alias can establish the tool's
identity. The existing ACP permission path cancels these requests before policy
or execution; a launch-time tool policy is not a complete name inventory.
Uniquely recoverable names still reach the live host policy owner, and built-in
Happier binding names remain governed by the Action owner.
For a recognized Happier Action, Session and detached Run permission handlers
carry that owner's permission-mode decision into the exact offered native
one-call choice. This does not grant shell access or bypass the Action's own
authorization and confirmation; ambiguous or unavailable offered choices remain
pending.

In 0.3 development, Session and detached Run Happier tool execution also
consumes the host Action permission decision. An effective Read-only or Plan
permission refuses writes, external effects, and dangerous Actions before
execution with `permission_exceeds_ceiling`, including calls delivered without
a native permission offer. Read Actions remain available under their usual
policy. Plan permission allows the existing mode and goal controls for the
calling Agent's own Session under each Action's usual policy. Read-only and Plan
both let a Session post its own update (`session.update.post`), because that changes
no file and sets nobody else to work. A Run stays refused: its post would appear in
its lead's Session as the lead's own. Both also let the Agent of a Workflow step publish
that step's draft (`workflow.run.invocations.publish_draft`). The host reads the step's
record and allows the call only when the record names the calling Session or background
Run as the one that received the step's input. Other steps, other Runs, a helper Run of
the Session and completing the review stay refused.

In 0.3 development source, OpenCode's server runtime requires the Happier MCP
bridge only when the Session or Run open request supplies it. Detached Runs may
omit the bridge while retaining native tools and any selected user MCP servers.
A supplied bridge with a missing command or refused registration blocks prompt
admission before a native prompt is sent. Explicit no-tools opens have no MCP
dependency. Servers without dynamic MCP registration retain the existing
warning-only unsupported path.

OpenCode V2 registers the built-in Happier bridge in direct tool mode. This
exposes named Happier Actions to the model and preserves native call identity
for Action approval. The existing Session tool naming projection supplies the
native name budget on both dialects. Other MCP servers retain OpenCode's
configured tool mode.

In 0.3 development source, Pi receives user MCP servers through its existing
native tools extension for Sessions and detached Runs, including MCP-only launches
without the built-in Happier bridge. The host's shared MCP resolver selects and
materializes the servers; Pi writes the open-request record to its private 0600
config and registers `mcp__<server>__<tool>` tools over retained stdio connections.
For restricted permission intents, the extension consumes the canonical native-tool
selection after MCP discovery, including the selected MCP and Happier bridge tools.
It reapplies that selection at native turn start; Pi's static CLI allowlist would
exclude the tools discovered later. The provider-request hook witnesses the actual
serialized MCP tool names. Successful turns combine that inventory with native
call identities to publish complete binding usage, including delivered tools that
were unused. Missing or changing inventory remains partial; schema bytes remain
unknown, as in Claude's native witness.
Off tools are omitted at launch. Before each exposed MCP call, the extension's
confirmation carries the native call id over the existing RPC dialog route.
The host correlates it with the preceding tool-start event and requests approval
through the canonical host handler; unrelated dialogs remain questions. Unknown,
duplicate or retired call ids fail closed. Shutdown closes the connections and
removes the private config. This does not introduce a daemon MCP proxy.
The Pi extension registers original shared parameter documents, checking
document-local JSON Pointer targets before either native-bridge or user-MCP
catalog registration. Missing targets refuse registration. At Pi's supported
`before_provider_request` hook, only non-strict Anthropic tool schemas are
repaired from canonical `getAllTools()` parameters filtered by `getActiveTools()`
before matching the serializer's tool names. Inactive definitions cannot shadow
an active tool after OAuth casing changes. The complete document,
including root constraints, `$defs`, `definitions` and recursive references,
survives the serializer. OpenAI and Google retain the original shared schemas.
Native OAuth tool names and request metadata are preserved. This is a Pi-owned
presentation adapter; authoritative Action and external Tool input validation
remains at its existing owner, and strict sampling is not forced.
Every Happier Pi launch includes `--approve`, so the user-selected project also
loads its native skills, extensions and settings. Live vendor and Windows checks
remain separate from the source tests.

Installed external Agent plugins and bundled Agent plugins are peers at the public Plugin SDK
boundary. A manifest declaration is admitted by the same host policy and receives the same public
services; bundled code does not prove external-plugin support when it reaches through a private host
import. In particular, Agent preflight and launch must resolve personal or shared Saved Secret
references through the canonical catalog/materializer before entering the plugin callback. A plugin
receives only the scoped materialization inputs declared for that operation, never unrestricted
secret-store access or authority derived from being bundled.

The Plugin SDK and external Agent authoring surface remain a Developer Preview until an installed,
external-style packed plugin proves the relevant activation, launch, reload/update, failure, and
uninstall journeys. Source-level registration or a built-in-only test is not that proof.

Do not add a second builder for a contributed Agent's catalog entry. Manifest-only
facts (id, CLI subcommand, CLI detect/auth spec, Connected Service ids) stay in
`agentCliMetadata.ts#createManifestAgentCatalogEntry`; every hook-shaped fact belongs to
the hook family.

The CLI detect spec and static auth facts are manifest-owned for **every** Agent,
bundled or installed. `createManifestAgentCatalogEntry` projects executable
resolution from `cli.executable`; `cli.auth` declares login support, bounded login
arguments, credential environment keys or JSON credential paths, and whether a
status command is noninteractive. These fields never select an Agent parser or
transfer process, environment, filesystem, or credential custody to plugin code.

For a separated Machine member in 0.3 development, launch preparation at
`agentCliBinding.ts` resolves the Agent through the canonical member policy:
endpoint path overrides and inherited `PATH` are ignored, while a member's
declared user install or the managed install is accepted. The selected
executable and JavaScript runtime, where required, are then qualified for the
member's native UID and retained for launch. An owner-private binary or
configuration cannot substitute for it. If no runnable install is available,
launch returns `agent_cli_not_runnable`, names the Agent and asks the Machine
owner to install it. The RunAs shim executes the prepared launch without
selecting a different Agent binary or falling back to the daemon identity.
Machine inventory describes its own probe identity; an owner-visible installed
binary alone does not prove member readiness.

In 0.3 development source, `cli.commandPolicy` also carries the closed
`daemonAutostartDefault: 'preferLocalTui'` declaration. The same manifest
projector supplies the command descriptor consumed by CLI dispatch for bundled
and installed Agents. Codex declares its existing direct-terminal default here:
an unset daemon-autostart preference stays disabled in a TTY, while an explicit
preference, a daemon-started invocation, or malformed start-origin arguments keep
their existing admission behavior.
`sessionFlags` names the options an Agent's own `buildSessionOptions` reads, such
as Pi's `--continue`. The terminal builds the command from the manifest, before
any plugin runtime is loaded. On the 0.3 development line, the bundled CLI
argument grammar partitions native Claude Code options and Codex App Server
configuration overrides from Happier controls and the first message. Native
arguments travel with the local launch input. Agent manifests continue to
declare the Session flags read by their own `buildSessionOptions` contribution.

In the development daemon inventory, `installed` records an admitted native
runtime or a runnable CLI established by the launch resolver. Optional version
metadata cannot revoke that executable fact, and an installed server dependency
alone does not establish it. Required setup dependencies come from the selected
runtime transport, not the list of executables a plugin is permitted to invoke.
An admitted custom Session or execution-Run factory without a declared Session
CLI is installed without a CLI probe; its launch owner still acquires the
dependencies required for the selected execution.
Inventory cache scope includes the manifest-declared executable lookup environment,
including vendor bin roots and alternative-binary fallback controls, independently of
whether the request also probes sign-in status.

When static credential presence is insufficient, the same Agent entry may provide
the focused `cliAuth.detectAuthStatus` callback. The host gives it only
`runDeclaredSystemToolCommand`, restricted to the plugin's manifest-declared system
tools, and continues to own command resolution, process lifetime, cancellation,
environment, and bounds. Claude, Codex, Kiro, and OpenCode are current positive
consumers; no host table or private aggregate selects this behavior.

An Agent that answers without any sign-in declares `cliAuth.worksWithoutSignIn`. The
daemon then sends `signIn.required: false`, so the installed Agent counts as ready and setup
offers an account as a choice. It says nothing about a guest: only an Agent whose launch
needs no credential of theirs keeps it for them. OpenCode and Kilo declare it.
When it depends on how the person set the Agent up, `detectAuthStatus` answers
`{ state: 'unknown', signInRequired: false }` instead, with the same effect; `logged_out`
still refuses the launch. Codex reads this from its own `account/read`
(`requiresOpenaiAuth`) through `withDeclaredJsonRpcClient`, the callback's JSON-RPC access to
the same declared tools. No model provider list exists in Happier.
`observesLocalCredentials` is a different fact: the status can't be known for certain, but a
sign-in may still be needed.

When a CLI's versions need different arguments for a declared `loginLaunches`
entry, the entry may add `cliAuth.resolveLoginArgs`, which gets the declared
arguments and the same command service. If it fails, the declared arguments are
used; a member with their own separated installation always gets those. OpenCode
is the current consumer.

Background consumers run only probes explicitly declared safe for noninteractive
checks. Spawn admission supplies the final child environment to the host-owned
credential and command probes, after Session preset, Connected Service and Provider
overlays and unsets. Neither that environment nor credential contents are passed
to the plugin callback. A successfully authorized and materialized Provider
binding uses its own credential transport rather than requiring native CLI login.

#### Claude plugin runtime contracts (development)

In 0.3 development, the Claude unified terminal keeps an accepted Happier turn
open when Claude stops its foreground turn with detached tasks it launched still
outstanding. The ordered native notification for one of those tasks links its
follow-up to the same Happier turn. That turn settles on its final reply once the
owned tasks have been accounted for, or on cancellation, failure or process exit.
Session input results still use the accepted turn and its committed final reply.

Claude resolves the config directory from explicit Session launch values and
the Session host's inherited selectors. The native launch and Session runtime
descriptor use that same selection. The host expands `~/` and `~\` against
the effective user home before it opens the selected native config directory.
An explicit unset of `CLAUDE_CONFIG_DIR`
keeps the vendor key absent.

For an isolated Claude Session, Happier publishes the native resume ID and transcript
path together after Claude's owned stdio submit hook and a matching new row in that
file. The Session runtime captures the baseline before acknowledging the hook.
The native filesystem process reads the one granted file as the member, inside the
member's native home. A turn without a persisted row leaves the identity provisional.

Claude session retention is owned by the Claude plugin's Account settings declaration,
settings contribution and runtime account-settings hook. The generic daemon controller
reads the existing scoped Account settings service, inventories native and materialized
profile/group homes through their existing owners, and publishes hook results in machine
state. Startup, reconnect, Account changes and completed materialization refresh the same
controller; requester-bound materialization consumes the requester’s scoped settings service.
The Account period is a minimum. The existing physical-file settings guard extends
shorter user-level `cleanupPeriodDays` values and preserves longer ones. An absent value
and the legacy `providerDefault` variant leave native settings in place. Local managed
retention declarations take precedence, and unreadable managed settings block Account
writes. The counted Machine Action can shorten an unmanaged period down to the Account
minimum. Reports identify observed setting values and their daemon source. Offline reports
remain the last confirmed observations.

An isolated Agent-member home receives the host-captured Account choice immediately
before the member launches its provider, through the existing plugin editor. The private
launch frame carries only that Agent's declared nonsecret callback settings. The member
admits the selected bundled plugin from its executing CLI, checks plugin/Agent identity and
plugin/CLI versions, and activates only that plugin. Missing or mismatched bundled code,
and external callbacks without this same-build authority, produce a sanitized warning and
skip this optional application without borrowing ambient Account settings. Persisted member
settings survive transient credential cleanup. Clearing the Account minimum leaves those
files in place. The daemon's live report covers its
host-owned native/profile homes, not an unobserved member launch or member-home success.

Claude launch settings share one merger for raw `--settings`, required permissions and the
shared-transcript-store retention safeguard. A separate configuration home sharing native
`projects` cannot launch with a shorter period than an explicit native user-level value.
The same physical settings authority retains deliberate launch overrides; isolated stores
have no cross-home maximum. Native-home provenance follows the generic materialized
environment contract, including direct terminal launches, rather than a Claude branch in
host dispatch. Retention does not change Happier transcript storage or restore deleted files.

Explicit Claude effort selections in 0.3 development remain explicit native launch
arguments even when they equal the model catalog default, including exact admitted
Provider options. An absent selection still inherits native settings. Launch and
live controls share the plugin's effort resolver. Unified terminal convergence
requires native effort evidence; model changes and disabling Ultracode carry the
selected regular effort, and applying regular effort restores an enabled Ultracode
selection in the same ordered controller update. Accepted deferred effort selections
remain desired launch settings for subsequent controls, without becoming native evidence.

The Claude plugin owns the native JSON-stream Agent SDK protocol integration with
the Claude Code CLI. It does not depend on the `@anthropic-ai/claude-agent-sdk`
npm package; the SDK changelog below documents the upstream message contract.

In 0.3 development source, SDK lifecycle observations use the native stream's
`initialize` / `hook_callback` protocol. Ordinary SDK queries do not create a
command-hook forwarder, loopback hook server, or hook-secret files. Before an
observation reaches the Claude adapter, the public Session hook service's
`observeSessionHook` method passes it through the same host-owned transcript-path
grant rule used by authenticated command hooks. Resume therefore retains its
native transcript evidence. Confined SDK permission hooks and unified terminal
command hooks keep their existing handlers; native callback cancellation retires
the corresponding in-process observation without sending a late response.

In 0.3 development, native SDK Sessions and detached runs request Claude Code's
`--include-partial-messages` output on the existing JSON stream. The SDK codec
projects genuine text-block starts and text deltas through the existing
`message-delta` event before committed assistant text; complete assistant/result
records do not synthesize duplicate text deltas. Replay, sidechain and cancelled
query text cannot acquire the foreground turn identity. Voice can begin segment
preparation before the final response, subject to actual provider output and the
existing Voice segment boundary.

In 0.3 development source, both native terminal launch paths prepare the explicitly
selected Claude config home before spawning. They seed Claude Code's onboarding-complete
flag and a missing theme without copying another account's `.claude.json`, changing
credentials, or granting project trust. Existing native fields and project trust records
are preserved; unreadable or malformed configuration fails before launch with
`claude_terminal_config_unavailable`. Workspace trust remains a separate decision under
the Account's Claude workspace-trust policy.

Unified terminal launches enable Claude's bypass-permissions mode only when the
user explicitly selects YOLO/bypass. Default, Auto and Plan do not add the native
`--allow-dangerously-skip-permissions` flag: Claude Code 2.1.296 shows its bypass
warning for that flag even without starting in bypass mode. A later mode change
that the running native mode cycle cannot reach remains unapplied and requires
a restart; it never silently widens the launch mode.

In 0.3 development source, the SDK's shared foreground/control/compaction launch
builder pre-enables live bypass switching only where Claude Code permits it.
Local POSIX uid 0 launches without an existing `IS_SANDBOX=1` or `CLAUDE_CODE_BUBBLEWRAP=1`
in the effective launch environment omit the capability flag. The selected permission
mode is preserved, including native refusal for explicit bypass under unsandboxed
root. In 0.3 development source, the managed-target acquisition owner supplies
`IS_SANDBOX=1` for isolated targets whose resource records prove Happier created
them (`resource.origin: 'created'`). The existing target launch environment carries
that assertion to the Agent, allowing root launches in default and bypass modes
in those sandboxes. Personal Machines, adopted SSH hosts and targets without creation
provenance receive no assertion. This decision does not add a Claude launcher UID
check; terminal launch policy above is unchanged.

Native startup questions retain their occurrence until an applied answer is
acknowledged and settled in the Session. Advancing from workspace trust to the
next native dialog does not cancel the successful trust answer. Occurrence
disposal and an unanswered dialog replacement still cancel their own question.
The host admits native decision application through the permission coordinator's
same completion path. A question already withdrawing its final caller cannot
apply a stale answer merely because its durable cancellation is still pending.

Managed Provider bindings in 0.3 development carry per-connection Claude helper
pins through the Agent provider-binding adapter. `fast`, `default`, and
`strongest` map to `ANTHROPIC_DEFAULT_HAIKU_MODEL`,
`ANTHROPIC_DEFAULT_SONNET_MODEL`, and `ANTHROPIC_DEFAULT_OPUS_MODEL` in the
session-owned launch environment and the existing single `--settings` overlay,
since native settings `env` can override inherited process values. External
bindings preserve native alias configuration. Each unset pin uses the selected Session
model; explicit pins use the same admitted connection catalog and freeform
policy as that model. Changing the effective pins requires a process restart
through the existing binding apply policy; three unchanged explicit pins do
not independently prevent a live Session-model change.

This characterizes Claude Code 2.1.295 against its official
[model configuration](https://code.claude.com/docs/en/model-config) and
[subagent precedence](https://code.claude.com/docs/en/sub-agents): an invocation
model or an explicit Agent definition still wins. Happier does not set a forced
subagent model, rewrite Agent definitions, or write global settings. Native
settings follow the documented [environment precedence](https://code.claude.com/docs/en/env-vars#precedence),
including managed policy above session settings. Native
helper request/application evidence remains part of the composed Provider QA
journey; launch-environment assertions alone do not prove that evidence.

In development source, the existing native effective-model evidence feed also
projects observed effort onto admitted model controls. The SDK pairs captured
launch effort with the first actual main-assistant model from that same query;
initialization and historical replay supply no model or effort proof. An interrupted
query retains its unpublished launch effort when reused. Statusline and verified
terminal-control results report native effective truth. An effort-only observation
refines the last observed model; it cannot promote a launch selection. A model change
without new effort evidence clears effort associated with the previous model. The
terminal convergence path reads this same observed-model owner, including verified
model-only controls and main-assistant evidence. For Claude SDK and terminal
Sessions, the Session host records model changes from provider observations in the
transcript. The first observation establishes the current model. A request
acknowledgement or catalog refresh does not create a transcript entry. Failure to
publish a transcript entry does not roll back the runtime observation.
Pending configuration, deferred controls, and unverified delivery do not supply
an observed effort. Context-only evidence and model catalog enrichment retain
the last observation without advancing catalog freshness. When no effort has
been observed, the existing catalog default remains a fallback, not proof of
native application. Known aliases continue to use the plugin's canonical
effort-support policy rather than catalog membership.

Claude Code supports Low, Medium, High, XHigh and Max on Sonnet 5.5 and Haiku
5.5, with Medium as the CLI default. Fable 5.2, Opus 5.6 and Sonnet 5.6 have the
same options and CLI default. For Sonnet 5.5 and Fable 5.2 the Anthropic API
default is High. The Agent's static catalog supplies fallback model facts.
When an account catalog is available, it supplies the model list and offered
levels, and the native Agent default applies when the catalog offers it.
[Claude Code model configuration](https://code.claude.com/docs/en/model-config#adjust-effort-level)
[Anthropic API effort](https://platform.claude.com/docs/en/build-with-claude/effort#default-effort-level)

In 0.3 development, Claude's native model source starts without an observed model.
Opening a Session or accepting configuration does not turn the selected model into
runtime evidence. SDK launch controls acknowledge the next-query boundary through
the existing deferred configuration result; effective-model observations remain
the only writer of the reported current model. Aggregate usage cannot select a
pending requested model or let an older background query replace the current
query's model. Actual launch-setting changes
retire interrupted-query reuse through the SDK query lifecycle, including model,
fallback, effort, effective Ultracode, workspace policy and skill-root changes.
Unchanged settings and permission-only updates preserve eligible query reuse;
background work retains its existing activity-owned cleanup.

On Unix, Stop allows Claude Code to finish saving an in-progress renewal of its
personal sign-in before forced process termination. The supervisor allows three
seconds for Claude Code's roughly two-second shutdown grace and continues as
soon as the process exits. When the Agent runs on a separate Session target,
its holder sends the signal to the process group with the same grace period.
On Windows, stopping Claude during a renewal can
still lose the refreshed sign-in and require signing in again.

##### Internal transcript event classification (development)

`packages/plugins/claude/src/agent/transcripts/internalEventTypes.ts` owns the closed
classification used by native transcript projection. The Claude Agent definition declares
its released `output`-record exclusions through `releasedOutputTranscriptRecordReader`,
using that same private constant. The bundled-plugin generator publishes the declaration
into `@happier-dev/agents`; its `readReleasedOutputNonTranscriptRecordTypes()` reader
supplies the union of declared types to agent-neutral session-core normalization.
The classifier file remains plugin-private; it has no public package subpath.
Command lifecycle frames are known non-transcript records:
current projection emits no message, and the legacy reader hides rows stored by older
0.2 writers. Unknown native record types still report unsupported content rather than
being declared safe to skip. Progress and system records retain their separate native
lifecycle handling; the UI omits their informational rows. Raw observers remain available
to task and queue lifecycle consumers.

This is a read-forward seam for retained 0.2 `output` rows, including the envelope
written by `cli-v0.2.11` (`98ea8fb76733b1dd785d38c31360179cafa84824`). Remove the
declaration and reader when those writers and their retained data leave support.
The union is intentionally un-attributed: an unrelated Agent's legacy `output` row
with an exactly matching declared native type would also be omitted. If observed,
attribute the row at this reader rather than adding consumer-specific classifiers.

##### Queued SDK result boundaries (development)

The native query's `sdk/promptSettlement.ts` owns submitted UUIDs, exact input
acknowledgments and result attribution. A main-chain replayed user record or a
result naming `user_message_uuid` / `user_message_uuids` establishes acceptance
for that exact input; attributed results remain visible in the transcript.
The SDK runtime consumes results in order and retains the foreground while any
of its submitted inputs remain unanswered. When every submitted input has an
attributed result, a positive `queued_turn_count` for other native sends no
longer blocks completion. Successful and failed results use the same attribution;
normal failure and explicit cancellation behavior remain unchanged.

For native versions without result attribution, positive integer queue counts
retain the existing behavior and zero or absent counts permit completion. With
attribution, an empty queue can retire omitted older result IDs only after the
latest submitted input itself has an attributed answer; this accommodates
Claude's capped result UUID list without acknowledging omitted inputs. A write
proven rejected before reaching the native process is removed from correlation.
No idle event, elapsed time or automatic resend establishes delivery or completion.
The optional queue field was introduced in the
[Claude Agent SDK 0.3.243 contract](https://github.com/anthropics/claude-agent-sdk-typescript/blob/v0.3.243/CHANGELOG.md).

##### Permission hook input changes (development)

The shared permission hook handler in
`packages/plugins/claude/src/agent/runtime/shared/permissionHookHandler.ts` serves
both SDK and unified terminal runtimes. A `PermissionRequest` approval includes
`updatedInput` only when the approved JSON input differs from the original tool
input. This preserves real tool interception changes and permission updates while
avoiding Claude's rewrite-specific rule recheck for an unchanged approval.
`PreToolUse` continues to carry interaction answers in its input. See the
[Claude hook decision contract](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control).
Both runtimes also forward the host hook's cancellation signal to the same
permission engine when the HTTP hook expires or disconnects. The
[runtime cancellation owner](runtime-core.md) keeps finite transport deadlines
and exact request retirement separate.

In unreleased 0.3, the Claude SDK bridge carries provider-required answers into
the existing Session and Run permission owners. Those prompts offer one approval
for the current tool call. A plan proposal also offers Claude's next permission
mode, because Claude requires an answer to every plan. Existing causal and workspace refusals still apply,
and the selected answer returns through the existing native callback.

### 4) App agents catalog: `apps/ui/sources/agents/catalog/catalog.ts`

This is the app’s single public surface for screens:
- screens import from the `@/agents/catalog` entrypoint backed by `apps/ui/sources/agents/catalog/**`
- it composes:
  - **core registry** (`registry/registryCore.ts`) for identity + app config
  - **UI registry** (`registry/registryUi.ts`) for assets/visuals (lazy loaded for Node-safe tests)
  - **behavior registry** (`registry/registryUiBehavior.ts`) for Agent-specific hooks projected from plugin descriptors

First-party Agent UI definitions live with their plugin under `packages/plugins/<agentId>/src/ui/**`. Generated descriptor projections under `apps/ui/sources/agents/registry/generatedBundledPluginEntries*.ts` feed the host registries; do not recreate the retired `apps/ui/sources/agents/providers/**` tree.

In 0.3 development source, `contributes.agents[].ui.identityColor` optionally
declares a display-only `{ light, dark }` pair of six-digit hex hues. Bundled
UI configs consume the first-party plugin's `src/ui/descriptor.ts` value through
the canonical generator; bundled manifest UI declarations remain forbidden.
`getAgentIdentityColor` at the public app catalog reads installed declarations
through the existing Account/Machine-scoped projection and uses one shared neutral
when no valid hue is declared. Usage Agent series consume this owner; magnitude
ramps remain presentation-owned. Hue accompanies the Agent's mark and name and
never establishes Agent identity or routing.

In 0.3 development source, `contributes.agents[].ui.behavior.accountingSourcePresentation`
declares accounting source rows as `{ sourceId, title }`. The title uses the existing
localized string shape: a string or `{ key, fallback, params? }`. Bundled Agents
author the same rows in their UI descriptor. The existing behavior projection
feeds Usage's source labels and source-to-Agent filter identity, including an
installed Agent's qualified identity. Historical accounting IDs stay unchanged;
different sources from one Agent can keep distinct titles.

In 0.3 development source, `contributes.agents[].ui.behavior.cloud` declares
the Cloud destination label and mark, environment fields, controller or
Connected Account readiness copy, payer disclosure, and optional vendor link.
Bundled Agents author the same data in their plugin UI descriptor. Happier
renders the shared Where chooser and Session actions. The Agent's runtime
owns validation and interpretation of its environment selection.

Analytics reads these already-published declarations without discovering native
sources. The opened native-source inventory supplies its exact accounting IDs
through `UsageSourceV1.accountingSources`; it does not own the presentation map.

In 0.3 development source, full bundled-plugin generation publishes Agent ids,
contribution identities, shared definitions, and UI cores from the current authored
Agent set. A package preparation failure aborts full publication before replacing
these projections and reports the package diagnostic. Correct the failed source
and rerun the canonical generator. Bounded compiler-input and static-definition
preparation still unblock dependency builds, and scoped/aggregate publication
retains its existing recovery contract. Before refreshing host declarations,
scoped and aggregate publication require every retained Agent registration's
plugin/local identity to match an admitted manifest Agent. An omitted, invalid,
or renamed declaration fails publication before replacing host projections;
repair the declaration or run a coherent full regeneration to change identity.
Canonical implementation ids may still differ from manifest-local ids.
Target-owned artifact preparation does not replace those host projections.
Shared identity facts can retain an
optional Agent that is absent from the admitted UI maps; identity recognition
does not establish the presence of its UI core.

`getAgentCore(...)` and `getAgent(...)` are nullable even for a bundled id.
`AGENT_IDS` and `AGENT_CORE_CONFIGS` enumerate the admitted UI subset, rather than
every shared bundled identity. The canonical Agent catalog projection owns title,
channel and presentation-backing resolution when a core is absent. Selectable
backend rows omit a missing local Agent unless the selected machine projects it;
that machine's declared presentation remains usable without a local core.
Retained Session identities use neutral presentation, and shared model facts
continue to come from `@happier-dev/agents`. Consumers must not infer UI-core
presence from `isBundledAgentId(...)` or borrow another Agent's configuration.

#### Selectable Agent targets are seeded from the machine's agents projection

`apps/ui/sources/agents/backendCatalog/getResolvedBackendCatalogEntries.ts` is the single
owner of the selectable Agent/backend target rows every picker consumes (New Session, the
in-session Agent picker, Session presets, Sub-Agents, the execution-run launcher, and the Voice
Agent-catalog tools). It seeds from three sources:

- **Bundled seed** — `getEnabledAgentIds(...)` over the closed `CANONICAL_AGENT_IDS` set.
  This owns bundled-Agent selection policy and is applied exactly once.
- **The machine's agents projection** — every non-bundled Agent id in
  `mergedProviderProjectionById`, which the daemon builds from `agentsById`. This is the
  only place a standalone installed Session Agent appears: the daemon's projection
  carries no backend map, so an installed Agent that contributes no configured backend
  has no other route into the client.
- **Configured ACP definitions** from the ready, Account-scoped private ACP
  catalog, projected as definition-qualified instances of Custom ACP Agent.
  `backendEnabledByTargetKey` supplies enablement, not missing definitions.

Every row is then filtered by `readBackendTargetEnabled(...)`, so a user's Settings →
Agents toggle is the one enable/disable authority for bundled and installed Agents alike.

`ResolvedBackendCatalogEntry.agentId` is the **operational** runtime Agent identity, and
`catalogAgentId` is optional bundled presentation/default backing only. A consumer that
needs the Agent behind a selected target reads `agentId` (or
`resolveBackendTargetOperationalAgentId(...)`); collapsing it to `null` because the Agent
is not bundled is what makes model, mode, configuration and resume probing silently
disappear for an installed Agent.

Behavior facts — including New Session transcript storage modes — are read through
`getAgentBehavior(agentId)`, which resolves a bundled Agent's build-time projection and an
installed Agent's projected `plugin.ui.v1` descriptor through the same interpreter, with a
fail-closed neutral floor for an Agent that declares nothing. Do not gate a behavior fact
on `isBundledAgentId(...)`.

In development, machine UI projections are locale-qualified by the shared
`loadDaemonMergedProjectionInputs.ts` cache/request owner. Both
`useDaemonMergedProjectionInputs` and `usePluginUiProjectionCurrentness` subscribe
to the existing `preferredLanguage` Settings value. A local or remote language
change refreshes the projection without remounting its consumers, including when
the daemon registry generation is unchanged; an unrelated Settings update does
not invalidate the projection. An old-language response cannot replace the
current-language cache or retained admission snapshot.

---

## Session current-Agent identity

In 0.3 development source, Session chrome reads identity through
`readSessionPresentationAgentId`: legacy metadata delegates to the shared Agent
resolver, while privacy layout 1 uses only the shared `agentPresentation` fact.
Compact list rows resolve legacy identity before discarding runtime descriptors
and vendor resume keys, storing the result in their existing `flavor` field.
`readSessionRowPresentationAgentId` consumes that compact identity as an open
Agent id, preserving contributed Agents and normalizing retained bundled aliases;
it delegates full Sessions back to the layout-aware reader.
A matching hydrated Session outranks an older compact cache even at the same
metadata revision. Lists, Project and Follow rows, headers, lateral navigation,
process owners and terminal marks retain that presentation identity; absent evidence stays neutral. Composer policy defaults do not brand
an unknown existing Session, while an explicit new-session selection or armed
continuation target supplies the outbound control's identity.

A Session declares exactly one current Agent. Bundled Agents carry only that Agent's released flat
vendor resume key; contributed Agents use the generic native-resume identity carrier. A view holding
multiple bundled keys has no authoritative identity; before this rule had an owner, such a Session
could not be resumed at all.

The single pure projector is `projectCurrentAgentSessionView`
(`packages/agents/src/session/state/projectCurrentAgentSessionView.ts`). It seals three things every
writer used to re-derive:

1. **Declared identity** — `flavor` and the runtime descriptor name the Agent.
2. **One native resume identity** — the `identity.providerSessionId` field is cleared first, which
   drops the generic `nativeResumeIdentityV1`, every Agent's flat resume key, and every catalog-declared
   native session-log path. `writeProviderSessionIdSessionState` then writes the target Agent's id to
   its declared flat field when one exists, or to `nativeResumeIdentityV1` otherwise. A caller can
   never choose an arbitrary metadata key.
3. **State disposition** — a `carry` / `clear` policy for Agent-scoped current projections.

The resume identity is `AgentNativeResumeIdentityV1 = { v, vendorResumeId }` — the Agent's own
conversation id and nothing else. There is no continuity proof (`AM-24`): resuming is what answers
whether a recorded id is usable, and both Agents that support native resume fail loudly rather than
silently starting fresh. The released bare-string form is accepted as the same identity.

Fresh native identity publication in development source uses the shared
`canPublishSessionResumeIdentity` policy in
`packages/plugin-sdk/src/agentRuntime/sessionIdentity.ts`, exposed through the existing
`agents/runtime` SDK seam. A Claude `SessionStart` or Codex thread allocation can identify a
live runner before it has a resumable conversation. That provisional id remains runner-local
for hook and event correlation; it is not yet written as the Session's native resume identity.
Claude publishes after matching native transcript evidence (the SDK resumability path also
requires its submitted-prompt acceptance evidence); Codex publishes after accepted-turn or
native-attachment materialization evidence. Already requested resume identities remain intact.
This initial-publication rule adds no persisted continuity proof or new identity shape and
does not weaken strict native resume: an established id whose native state is unavailable still
fails closed without silently starting fresh or consuming its queued prompt. Loaded-runtime
release validation is separate from these development-source contracts.

Claude SDK lifecycle hooks acknowledge native acceptance independently of ordered
transcript baseline acquisition. The resume-identity owner records prompt acceptance
before acknowledgement and retains promotion work for takeover and disposal; the
source-binding owner retains its acquisition. A pending external source must not
hold `UserPromptSubmit` or a repeated `SessionStart` open in the native process.

Compressed rollout continuation (development source) recognises `.jsonl` and
`.jsonl.zst` through the Codex plugin's canonical filename/search owner. Session
imports preserve physical bytes and exact thread mapping, and discovery prefers
a plain sibling. SQLite retains Codex's logical `.jsonl` path while its compressed
sibling exists; an existing stale path is repaired through the same exact-row
compare-and-set. Host-owned file custody and plugin-owned provider identity stay
at their existing boundaries.

[Codex 0.166.0 owns compressed reads and append-time materialisation](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/rollout/src/compression.rs).
Happier checks reachability without decoding rollouts. Transcript paging,
content discovery and native accounting share a private seekable view of each
compressed rollout version they read. A process decompresses a version once
and reuses it across pages. After a source change, new readers use a fresh view
and existing readers can finish with the old one. The temporary directory owner
removes views on normal process exit and reclaims abandoned views on the next
allocation for this purpose when it can verify the creator is gone. Readers
leave the Codex source file intact.

### Where the id lives, for an Agent with no flat vendor key

The flat `<vendor>SessionId` keys are **generated for bundled Agents only**. A contributed Agent
declares no such slot, so its native conversation id lives in the one agent-agnostic carrier:
`nativeResumeIdentityV1`. The runtime descriptor names exactly one Agent and attributes the generic
identity to it; the Agent-owned descriptor payload remains opaque and is never treated as a resume
carrier.

Both slots have one writer and one reader:

- **Writer** — `providerSessionIdBinding`
  (`packages/agents/src/session/state/bindings/providerSessionId.ts`). A catalog-declared flat slot
  wins when the Agent has one; otherwise the id is written to `nativeResumeIdentityV1`. The runtime
  descriptor is not changed.
- **Reader** — `resolveVendorResumeIdFromSessionMetadata`
  (`packages/agents/src/session/controls/vendorResumePolicy.ts`), in declared-authority order: the
  Agent's session-control adapter (Pi resolves an absolute session-file path as its launch selector),
  then the catalog-declared flat field, then the descriptor slot. The descriptor tier is last, so it
  cannot change any bundled Agent's answer.

An Agent-native resume identity and its launch selector are different facts even when most Agents
use the same string for both. Pi launches with an absolute session-file selector, then validates and
publishes the native provider Session id reported by the opened runtime. The host must not compare
that native id to the path or replace the canonical identity with the launch-only selector.

The host publishes the id through the public `provider-session-id` runtime event and through the
runtime-descriptor publication; the absence of a flat slot no longer suppresses either. Everything
that decides whether a Session can resume — the daemon spawn/respawn path, the CLI listing, and the
client's resume affordance — goes through that one reader, so they cannot disagree about whether a
Session is resumable.

The Agent's own **session-log path** is a separate, still-live fact. It rides the same
`identity.providerSessionId` write as `nativeSessionLogPath`, because the path names exactly one
conversation and an id write that inherited the previous id's path would point a reader at the wrong
log. Both key names come from the manifest resume contract (`resume.vendorResumeIdField` and the
log-path key, still spelled `vendorResumeContinuityProofField` pending a generated-projection
rename), so the projector stays Agent-agnostic. The path is a POINTER offered to a successor Agent on
the same machine; it gates nothing.

Before a reopen with a Connected Account, the resume check uses one hinted file:
`resolveNativeResumeFileHintFromSessionMetadata` reads that path, or for Codex and Pi the exact file
in the recorded `nativeExternalTranscriptSource`. The check still proves the file. Only without a
usable hint does it walk the Agent's declared store, by file name first.

`carry` versus `clear` is the difference between the two Session-level moves:

- **Session handoff** moves the *same* Agent to another Machine, so work state, commands,
  capabilities and intents are still true and are carried.
- **Agent transition** replaces the Agent in place and passes `clear`, so the incoming Agent
  republishes its own slash commands, tools, capabilities, facets, mode/model/config catalogs and
  activity headlines, and the `runtime.*` / `intent.*` session-state fields are dropped.

Session-global facts — identity, workspace, permission intent, history, cursors, terminal — survive
both. The projector is pure and applies no intent of its own: a selected target model, mode or
config is applied afterwards through the canonical intent writers, and the cleared state *is* what an
omitted selection means.

See `agent-transition.md` for the transition flow that consumes this projector.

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
   - Agent-specific hooks for:
     - experimental resume switches,
     - runtime resume gating/prefetch,
     - preflight checks/prefetch + issues,
     - spawn/resume payload extras,
     - spawn env var transforms,
     - new-session UI chips + options.

   In 0.3 development, descriptor-owned per-Home launch URL preferences resolve
   the selected local routing id through `resolvePortableServerIdentityForRoutingId`
   before reading the Account map. A present portable Home entry wins, including
   a blank or rejected value. Only an absent portable entry falls back to the
   original routing-key carrier written by the 0.2 UI. An explicit launch target
   does not borrow the active Home's override; resume retains its existing
   no-active-Home-fallback policy.

In 0.3 development, the canonical bundled-plugin publisher also projects each
admitted bundled Agent's identity, CLI declaration, Connected Account purposes
and Account Settings declarations. Agent detail and the Connected services index
can read these facts without a selected daemon or plugin activation. The existing
Account Settings projection normalizes the groups and excludes daemon-custodied
secret fields. These declarations supply neither an installed version nor a
runtime generation; a current daemon row remains authoritative, including when
it removes a declaration. An external Agent with the same local id never borrows
bundled declarations.

---

## Capabilities + checklists contract (CLI ↔ app)

### Capability id conventions (CLI)

Defined/used in the CLI capability system:
- `cli.<agentId>`: base “agent detected + login status + (optional) ACP capability surface” probe
- `tool.<name>`: tool capability (e.g. `tool.tmux`)
- `dep.<name>`: dependency capability (e.g. `dep.codex-acp`)

### Machine Agent inventory (0.3 development)

`packages/protocol/src/capabilities/machineAgentInventory.ts` owns native Agent
probe requests and their inventory projection. A missing, failed or invalid Agent result
appears in the optional `unavailable` list with its Agent id and reason; valid
results remain in `items`. Invalid whole-response envelopes still fail the inventory.
The app consumes this projection once through `machineAgentCapabilityObservation`.
The daemon capability service uses the same admitted contribution registry as
the Machine roster. It does not re-read Home enablement to decide which Agent
probes exist; standalone CLI discovery resolves its own registry when no daemon
runtime is admitted. Physical CLI installation follows the launch resolver,
including host and managed sources. In 0.3 development, passive discovery
reports a marked image installer shim as uninstalled and keeps any install offer
visible. A package-runner wrapper on PATH remains available with unknown version
and sign-in status. Configured ACP inventory checks command presence. A selected
ACP model or mode request can run the configured package runner, while inventory
does not start it. An explicit install or Session launch can run a marked shim.
An ordinary CLI remains installed if its version probe times out. A later
inventory read can retry version detection without an explicit refresh.
If the selected probe is unregistered (`unknown-capability`), Session readiness
leaves executable validation to the ordinary native launch resolver rather than
interpreting missing inventory as a missing CLI.
For requester-bound native inventory in 0.3 development, the parent leases its
daemon-applied runtime only to project Session factory facts, then releases it
before the existing private filesystem effect pipe executes requester work.
An unavailable runtime produces an empty fact set without per-Agent retries.
CLI, dependency and sign-in probes
run as the requester. The capability service splits parent-only facts from
requester effects once and merges their results; a declaration alone does not
establish native factory readiness. The pipe carries no Account credentials.

Configured registry definitions use the same owner through `tool.acpAgentInventory`.
Its request carries only the requester's closed definition id, title and typed
launch projection, without environment, secrets or origin. The daemon returns
physical installation/version/managed/platform-fit facts for those ids and echoes
the caller's title; it neither reads its custodian catalog nor grants Account
custody or launch admission. Definition rows share a tuple `(agentId, definitionId)`
key across inventory and model persistence. Failed or partial requester catalogs
are explicit unavailable results: retained named rows become stale, while a
successful ready-empty catalog withdraws them through the existing cache owner.

Only the affected Agent becomes unknown and stale, retaining any last-known facts
for display; a successful probe clears that reason. New Session uses the shared
Agent start-block classifier: unknown, failed or stale inventory permits a launch
attempt; only positively known unavailability blocks Start. The daemon remains
responsible for launch admission and its typed failures. Latest-version lookup failure alone yields
`latestVersion: null` and does not invalidate installation or readiness facts.
Agent inventory compares the installed CLI against the latest stable release, so a
stable version can be offered over its alpha or beta builds. The release comparison
is independent of whether Happier can run the update or shows the installer's command.

In the development app, failed whole-inventory reads also retain their classified
failure on the Account-qualified snapshot, even before any Agent row is known.
The existing capability transport and projection owners supply the code; inventory
does not infer a native sign-in refusal from an RPC completion or Machine presence.
Retained rows carry that failure into the shared unavailable status rather than
discarding it as an unclassified unknown. Private transport messages are not copied.
An explicit refresh uses the same roster and detection owners, and a successful
observation clears the failure without changing credential or launch admission.

The development app persists only compact last-known display inputs per
Home/Account/Machine: Agent identity and title, installation/managed state,
versions and update hints, native sign-in display state, platform fit, and keys
of missing dependencies. Installer details and complete dependency/probe objects
are not stored. Saved rows remain offline/stale and cannot authorize a Session
or enable Agent actions; a fresh inventory read restores live detail. The reader
accepts the earlier full-item snapshots and projects them without writing during
read; the next ordinary write replaces them with the compact shape. Persistence
is optional: a quota or storage-write failure returns not-persisted and does not
discard live inventory or interrupt New Session. It does not clear other saved
state or introduce an eviction policy.

In development source, New Session's selected-Agent read omits
`includeLatestVersion` but retains native sign-in detection. Full Agent-picker
reads still request latest versions through that same request builder and
Account/Machine cache. The observation owner retains a known latest version when
the response omits that opt-in fact; an explicit `null` still replaces it.
Fresh authentication facts always replace the old facts. The selected credential's
readiness rules are unchanged.

The daemon's `cliSnapshot` isolates each Agent observation before this projection:
an Agent without a native CLI probe, or one whose probe throws, cannot replace
completed siblings with failures. Failed observations remain unknown rather than
becoming negative installation facts, and do not acquire the successful snapshot
cache lifetime. Workflow admission consumes the same exact-Machine inventory.
For a custom Session Agent with no CLI declaration or runtime command, the
catalog's current, identity-matched native Session factory is the installation
proof instead. Session spawn and Machine inventory consume that same proof;
retirement withdraws it rather than retaining a CLI-cache success. A declaration
alone does not prove an executable factory, and configured ACP targets still
validate their selected command.

The optional inventory `signIn.required` fact can be false only after that
CLI-less factory is proved current and no native or connected authentication is
declared. Its status remains `unknown`, not fabricated `signedIn`.
`resolveMachineAgentExecutionStateV1` owns the shared native-login prerequisite:
when `required` is absent, `loginSupport: 'unsupported'` needs no native sign-in.
An installed Agent with supported platform/fit and installed dependencies can
therefore be ready while its native sign-in status remains unknown or signed out.
An explicit `required: true` keeps sign-in required. Omitting both requirement and
login-support facts also retains that requirement. UI and CLI readers delegate
this native decision to the same resolver.
Explicit connected credentials, selected Session presets and Provider purposes keep their
independent admission checks; an unread selection or refused Provider route stays
unknown. A `cant_run` fit stays unsupported regardless of authentication.
These are 0.3 development-source contracts, not loaded-runtime certification.

Its concrete availability refusals carry typed reasons through
`WorkflowActionFailureV1Schema`; the shared Workflow presenter reuses localized
Machine Agent status copy. Workspace preparation and Agent probe failures remain
distinct. Agent-start policy refusals retain their existing admission contract.

Inventory and daemon-scoped system-tool capability caches use the existing
machine contribution-registry currentness revision. Unrelated workspace-sync or
local-service publications do not move these readers to empty cache namespaces.
A failed projection read retains available descriptors and last-good facts for
display, but marks inventory error/stale. In 0.3 development, New Session uses
`resolveAgentSessionStartBlock` for its inventory eligibility decision: missing,
checking, unknown and stale observations leave Start enabled. Only positively
known Agent unavailability blocks it. The picker and compatible Session presets use the
same decision, with sign-in checked against the launch's selected credential.
An attempted launch still passes through daemon admission and reports its typed
failure; an unanswered inventory check neither certifies readiness nor refuses it.
Projection RPCs retain the shared connection/setup budget without imposing an
operation deadline on daemon projection work.

Machine and Agent rows describe the Account's default authentication for a new
Session. `machineAgentAuthentication#projectMachineAgentAuthentication` projects the
admitted purpose-default catalog through the same Protocol default-binding reader
as the composer and feeds those bindings into `machineAgentModel#projectMachineAgentForCredential`.
Mounted inventory hooks and finite `refreshMachineAgents` reads share that projection;
finite reads acquire missing defaults through the existing catalog loader with the
exact Machine's source admission. An empty admitted
catalog uses native authentication; an unread catalog remains unknown. A healthy
Connected Account satisfies sign-in only when that account, or a pool with that
active account, is selected by the default. Other healthy accounts remain available
for recovery without becoming the default. Detailed inventory and passive Home/Machine
summaries share this projection; default changes do not require another CLI probe.

In 0.3 development source, a bare terminal start reads the current purpose
selection while the Home answers. On connection loss it can use the running
daemon's last accepted selection for that Home, Account and sign-in. An accepted
empty selection uses native authentication, and a Home refusal is reported.
The selection carries no credential material. The launch still needs a native
sign-in or a credential its existing owner can open.
`useMachineAgents` evaluates Account health against the exact Machine's cached
Connected Account declarations through `readConnectedAccountDescriptorProjection`,
`mergeConnectedAccountDescriptorProjections` and `projectConnectedServiceRegistryEntries`.
Readiness consumes that registry projection's executable fact; it does not apply
a second candidate-count rule to the Home-wide settings union.
In development source, Account-scoped Connected accounts settings and registry
rows compare declaration facts without machine-local runtime `occurrenceId` stamps.
For an exact known first-party bundled Connected Account contribution, the generated
bundled declaration supplies Account declaration facts; Machine publications supply
availability and diagnostics. This exception requires `provenance: first_party`,
`sourceKind: bundled` and the exact known plugin/contribution key. It does not apply
to installed external plugins or unknown bundled keys. Other declarations must agree
on their content: equal declarations collapse across machines and restarts, while
genuinely divergent declarations remain non-executable conflicts. Raw machine
publications retain their occurrences for exact-runtime admission. For Account-scoped add and configuration
actions, one valid answering Machine can supply a service while the census is
incomplete. The registry marks that entry ready only when the answering Machines
agree on its exact identity under that declaration rule; token/OAuth execution also
requires its available descriptor. The Account snapshot remains loading or stale, with its existing
freshness and failure facts. Retained services without an answering supplier stay
visible but non-executable, and an answering identity divergence blocks only that
service. Partial reads refresh answered identities and their conflict facts while
retaining unanswered services for display. Strict Machine descriptor validation
is unchanged; an unsupported or malformed Machine cannot admit its own entries.
In 0.3 development, AppShell publishes ready retained-offline descriptors from
its projection targets as display-only supplies. Sleeping Machines therefore
keep service names, usage capability and Plans rows without authorizing
execution or turning sleep alone into a registry failure. A current Machine's
explicit removal and Account retirement still withdraw the declaration; a cold
unknown service retains the ordinary fallback name. Plans reads this registry
directly rather than retaining its own history of names.
Machine-scoped readiness uses only the selected
Machine's published descriptors, deduplicated by the same projection owner. An
unanswered or internally conflicted Machine remains unknown; it cannot borrow
another Machine's authentication modes.
The New Session launcher projects the credential in its emitted binding
through `machineAgentModel#projectMachineAgentForCredential`, using the same
inventory sign-in and readiness owners. Native selection uses the retained native
probe; a selected personal account uses that exact account's health, and an account
group uses its active account. A selected Provider route consumes the same admitted
source and Agent-adapter Connected Account suppression as route disclosure. Only an
authorized, selectable exact model whose adapter replaces all of the Agent's accepted
authentication services removes the native sign-in requirement; native probe facts
remain unchanged. Missing or refused Provider routes cannot authorize launch, and
the same rule applies to a worker-confirmed Team model while its exact entitled
resource/model/revision remains current. Team readiness uses the Agent's admitted
Provider authentication-isolation declaration; it does not convert a native probe
into a Session-authorized Team operation. Explicit Native still requires its own
credential. The inline signed-out state keeps Sign in and offers
a healthy connected account through the existing launch-binding writer. This changes
only the draft selection, never the Agent's stored default. An empty admitted
purpose-default catalog remains Native; availability alone does not select a default.
A Session whose start was refused for the Agent's own sign-in offers the composer's
**Runs through** list first when the Agent declares connected accounts. That choice goes
through the ordinary account switch, which needs no continuity proof while no native
conversation is recorded for the Session.

### Agent CLI install and update jobs (0.3 development)

Capability detection for managed dependencies uses one daemon runtime lease per
admitted detection group. A capability description resolves optional passive
realtime setup methods from their Agent adapters. Direct invocation resolves
support for the selected Agent, and unrelated detects leave those adapters cold.

Current development Machine metadata publishes `agentInventory`: the installed
Agent IDs and the observation time of the published install facts. Equal probes
do not republish metadata; the Machine publisher still retains their newer
observation time locally so an older contradictory probe cannot replace them.
Failed metadata writes do not acknowledge unpublished install facts, and a later
probe can retry their publication. The daemon's reconnect metadata refresh and
demanded capability reads reuse `detectCliSnapshotOnDaemonPath`; no homepage probe
or second detector is involved. The shared strict Machine publication schema
excludes executable paths, dependencies and authentication facts from this
projection. A failed individual probe retains that Agent's last-known positive
install fact. An unavailable daemon-applied runtime is an unknown observation,
not a negative native-Agent install fact; successful physical CLI probes remain
independent of that runtime read. A failed full census also retains omitted
last-known members instead of treating its partial catalog as exhaustive.
Successful negative observations and complete-catalog removals remain visible. These are install
observations, not launch readiness or skill support. Passive reach readers use
the published facts on a fresh device and offline. Older retained metadata without the optional projection
can still use its device cache; malformed optional stored facts read as absent.

The same daemon metadata owner publishes native `platform` and `arch` at startup
and reconnect. Architecture changes invalidate the Machine display projection.
ACP Registry targets and these observations share the mapping in
`acpPlatformTargetsV1.ts`; a retained Machine without architecture remains unknown
for platform fit until its daemon publishes it. The existing device display cache
retains both observations for offline rows and warm starts.

Agent software acquisition has one owner:
`packages/cli-common/src/agents/install.ts#installAgentCliForRuntime`. The daemon's
`apps/cli/src/capabilities/installJobs/agentInstallJobOwner.ts` adds a job lifecycle around
that installer and the existing update owner, rather than implementing another installer.
It resolves the Agent's `runtimeSpec` from the contribution registry, so declared install
paths apply to installed plugin Agents as well as bundled Agents.

In current 0.3 development, Agent install/update/cancel admission accepts Machine
Use. The job owner consumes the signed requester Account and role and follows
the Machine Agent placement policy. On Linux Machines with separate users,
admission prepares the requester's native member runtime, including for the
custodian. The installer uses the same native-user launcher as Sessions.
Custodian jobs retain the daemon environment when Agent placement is not a member.
Agent inventory follows that same placement rather than administrator file-browsing
placement, so the install offer describes the runtime that requester can launch.
Member jobs use that member's home and explicit install environment, without
daemon credentials or private configuration. Job identity, reads, lists and
cancellation are scoped to the requester, including built-in Agents. Missing
member isolation and unsupported platforms return `member_install_unavailable`.
An open job presenter follows the daemon's event cursor over the existing
Machine RPC continuation. Opening a presenter or recovering its connection
reads the cursor once, then the daemon sends each changed step, progress
sample or log line. Closing the last presenter releases that observation while
the daemon continues the install. The finite status Action still reads the
same journal. Jobs expose explicit progress and safe failure details, not the raw
output and diagnostics written to the installer's private Machine log.
Member executable discovery runs as the same native user with the canonical
`sourcePolicy: 'member'`, retaining explicitly shared managed tools as a read-only
fallback. Its own vendor or managed installation takes priority. Retained launch
grants consume that selection without rechecking private member files as the daemon.
Inventory and admitted jobs carry their install execution scope so UI surfaces
consume the owner's eligibility. Agent uninstall, Machine capabilities,
Computer use provider installation, Docker removal and setup remain Manage-only.

Built-in Agent plugins declare their vendor package or GitHub release source.
The managed installer resolves npm `latest` or the stable GitHub asset for the
target platform at install and update. Update inventory uses the same channel.
An installed third-party Agent plugin with an explicit `releaseTag` continues to
use that tag and its SHA-256 metadata through the shared release reader. Native
and package-manager installs retain their own update source. Bundled and installed
Agent plugins share the same acquisition owner.

REST responses reporting an exhausted GitHub rate limit retain a typed
`rate_limited` install-job failure and the reported reset time in its diagnostic
message. Agent update inventory reuses its existing cache until that reset time;
refreshing the inventory cannot bypass the exhausted budget. This source change
requires a daemon reload; it does not introduce a GitHub token requirement.

A job installs the Agent CLI, its declared executable managed dependencies, and then checks
that the CLI runs and reports a version. Progress includes step transitions and transferred
bytes where the source supplies them; an unknown total stays `null`. Vendor-recipe execution requires explicit
consent, enforced by the canonical install/update path.

Ordinary Session creation checks the chosen Agent after Machine wake and setup,
before Session birth and Agent prerequisite hooks. Managed create-and-start reaches
that same owner through its independently admitted guest Session continuation.
Daemon prerequisite hooks resolve an Agent's declared CLI system-tool id through
the same catalog runtime and managed executable selection as final launch. A
tool id such as `ohmypi-cli` therefore uses the installed `ohMyPi` runtime even
when `omp` is absent from PATH; local and plugin-qualified tool ids share this
lookup. The daemon must reload to consume this development source correction.
A runnable installed CLI launches with Use access on its installed version.
Its readiness inventory uses the ordinary launch resolver and executable
prerequisites without running optional version, login-status or latest-release
probes. Normal inventory still supplies that metadata; required install
verification still executes the installed CLI. Matching development CLI/daemon
readiness senders and signed receivers must reload together for this request.
An inventory read failure retains its typed Action cause, such as target
currentness or unavailable inventory; it does not establish that the CLI needs
setup. Reviewed Session children decode the public Session input through the
ordinary Action admission projection before binding their exact operands.
A missing CLI invokes the ordinary `machines.agents.install` Action, retaining
its Manage admission and review, then observes the existing job's terminal
result. An optional update is skipped during launch: readiness invokes neither
its acquisition nor its status Action before starting the installed version.
When no runnable installed version
exists, a requester without Manage receives typed Machine setup recovery;
creation never borrows the controller's authority. A deferred, busy or failed
optional update preserves launch and carries a typed pending/failed notice through
Session success and the managed operation's existing domain reference. The app
shows a passive notice with its Action Request ID (a skipped update is pending)
and retains existing job progress/failure presentation without
treating optional update status as execution readiness. The Create screen collects
vendor-recipe consent before dispatch when installation is required; a skipped
optional update requires no consent prompt. Required acquisition failure keeps the
selected Agent and actual guest identity in the existing setup recovery.

The update notice is an unreleased 0.3 success-result field. Its optional Request
ID is presentation metadata; it supplies no authority. Matching development
Protocol, CLI/daemon, SDK and UI strict readers must reload together. The inspected
0.2 frontier has no affected Session creation notice contract.

V2 managed dependencies can declare a `githubReleaseBinary` source through that
same projection. Release asset targets and archive layout are data consumed by
the existing installables owner; Codex ACP also declares its explicit launch
policy, including environment override and configuration arguments. The portable
`@happier-dev/plugin-sdk/managed-services` entry point remains declarative. Native
command and release-selection helpers are confined to the daemon-realm
`@happier-dev/plugin-sdk/managed-services/native` entry point, shared by the plugin
and host instead of imported from a bundled plugin package.

In 0.3 development source, Codex's configured native-home facts live with its
Agent plugin in `packages/plugins/codex/src/agent/nativeHome.ts`. Its state-sharing
declaration supplies the existing data-only Protocol projection at
`packages/protocol/src/agents/codex/nativeHomePolicy.ts`; standalone pet discovery
and retained SDK imports consume that projection. The SDK's
`fs/nativeHome.ts` owns shared configured-path resolution and physical custody
for connected-service profile/group enumeration. Custody stops at the home:
intentional shared-state symlinks inside it remain supported. This does not add a
second native-home catalog or require a daemon merely to discover local pets.

In 0.3 development, the daemon invokes the Codex Agent's
`sanitizeRetainedMaterializedHome` callback for stopped per-Session native homes
it retains. The callback removes the curated marketplace checkout at
`.tmp/plugins` and preserves native Session data and installed plugins. Codex
can restore the curated catalog on the next online launch. Marketplace entries
can be absent on Resume while the marketplace is unreachable.

Pet package discovery in 0.3 development returns the Protocol-owned redacted
discovery DTO: presentation metadata, package manifest, source kind and opaque
`sourceKey`/preview handle. Absolute Codex-home, package and spritesheet paths stay
with the daemon's discovery/cache and managed-import owners. The UI stores the
redacted metadata with its existing server/Machine target, and uses `sourceKey`
for import and preview requests. Local imports return the same redacted source
identity; they do not publish the managed destination path. The manifest's
package-relative spritesheet name remains part of the package format.

External Sessions Browse in 0.3 development source pages each Agent source in
newest-activity-first order from a cheap per-row fact: one stat pass over the
native store (rollout or transcript mtime) or the provider's own recency column.
The source reads titles, working directories and thread classification only for
the rows a page shows, through the shared plugin SDK helper
`pageExternalSessionCandidatesByActivity`, and continues with an opaque
activity-position cursor that resumes strictly after the last row shown. A row
whose activity moves above that position appears on the next first page. There
is no whole-corpus candidate index, crawl or preparation phase. The daemon keeps
only each shown or searched row's opaque `candidateIndexState` checkpoint
(`row-state.json` per Agent/source under the active server directory), so
reopening Browse re-reads no unchanged head; the Agent validates every
checkpoint against its own source facts. A cursor minted by the retired index
answers with the existing typed `cursorReset`.

Codex Browse then refreshes the selected page's native names through the optional
selected-page hydration operation. One managed native proxy process carries a WebSocket connection
to the already-running server's control socket and reads lean `thread/read` metadata
for that page. The host protocol client owns binary framing before public output
redaction. It does not start a server, list the whole native corpus or retain a
second title cache. Native name
precedence is shared with app-server discovery. Renames are read on the next page
request even when rollout files and the index are unchanged. Missing native names
preserve the current rollout presentation. Failed reads also preserve it and emit
a content-free diagnostic; caller cancellation and deadlines still stop the operation. Preparation
pages retain their supplied rollout titles and receive the same selected-page overlay.

Shared Codex server endpoints retain their `unixWebSocket` descriptor and exact
socket identity. The native client uses `exec.clients.connectJsonRpc` and the same
host WebSocket JSON-RPC engine as daemon-proxy reads, without a parallel parser or
another child process. Real connection error codes and syscalls remain available
to the shared server's existing readiness retry owner. That server still owns
startup, realtime facts and shutdown; closing a client closes only its connection.
Shared-server platform admission remains unchanged.

Claude External Sessions in 0.3 development source resolve the admitted config
home's `projects` entry to its physical storage root, including connected-account
shared-state links. Candidate discovery, exact identity, transcript paging and
observation use that same root. Project-directory escapes and transcript-file
symlinks remain refused; a completed turn cannot settle Activity when ordered
source admission fails.

Claude's metadata reader keeps title and native working-directory interpretation
in the plugin and resumes from the host's persisted per-row checkpoints.
The same scan publishes candidate `cwd` for browse linking and supplies the
project-qualified source privately for the batched linked/imported lookup. The
host validates that the source refines the admitted source and omits the private
field from Browse responses. Unchanged checkpoints need no additional transcript
read. Older title-only checkpoints are re-derived
once to establish working-directory knowledge. Concurrent reads share
only in-flight JSONL pages for the same path, file identity and byte offset;
each invocation applies its own prompt interpretation and title precedence.
Page entries disappear when the read settles, including failures. Root listing,
exact-id lookup and metadata search use this reader. Caller cancellation,
deadlines and reply budgets remain owned by their existing invocation paths;
content search retains its separate query-driven transcript scan. Handoff's
existing create-if-absent publication rejects differing target transcripts.
These are 0.3 development-source behaviors.

In development source, the daemon's default Claude history root comes from
`HAPPIER_CLAUDE_CONFIG_DIR`, then `CLAUDE_CONFIG_DIR`, then `.claude` under the
configured OS home. Browse, Link and later transcript reads use the admitted
source. `agent/environment.ts` owns config selection. Native launches still use
`CLAUDE_CONFIG_DIR` first so a connected Account can name its materialized root.
A Session that Happier starts receives that launch folder in both variables when
`HAPPIER_CLAUDE_CONFIG_DIR` is set, so it looks up its own history where its Claude
runs. `agent/lifecycle/spawnHooks.ts` owns that hand-over.

Takeover keeps `CLAUDE_CONFIG_DIR` unset when the admitted transcript root matches
the implicit native default. Otherwise it pins the admitted root in the launch
environment. Transcript-location metadata stays resolved, and older links still
carry only their stored transcript location.

For isolated-member handoff, bundle import receives the destination Session's
declared native home from the CLI host. The Agent uses that same home at
launch. See [Provider resume admission](providers.md) for how the Session home
is selected.

Existing linked Sessions with an empty path can recover their agent and machine
roots from a valid `sessionWorkspaceLocationV1` mapping for the same Machine.
The shared Protocol resolver owns this recovery; machine targeting preserves
owner-metadata and Home scope, and the CLI workspace owner supplies the machine
root to fork. Nonempty unrelated roots and invalid or foreign mappings retain
their existing behavior. This development-source correction leaves native fork
availability under the Agent's existing capability contract.

The process singleton admits one active built-in job per Agent target; configured
jobs additionally distinguish the admitted Account and pinned version. Another
start for the same target/version returns its job id. Configured definitions resolve
through `resolveAcpLaunch`, install through its managed archive/npm owners, and
succeed only after that same resolver reports a ready launch. Archive success
also carries the checksum fact.
Machine RPCs use `daemon.agents.install.start/read/cancel/list`:

In 0.3 development, install admission accepts a catalog routing id or a qualified
`pluginId/localId` identity. The registry resolves both to the same Agent before
job creation, so both spellings share one active job and managed installation.

- `start({agentId, definitionId?, expectedDefinitionVersion?, intent: 'install' | 'update' | 'uninstall', consent: {vendorRecipe: boolean}, force?})`
  returns `{ok: true, jobId}`. `force` requests reinstall rather than skip-if-installed.
- `read({jobId, cursor, waitForTerminal?})` returns `{ok: true, steps, progress, events, nextCursor, done, outcome}`. Events are
  `step`, `progress`, or `log`; the cursor advances through that job's event stream.
  The step/progress snapshots also serve Action status callers without replaying events.
  `waitForTerminal: true` waits on that job's completion promise, without polling or
  a separate phase deadline; omission retains immediate snapshot reads.
- `cancel({jobId})` requests cancellation and waits for the running operation to settle.
- `list({})` returns active jobs and the latest completed attempt for each target.

The private `expectedDefinitionVersion` precondition binds a reviewed registry
install to its typed launch version. The daemon compares its own captured Account
definition before joining or creating a job and returns `definition_version_changed`
if the pin changed. Callers provide no executable declaration. Omitting the
precondition retains ordinary install-current behavior; it is invalid for a
target without a definition or for uninstall. It is not a public
`machines.agents.install` Action input.

Uninstall removes only Happier-managed software in the selected Account namespace.
Definition uninstall, repair and forced reinstall refuse with `in_use` while a
tracked Session uses that definition. A pin change installs side by side, including
when an older Session runs. The hydration sweep compares versions only in the
custodian's namespace, removes unreferenced versions and retains the live-use guard.
Unknown relevant Session identity also refuses removal. The daemon binds the
job owner to its actual tracked runner set, including adopted Sessions.
`agent/acp/catalog/registry/managedAgentInstalls.ts` supplies the shared definition
removal used by explicit jobs, hydration cleanup and Storage. Managed archive
metadata stays in the existing version file, and npm identity stays in the
Happier-authored workspace manifest; uv identity lives in its managed version's
`uv.json`. Vendor package manifests are untouched. uv removal runs managed
`uv tool uninstall` with that version's tool directories before the same remover
deletes its managed root. Ordinary failed acquisitions clear incomplete bytes
so first-use can retry; a failed process containment retains them and the job's
existing exclusion.

Configured definition jobs require current Account admission at the machine RPC.
Foreign requests read the caller's ACP catalog through the existing admitted
requester Account context and install into that Account's namespace. Job reads,
lists and cancellation expose only that Account's definition jobs. Built-in jobs
keep their existing machine access behavior. The canonical cli-common identity
helper encodes the Account namespace and definition/version tuple as filesystem-safe
hashes inside the existing archive and npm trees; it adds no catalog or registry.
This describes development source, not release certification.

The authenticated local daemon control transport exposes the same operations at
`/agents/install/{start,read,cancel,list}`. Actions `machines.agents.install`,
`machines.agents.uninstall`, `machines.agents.install.status`, and
`machines.agents.install.cancel` consume this same owner. Terminal outcomes are
`succeeded {version, checksum?}` or `failed {code, stepId, message,
guideUrl?}`; unavailable automatic installs can carry the Agent's installation guide.

The development CLI's install, update, setup, remove, status and cancel commands
dispatch compiled Action leaves. An explicit `--machine` selects the target;
otherwise machine mutations use the captured Account's local Machine identity.
Read-only local `--dry-run` planning remains separate from starting a job.
The install Action normalizes vendor-recipe consent before building approval:
approving installation also approves running the vendor installer when required.
UI buttons and agent Actions consume that same operand. CLI `--yes` and
`--allow-vendor-recipe` remain explicit pre-consent; CLI requests still follow
the configured Action approval policy. Direct low-level installer calls retain
their explicit consent requirement. Terminal observation uses the same status
and cancellation Actions rather than a second local install-job client.

In development source, Machine Setup presets declare catalog Agents with
`{ kind: 'agent', agentId }`. The target Plan lowers each distinct Agent to a
`machines.agents.install` child in the existing combined Run, using the same
catalog and vendor-recipe approval operand as a direct install. These finite
children set `waitForTerminal: true`: the admitted START call waits on its local
job owner and returns a typed catalog failure or cancellation when the job
settles. The containing Run therefore observes installation failure rather than
success at job creation. Cancellation signals the existing job owner; this adds
no separate installer, job store, or recovery service.

Jobs and their recent history live in daemon memory. Closing an app surface or disconnecting
its caller does not own the running operation. The module-scope app store in
`apps/ui/sources/agents/machineAgents/installJobs/` keeps subscriptions, admission and cursor
reads per Agent/definition target, using the inventory's canonical tuple key. Start requests
retain the exact `definitionId`; list hydration and cancellation keep separate definitions'
jobs isolated. Each definition-qualified start reaches daemon admission, which owns joining
under the captured Account/definition/version; a newly changed pin cannot join an older
pending start in the client. A refused or unsupported status read retains the actual job
outcome and exposes an observation failure through the existing Retry control; completion
waiters receive that typed read failure. Transport loss retains progress and resumes cursor
reads. Explicit Retry or discovery can resume a refused read after repair.
While a surface or completion waiter observes an active job, each tick uses the job's
small Account-scoped RPC read without re-executing a status Action. Hidden or unmounted
surfaces release their subscription; periodic reads stop after settlement or the last observer closes.
The store discovers jobs with `list` when reconnecting or reloading. A daemon restart loses
job state; re-detect installed software to recover rather than treating the missing job as
proof of success or failure. Cancellation stops the active operation and cleans its partial
staging; software installed by a completed step and vendor-script side effects may remain.
If process cleanup cannot be verified, cancellation reports failure and the daemon refuses
another install for that Agent. Stop the installer process manually before restarting the daemon.
Completion invalidates CLI detection snapshots. Successful install, update and uninstall
jobs also advance the owning Machine's existing daemon projection revision. Mounted
inventory readers consume that push and re-detect current software; unrelated Machines
retain their rows and do not re-probe. The job store does not start a separate client
inventory readback. A restarted daemon's identity already renews the same inventory
demand, independently of its lost in-memory job history.

#### Update source and verification

Update facts are manifest facts. An Agent plugin declares them in `cli.install`:
- `npmPackageName`: the vendor's npm package, when it is not already the managed package. It
  attributes npm/pnpm/bun installs and names the latest-version source.
- `nativeUpdate: { args, installPaths }`: the vendor's own updater, verified from vendor sources
  (Claude `update`, Codex `update`, OpenCode `upgrade`, Cursor `update`). The host runs it against
  the executable it resolved, and only when that executable or its real path sits under one of the
  home-relative `installPaths`.

`packages/cli-common/src/agents/update.ts#classifyAgentCliInstall` is the one classifier. The
detect of every `cli.<agentId>` capability (wrapped by
`apps/cli/src/capabilities/cliUpdate/agentCliUpdates.ts`) adds `installSource`
(`managed|native|npm|pnpm|bun|brew|other`), `updateSupported` (true only for managed and for a
native install with a declared updater) and `updateCommand` (the copyable command, or null).
With `includeLatestVersion: true` it also adds `latestVersion` (null = unknown), read from the
managed GitHub release or npm `latest` over HTTP and cached for the installables update-check
interval. In current 0.3 development source, GitHub release reads share the daemon's
`apps/cli/src/capabilities/cliUpdate/githubReleaseLookup.ts` owner across Agent facts,
installable dependency probes, installers and relay checks. Reopening or refreshing
Machine agents reuses release facts within that interval; it does not spend another
GitHub request. An exhausted REST budget blocks further release requests across
repositories until GitHub's reset header permits them. Other failures are not cached.
For npm facts, `bypassCache: true` still refetches. Relay doctor repair retains its
explicit fresh-check behavior, subject to the same GitHub reset. Reads start only on
demand, without a new timer; managed-runtime launch checks keep their existing policy
and persisted cooldown.

The job's `intent: 'update'` targets the executable detect reported:
managed → managed reinstall; native → the vendor updater, which needs
`allowVendorRecipeExecution: true` after the app's confirmation (else
`install-confirmation-required`); any other owner → `update-not-available` whose message carries
the command. Verification uses a fresh detect: a changed reported version succeeds, and an
unchanged version also succeeds when it is at least the freshly observed latest version
(`alreadyCurrent: true`). Otherwise the updater returns `update-not-verified`; the job retains
the updater's explanation when the managed package's release-age policy holds an update.
Vendor commands run asynchronously through `execFileWithDeadline`, so the daemon keeps serving
while an updater downloads. Update availability and latest-version knowledge are separate:
an Agent without an npm or managed GitHub release source has an unknown latest version, even
when its vendor updater can run. A vendor recipe alone does not establish a latest-version source.

### Agent native sign-in (0.3 development)

Native status checks acquire the current Agent catalog entry before invoking its
CLI auth contribution. Spawn preflight supplies the fully materialized child
environment; on-demand sign-in status and machine inventory use the same native
probe owner. A startup manifest-only entry is not executable auth authority,
and inventory does not retain an auth hook across runtime generations.

Shared-Machine sign-in status uses the existing Machine RPC admission policy:
Use may read `daemon.agents.signIn.status` and prepare a native login. The
signed Actions to start, restart, or cancel sign-in require Manage. Connected
Account authentication requires the Machine custodian. A native login can
reference a Connected Account authentication mode. Terminal placement applies
that mode's own-Machine requirement before either starting or reusing the PTY.
Claude's native subscription login uses its personal subscription mode. The
public `machines.agents.signIn.status` and
`machines.agents.list` Actions bind to that status RPC and capability detection,
respectively, so Action target admission consumes the same Machine policy.
Status and inventory read phases spend that admitted Action's signed root.
Machine-targeted `review.engines.list` uses the same roster and capability-detection
read phases under its own exact Machine and installation admission, so Review
inventory retains the Machine's executable prerequisites.
The daemon projects the response before transport
encryption. Use receives `signedIn`, `signedOut` (needs sign-in), or `unknown`,
plus `signInScope` identifying `machineOwner`, `member`, or `sharedAgent` execution;
it receives no `accountLabel` or other Account identity. Owner and Manage retain
the full existing response. Native member/shared-user probes use the existing
requester native-operation launcher with empty selected material and no borrowed
owner environment. A missing member binding or unavailable native probe reports
unknown without falling back to the owner or provisioning from a status read.
The native `daemon.agents.signIn.prepare` reply carries the same optional
`signInScope`, from the same daemon producer as status. For the Machine owner,
Prepare reads the Home access audience once and reports a personal scope when
the owner is alone or isolation keeps all other work in separate OS users.
An unavailable or inconclusive audience keeps the shared scope. Status continues
to report placement without an audience read, so its row can still show a shared
label when Prepare starts without a confirmation. The one start sequence
(`startMachineAgentSignIn`) hands that prepared scope to the app's present person
before any terminal launches: a `machineOwner` or `sharedAgent` login is confirmed
first, and a decline stops with `approval_canceled`. On somebody else's Machine
the question names whose sign-in a `machineOwner` login replaces and says that the
person's own Sessions don't use it. Without Manage there, and without a `member`
user of their own, Agent Setup offers the person's accounts and no native sign-in.
A start refused for a missing credential opens that Agent on the Machine's Agents
page. Every other surface reaches
that sequence only through the Action's existing approval policy, which asks by
default for this `danger` Action unless the person waived it.
The same identity-free projection applies to `cli.*` capability detection
(including `machines.agents.list`), both its `signIn` and `authStatus` facts,
Azure CLI dependency detection, daemon-service task results, and the auth facts
in bug-report doctor snapshots. Azure dependency results retain install and login
state while omitting the native account name and tenant ID.
Use task completion data and diagnostics keep only fixed technical fields;
new fields do not become disclosures automatically. Use diagnostics omit the
doctor's current and known Account identities, other-server inventories,
free-form doctor sections, local paths, stack context and collected log artifacts.
Log sources are reported disabled for Use; direct bug-report and daemon log-tail
reads return a visible omission rather than log bytes. Credential redaction does
not remove ordinary Account labels, emails or IDs from arbitrary log text. These
projections consume the admitted role without another permission evaluation;
owner/Manage output and native execution placement stay unchanged.

Inventory passes its existing login-status probe budget to the native command
boundary. On-demand sign-in uses the same budget policy; an omitted command
timeout does not introduce a shorter cutoff. A valid Claude `loggedIn: false`
result with exit code 1 is signed out, while failed or malformed command evidence
remains unknown.

Native sign-in uses the existing daemon terminal owner through
`packages/protocol/src/daemon/startAgentSignIn.ts`. Its start result carries the
acquired `terminalId` alongside `terminalKey`. Cancel and Restart Actions require
that acquired ID and verify it against the sign-in terminal key before closing;
an old request cannot close a replacement process. Restart prepares and reviews
the new native launch while the original is still open. If the person declines
or preparation rejects the launch, the original stays available to continue
or cancel. Each sign-in key holds one live terminal, so a resolved replacement
takes over the key when the old terminal closes. Both Actions use the same authenticated
machine transport and Action admission as Start. In the app, Actions and presenters
share `agents/machineAgents/signIn/useAgentSignIn.ts`'s Account-scoped custody.
Closing a presenter does not transfer process ownership to its terminal renderer.
An app Start refusal before terminal acquisition settles as a failed sign-in with
its typed cause. Check again retries Start in that case; an acquired terminal
continues to use the existing status check and exact-terminal cancellation.
This is current development behavior, not a released availability claim.

### An Agent's own home on another person's Machine (0.3 development)

Without separate system users, a Session on another person's Machine runs as that
Machine's user. The Agent then needs a home of its own, so that it finds neither the
owner's sign-in nor leaves one there. An Agent declares it in its connected-account state
sharing (`nativeHome`). `providerSupportStatus: 'supported'` opens that home for the
owner's connected accounts too. `nativeHome.requesterEnvironment` with `'unsupported'`
opens it for another person's Session only, and the owner's launch stays as it is: Auggie,
CodeBuddy, Copilot, Cursor, Kilo, Kiro and Qwen Code. Name every variable the program follows to
its sign-in, `HOME` and `USERPROFILE` included where its own folder variables leave one
path open. Cursor also keeps the sign-in in memory (`AGENT_CLI_CREDENTIAL_STORE`), as it
does for a connected subscription.

Two Agents need more than a home. Copilot asks the GitHub CLI for a token when it has none
or GitHub refuses its own, and that CLI reads the computer's keyring from any home; a
guest's launch therefore sets `GH_TOKEN`, which the CLI answers with first. CodeBuddy takes
the settings of the owner's home folder, sign-in included, for the project's when it works
in that folder; a Session with its own home then starts with `--setting-sources user`.

OpenCode installs its plugin package beside its settings. `npmInstallFolder` names that
folder, and the launch points npm there at the computer's own download cache, so the package
isn't fetched and kept again for each Session. Packages the guest installs elsewhere, and
their npm sign-in, stay in the guest's home.

An Agent without either declaration is refused there, and the message says what else works. With separate system users every Agent has its own user
and the declaration isn't needed.

### Checklist id conventions

Checklist ids are treated as stable API between daemon and app:
- `new-session`
- `machine-details`
- `resume.<agentId>`

### Member-runnable Agent startup failures (0.3 development)

When the selected Agent cannot run as the separated member, startup refuses with
`agent_cli_not_runnable`. The Session issue and launch result name the selected
Agent from the installed catalog and tell the member to install its
Happier-managed runtime. This refusal is nonretryable; repeating the same creation
request observes its settled result without another launch or nonce poll.
Executable paths and native error text remain private.

### ACP startup failures (0.3 development)

The generic ACP owner passes the selected MCP servers directly to the Agent.
It does not probe them before starting. If a definite startup rejection names
exactly one passed MCP server that failed to start, it retries `session/new` or
`session/load` once without that server. Other servers remain selected. A
successful retry writes the existing capability notice to the Session transcript,
including the server name and sanitized reason. An unnamed rejection or failed
retry surfaces the provider's sanitized message. Ambiguous transport loss and
timeouts never cause an automatic repeat of session creation or loading.
Initialization and authentication also stop on JSON-RPC invalid-request,
missing-method and invalid-parameter rejections; genuinely transient failures
retain their existing retry policy.

Initial model selection uses the Agent's observed catalog after configuration
that scopes it has applied. A selection absent from an advertised catalog leaves
the Agent's default; an unavailable live selection is rejected before its model
setter is sent. Agent-native model ids remain opaque: for example, FX can itself
advertise models also offered by Codex. This is development-source behavior.

### ACP resume (no runtime probes)

Agent manifests declare skills through `capabilities.skills`; the current
mechanisms and support are described under [Session skills](#session-skills-03-development).
The catalog projects the declared delivery, native-disable, live-reload and usage
facts. Missing delivery remains unsupported, with the Action-backed index where
available. Codex daemon-proxy and ACP launches report `skillsDelivered: false`.

The bundled first-party `happier` skill contains a thin guide to the installed
CLI's help. Its deterministic Everywhere rule is initial content of the
`skill-rules` row, written only when that row is created. Turning it Off, removing
its places, or deleting the row never seeds it again. Existing library skills
without a rule stay Off. The runner materializes the stub from bundled content
through the same skill plan and immutable store; it does not create an Artifact.
Public Skills list/read and read-only detail support remain the separate
first-party Skills surface integration, including reads by index Agents.

Declarative ACP Session directory delivery requires both `delivery: 'session_dir'`
and `definition.skills.sessionDelivery`. The closed declaration supports
`env_path_list`, `defaults_file_env`, or `native_config_skills_dir`; the last
requires `mcp.nativeSessionConfig`. The composer applies the declared knob and
owns its private launch files; a refused optional delivery remains visible.
Resolved MCP servers and skills have one carrier into Agents: the Session or Run
open request. ACP reads MCP from that request for both `session/new` and native
config preparation; its composer dependencies carry no second MCP binding.

In 0.3 development, an ACP Agent that works on the computer's own files reads
and writes them itself, under its own permission rules. Happier offers the ACP
file methods only when the workspace is a separate target.

We do **not** runtime-probe ACP `loadSession` support in normal UI/CLI flows.

Instead:
- resumability is driven by the static agents catalog + the selected backend (e.g. `codexBackendMode`)
- explicit “resume inactive session” is **fail-closed**: if `loadSession` fails, we surface the error instead of silently starting a fresh vendor session
- ACP capability probing is reserved for opt-in diagnostics, not day-to-day UX
- the development provider harness `acp_probe_capabilities` scenario validates the negotiated runtime capabilities published by the active session

In 0.3 development source, the custom ACP agent editor exposes **Supports session resume** and writes the existing boolean `capabilities.supportsLoadSession` through the catalog action. It defaults to disabled. Enable it before starting a session with an agent that supports `session/load`. Changing the declaration does not reconstruct a missing native resume identity for an older session and does not bypass exact-agent resume eligibility or runtime negotiation.

In 0.3 development source, the host advertises ACP form elicitation only when its
permission handler implements it. The ACP SDK 1.2.1 `elicitation/create` contract
is experimental. Native requests retain their active-turn custody and flow
through the existing Session interaction owner; cancelling a single request
withdraws its prompt without cancelling the turn. URL elicitation remains
unsupported.

ACP forms, declared MCP servers, and Session-scoped MCP forms share
`mcpElicitationForm.ts` for question, confirmation, and answer conversion. The ACP
boundary translates nullable optional schema fields before strict MCP parsing.
Optional `__other` companion fields can supply custom answers; required companion
fields remain independently answerable, and a custom answer retains an existing
choice ID only when its label or ID unambiguously matches the companion title. Message presentation uses the
existing interaction limits and marks truncation while retaining the actual
question. Empty forms request a confirmation through the existing Session
interaction owner. Native confirmations use the existing single-choice question
presentation and require an explicit confirm or cancel answer, including in
full-access permission modes.

After an ACP connection initializes, runtime-only list, fork, close, and delete operations fail closed
against the capabilities negotiated on that exact connection. Two of them have product consumers.
Disposing a Session's ACP runtime cancels the active turn and then, when that handshake negotiated
`session/close`, releases the Agent-owned session before the transport goes away; an Agent that did
not negotiate it is never asked, and a refused or silent close never blocks transport teardown
(`apps/cli/src/agent/acp/AcpBackend.ts`). `session/delete` is reachable only through the
host-synthesized resume-only External Sessions source described below. Provider model projection preserves declared
context-window limits, and ACP reasoning and token-count notifications project through the canonical
reasoning-delta and usage-observation events. Standard ACP steer preserves the admitted structured
content blocks; it does not by itself prove that an Agent accepts concurrent steer. A manifest may
advertise steer only when that Agent has a real capability contract rather than merely because the
shared composer can encode a prompt. GitHub Copilot's leaf declares steer for the
existing ACP runtime. A running Session offers it when the Copilot CLI advertises
steering at initialize. See the managed ACP steering contract in [Runtime core](runtime-core.md).

In 0.3 development, standard `session_info_update` titles seed the existing
`display.title` summary owner only when no title is present. The host skips
echoed Happier title instructions. A user rename always keeps precedence,
including when later native timestamps are newer. Session info
is observed outside active prompts too; `updatedAt` does not become host liveness.

The single ACP tool accumulator retains the optional standard `name` across
partial updates and uses it before legacy kind/title/id inference. The connection
registration preserves raw updates after SDK 1.2.1's always-on notification
validation: its default second parse otherwise drops initial `tool_call.name`.
The real connection regression also pins malformed-frame rejection. Remove that
boundary adapter when the SDK decoder retains the standard field; it is not an
Agent-specific transport or a second accumulator. A custom
Agent's `AgentAcpRuntimeDefinition.sessionUpdates.project` is a thin native
metadata codec: explicit MCP server/tool identity and internal provenance enter
that same accumulator; diagnostics use the host's existing informational Session
event publisher. The codec does not settle turns or own retries. fx recovery
active/paused/recovered/failed/cleared observations retain attempt, delay and
required-action detail through that diagnostic path. Operational assistant text
is not filtered. The client currently does not advertise `session.notices`.

Prompt-result usage aliases are normalized only by
`apps/cli/src/usage/usageObservation.ts`. fx's prompt-usage projection supplies
`totalTokens = inputTokens + outputTokens` when both operands were measured and
no explicit total was supplied, since cache write/read and reasoning are details
of those totals. Missing measurements remain unknown. The generic host recognizes only ACP v1 stop
reasons. A plugin may translate an equivalent native value through
`sessionUpdates.projectStopReason`; fx owns its temporary upstream aliases.
Any remaining unknown value ends through the existing unknown-cause terminal
carrier with its raw value retained in diagnostics, without classifying the
outcome as success or failure or waiting for an idle timeout.
Capability diagnostic snapshots retain `mcpCapabilities.acp`; this does not by
itself establish an MCP-over-ACP execution transport.

A declarative ACP definition may also name a model config option, map Happier permission intents to
provider modes, and pass or drop Happier MCP descriptors. The host applies that data through the same
session composer used by normal Sessions and Session-adapted execution runs. A `null` permission
mapping deliberately performs no mode request, preserving the Agent's own configured default; this
policy remains plugin-owned data rather than an Agent-id branch in the host.

In development source, the public ACP runtime publishes the complete catalog through the strict
observational `config-options` runtime event, and the host projects it into the existing
`sessionConfigOptionsV1` Session metadata. This event has no turn identity and grants no mutation
authority. Initial new/load snapshots, successful setter response snapshots and config notifications
all use the same config owner. A returned full snapshot replaces the previous catalog, including
dependent model choices and controls; clients do not wait for a notification an Agent may never
send. A failed setter preserves the last observed catalog. Select values such as native `"true"`
and `"false"` remain strings, and unknown option ids and presentation text retain their exact bytes.
This describes unreleased 0.3 source, not a promise that an older SDK binary accepts the new event.
Failed or unsupported config intents settle once: the intent owner clears only the matching
candidate across the current and retained aliases, preserves newer edits and the accepted catalog,
and commits the native failure reason through the existing visible transcript. Deferred outcomes
and `requires_interactive_control` remain pending for their existing continuation path.

In current development, an Agent projects provider failures into the typed usage-limit
diagnostic. Sessions report it after failed-turn persistence and Runs report it after turn
settlement. The host uses the launch selection to identify the account. A diagnostic must
name the service when there is more than one selected account service. The daemon owns the
recovery policy and confirms usage evidence known only from text with a fresh quota reading.
Plain rate limits do not trigger account rotation.

An optional `auth.setupFailure` declaration matches the provider's
numeric request code and exact error-data reason before the ACP peer strips arbitrary provider data.
The canonical request failure log retains only the numeric code and `authenticationSetupFailure: true`
for that match; generic missing authentication remains distinct.

Antigravity runs one runtime in 0.3 development: Google's `agy acp`. The plugin's
`resolveAntigravityLaunch` (`packages/plugins/antigravity/src/agent/runtime/factory.ts`) is the
single launch decision for create, resume and Runs, and for the sessionless ACP preflight
(`ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS`), whose `prepareLaunchEnvironment` appends the same
profile flags for a selected Connected Account and whose authentication reuses
`selectAntigravityAuthentication`. Only a sign-in whose variables the host lists in
`HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON` counts as prepared; a `GEMINI_API_KEY` or Vertex
setting a person exported stays agy's own choice. Machine sign-in strips
`AGY_CLI_FORCE_FILE_TOKEN_STORAGE` through the launch environment's unset list and passes a
user-set `GEMINI_HOME` as `--gemini-dir`, because agy ignores that variable. A selected Connected
Account (Google OAuth or a Gemini API key) runs `agy acp --gemini-dir <materialized home>
--app-data-dir antigravity-cli` with the variable set to `1`; the auth selector, which the host
calls after `initialize` and before any Session exists, refuses such a launch when the
negotiated `agentInfo.version` is older than 1.5.16 (the first release binary containing the
variable) or unknown; machine sign-in is refused below 1.5.1 (the 1.5.0 ACP server offers
non-Gemini models only to allowlisted editors; an unknown version is admitted). Every agy floor
(sessions 1.5.1, the 1.5.15 background-command change, connected accounts 1.5.16, `agy usage`
1.5.22, restricted Runs 1.5.30) lives in `packages/plugins/antigravity/src/agent/install/cliReleases.ts`. The refusal is the host-owned startup code `agent_cli_update_required`,
which the primary-session classifier reports as a `dependency_failure` issue whose preview is the
Agent's message (minimum version and `agy update`). Without the variable an empty
profile silently uses the machine keyring login, and a Windows refresh moves the profile token
into Credential Manager. API-key launches authenticate explicitly with `gemini-api-key` and
need a private home (`nativeHome.purposes`), because agy records the method in the profile and a
later OAuth launch of that profile then fails authentication. The materializer writes only the
native token file `antigravity-cli/antigravity-oauth-token` through the codec shared with
native-login import, keeping a newer native refresh of the same grant. Shared state links
`antigravity-cli/{conversations,brain,annotations}`; `antigravity-cli/settings.json` (trusted
workspaces) is copied. Read-only and no-tools Runs launch with per-Run native permission settings
inside the selected profile. The settings retain the profile's deny and ask rules, and the opener
removes the temporary settings when the Run closes or fails to open. Discarding an ephemeral
helper also removes its entries from the profile's conversation index.

agy reports a failed turn as a terminal `⚠ <error>` assistant chunk
followed by `end_turn`, except an exhausted quota, which ends with the ACP stop reason `refusal`.
The host gives `sessionUpdates.projectOutputDiagnostic` and `projectTerminalEvidence` the turn's
native session id (`turn.providerSessionId`), and calls `projectTerminalEvidence` for every completed
or refused prompt response, with `meta: null` when the response has no `_meta`.
`agent/runtime/nativeFailures.ts` recognizes the terminal chunk or a `refusal`. After assistant prose,
a terminal-looking line without a `refusal` is checked against the current turn's native error
record. If the store is readable and has no current error record, the turn completes normally without
an automatic continuation. If the store is unreadable, Happier surfaces a generic failure and skips
account recovery and automatic continuation on the warning alone. The CLI's plugin sign-in notice
is informational. The classifier reads the native error record
read-only from the conversation's native store (`agent/runtime/turnErrorRecord.ts`:
`<profile>/antigravity-cli/conversations/<id>.db`, the last error step, type 17, after the latest
user-input step, type 14, that no planner response, type 15, followed; other bookkeeping steps may
trail it; observed on 1.5.x). The captured invalid-API-key executor error fails the turn as
`authentication_required`; the CLI's quota messages, the ErrorInfo reason `QUOTA_EXHAUSTED` (Go-map
or recorded JSON body, observed), a `RESOURCE_EXHAUSTED` status and a `refusal` as `usage_limit`,
with the reset resolved by the SDK `parseProviderResetAt` (`quotaResetDelay`, `retryDelay`,
`quotaResetTimeStamp` or `Resets in`, Go duration syntax) and carried in the diagnostic; the
empty-prepaid-wallet message as `plan`. Verification (`VALIDATION_REQUIRED`, observed as the bare
`Verification required`) and the Terms of Service block fail the turn as `authentication_required`;
the connected-account classifier reports them as `validation` and `account_disabled`, and the
recorded ErrorInfo `validation_url` or a link agy prints becomes the issue's `open_url` action. Any
other recognized failure chunk fails the turn as `unclassified_provider_error`. An upstream 404 (`NOT_FOUND (code
404)`, one local sample) after the model had already written output in the turn (the SDK output
projector's `turnText`), typically right after a mid-turn steer, additionally carries
`details.turnFailureContinuation: true`: the host continues the turn once (see
`docs/runtime-core.md`); a 404 before any output (unknown or unentitled model) never does. The shared classification sanitizer
keeps an action link's query only on an HTTPS origin the failing service declares in
`actionUrlOrigins` on its connected-account descriptor (read from the current contribution
registry); Antigravity declares `https://accounts.google.com` and `https://support.google.com`. Any
other query-bearing link is dropped. When a connected Google account's verification has no link,
the Session factory posts where to verify instead. The plugin makes no Google account-service
request and declares no `cloudcode-pa.googleapis.com` network access.

Antigravity declares `sessionFork.conversation` (`packages/plugins/antigravity/src/agent/definition.ts`), so the capability projection adds the `fork` open route and a native fork opens the child Session through the shared ACP opener (`createPublicAcpSession` → `AcpBackend.forkSession`) inside the child's own launch, including a Connected Account's materialized profile. Each opened Session publishes the live handshake verdict in `agentRuntimeCapabilitiesV1`; agy 1.5.23 and newer advertise `sessionCapabilities.fork`, older releases publish unsupported and are refused before any `session/fork` request. Forking from a message stays Replay because agy has no exact-turn fork. ACP `session/list` is not declared: the provider-native `antigravityCliPrint` External Sessions source already enumerates and reads the CLI store, and a host-synthesized ACP listing would compete with it.

Read account usage (development): every connected-account service with the `usage` descriptor
capability, or an `accountStatusConsent` declaration, gets one "Read account usage" switch
(`packages/protocol/src/connect/connectedAccountUsageReads.ts` owns the value and the writer). The
value is account setting `connectedServicesAccountUsageReadsByServiceIdV1[qualifiedServiceKey]`
(a released 0.2 built-in service id key is read as the alias and dropped on the next write), else,
for a consent service, `connectedAccountStatusEnabledByTargetKey` of an Agent whose declaration uses
the service (read-only fallback), else the default: on, unless the descriptor declares
`accountStatusConsent` (a localized notice plus a credential-free HTTPS learn-more link; Antigravity
declares Google's FAQ, and GitHub declares it for Copilot usage). A consent service makes no
provider-account read (quota, verification lookup, quota-ranked selection) unless the switch is on
or the account is a member of one of the service's pools; for a default-on service off stops reads
for pool members too. Runtime-event quota intake is never gated. The UI writes the switch through
anchor `agents.accountStatus` (owner binding `connectedServiceUsageReadsStorage`, person-only), one
row per switch-bearing service the Agent's purposes draw on, with the consent dialog only for
consent services. `apps/cli/src/daemon/connectedServices/consent/connectedAccountStatusConsent.ts`
is the one host rule: the quota coordinator consults it before every qualified quota invocation
(pool membership is re-read on the discovery cadence, and only for a consent service the switch has
not already consented), settles a pre-switch group probe without a read when the switch is off, and
parks an idle failing gated account after one failed read until a refresh, reconnect, pool-Session
use or witnessed reset; spawn materialization stamps
`accountStatusConsented` on the plugin's `AgentSessionConnectedAccountSelection`. Antigravity quota
comes from the installed CLI: `agy usage --json` (agy 1.5.22+, no model turn) run through the
plugin's `antigravity-cli-process` host access with `HOME`/`USERPROFILE` set to a throwaway directory
holding only the account token at `.gemini/antigravity-cli/antigravity-oauth-token` and
`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`; top-level `agy` reads its profile only from the home directory
(it rejects `--gemini-dir` and ignored `GEMINI_HOME` and `ANTIGRAVITY_GEMINI_DIR` in a local 1.5.18
probe), and an older or unrecognized `--version` fails the read before any token is written with
`providerCode: 'agent_cli_update_required'` (`provider_backoff`); agy's `please sign in` refusal is
an `auth_failure`. Its processes carry `AGY_CLI_DISABLE_AUTO_UPDATE=true`
(`ANTIGRAVITY_BACKGROUND_PROBE_ENV`; agy ignores `1`) so a background read never starts agy's
self-updater; sessions keep the user's own update behavior. Happier no longer calls `onboardUser`; `agy` onboards a
never-used account itself. agy meters each model group apart (Gemini vs "Claude and GPT"): the service
declaration's `metadata.usageModelFamilies` (`connectedAccounts/usageModelFamilies.ts`: `gemini` ←
`gemini-*`, `3p` ← `claude-*`/`gpt-*`) names the families, the quota reader sets each limit's
`modelFamilies` from its bucket id prefix (`gemini-weekly`, `3p-5h`), protocol
`resolveConnectedAccountUsageModelFamily` maps a model id to its family, and
`isConnectedServiceQuotaMeterApplicableToModel` is the composer gauge's one meter-to-model
predicate (exact `modelId`, else declared family, every family while the model's family is
unknown). Pool candidate projection (`projectConnectedServiceAuthGroupQuotaSnapshot`) still
matches exact `modelId` only, so family windows count against every model there. CLIProxyAPI declares the
`antigravity-upstream` route by default and uses the account or pool selected for that purpose.

agy subagents outlive the turn that launched them. The per-Session
`createAntigravitySubagentWork` (`packages/plugins/antigravity/src/agent/runtime/subagents/`) keeps
a live work hand-off (`invoke_subagent`, `swarm add`, `send_message`, a worker-mentioning `post_message`) `in_progress` (agy completes it as soon as the subagent
exists), so the background continuation retains it past the foreground turn like a background
command. While a live launch is held, the continuation reads agy's records on calls, usage
reports, mirrored inbox messages, finished calls, config updates, or work resuming outside a turn.
It keeps its stall and settle timers open while a witnessed subagent works and publishes the
launch's terminal update through the turn that owns the Session. After a restart or session load,
Happier reconstructs cards for work agy still records as active. The next foreground turn
publishes those cards and any recorded results. The recovered cards carry no continuation
authority. An abandoned foreground turn stops following its launches. The SDK
`AgentAcpProviderTurnSource.readExecutedModelId` lets a source name the model its native records
say ran; the host uses it as the usage observation's `modelId` only when the ACP usage report or
prompt response names none, and Antigravity reads the newest `PLANNER_RESPONSE.model` of the
Session's `logs/transcript.jsonl`.

Native agy advertises family models in its `model` config option and effort in
`thought_level`. The definition declares `modelConfigOptionId: 'model'`, so the host projects
family models with the effort option. Its `resolveModelUpdate` maps a saved effort-suffixed id
from agy's flat list (for example `gemini-4-neon-medium`) to the advertised family plus a
`configOptions` effort; the host admits that id as the family and applies each config option
through `session/set_config_option`.

Conversations written by the retired 1.3.0 server (`antigravity-acp/conversations/<id>.db`,
`.meta`, `brain/<id>`) remain readable. Before a native resume, the factory copies one that is
absent from the launch profile's native store from the same profile's legacy store, without
overwriting or removing anything; agy then loads it under the same id. A connected account's
profile reaches the machine's legacy store only through the host's state-sharing links, and
another person's profile has none. The legacy directories stay declared state entries so resume reachability and
cross-home import still see them.

The native Session's provider-turn source interprets live ACP tool and usage updates.
It delegates tool projection and turn publication to the shared ACP host. Running tools
keep their original card, and the host requires a one-time approval when resumed work
has no identifiable prompt authority. Versions before 1.5.15 can detach timed commands.
The source reads the peer's negotiated version and keeps ordinary commands blocking on
newer or unidentified peers. Finite Runs keep their single-turn contract. These behaviors
are in development.

`createPublicAcpSession` is the single configuration owner for create, resume,
fork and live updates. It resolves the merged native-mode override before the
permission mapping: explicit mode wins, clearing selects the current mapped
permission intent, and a null mapping returns to the mode the Agent reported on
opening (an Agent that reported none keeps its current mode).
Mapped live permission changes use ACP `session/set_mode`. A saved custom ACP
Agent with no permission mapping and a launch independent of Permissions applies
changes in the current vendor conversation. Read only or Plan reopens the Agent
if it received an Always allow response, or if the runner took over a process
whose earlier responses are unknown. This also applies to an individual message.
If the Agent has no resume capability, the message waits with a reason and the
current conversation remains available in Default. Reopening a stopped Agent
requires its declared resume capability. Native permissions applied at launch
still require a restart. The bundled UI generator derives the same mapping from
the admitted Agent runtime declaration, and the existing permission description
consumes that fact with the canonical current/requested/pending session-mode projection.

Two further declarations stay data-only for the same reason as the rest: a Session opened by the
out-of-process Session runner rebuilds its runtime from the attested manifest and never loads plugin
code, so behavior expressed as a plugin callback would silently disappear on that path.

- `mcp.nativeSessionConfig` covers an Agent whose CLI reads MCP servers only from its own config
  file. Before launch the host materializes a session-private config root, links the user's real
  provider directory's children and every config-root sibling into it, writes the merged server map, and
  points the declared config-root variable at that root for one launch; the root is removed when the
  Session ends or the launch fails. The declaration resolves against the effective launch
  environment — host process environment, then launch overrides, then Session unsets — so the host
  reads the same config root the Agent will. `policy` stays `drop` because the same servers are
  already delivered natively and must not also be sent in `session/new`; the schema rejects the
  declaration beside `pass_through`. A project-scoped provider config that would shadow a Session
  server fails the launch instead of silently replacing a Happier tool. Devin is the current
  consumer.

- `models.suffixOption` covers an Agent that advertises one model per option value and encodes that
  value in the model id (`<model>-high`, `<model>-high-fast`). The host presents one model plus the
  declared canonical option and expands a selection back to the exact advertised id. A family
  collapses only when that is reversible: the projected id must not already be an advertised model,
  the variants must share one projected name, and each must carry a distinct value.

In 0.3 development source, native config composition and Gemini home shaping
share `linkDirectoryChildren` through `@happier-dev/plugin-sdk/fs`. It keeps
destination directories real, links their source children, skips missing
sources and excluded child names, and preserves existing destination entries.
Gemini's private `.gemini/skills`, `.agents/skills` and `.gemini/extensions`
therefore remain writable for session additions while exposing native entries.
Only its non-auth configuration files are copied, and copied settings lose
their native MCP server map. `HOME` and `XDG_CONFIG_HOME` still point at the
private home pending an installed Gemini CLI path probe; subprocesses inherit
that isolation. Native Windows link behavior remains a release check.

The public ACP transport declaration includes stdio, WebSocket, and TCP shapes. All three feed the
same host-owned ACP session lifecycle. WebSocket and TCP connect to the declared endpoint without
automatic reconnect; connection loss fails an admitted turn and ends the runtime as retryable, while
session disposal closes the owned connection. A transport declaration still does not by itself prove
that an installed Agent's endpoint is reachable or implements the negotiated ACP capabilities.

## External Sessions auxiliary

In 0.3 development, Muse Tool calls omit a source creation timestamp: native
`recordedAt` dates the current Item revision, and completed Items can re-emit
the same call across history windows. Tool results retain their revision time.
The shared source Item schema preserves this absence through native page,
read-after and secure refresh. UI normalization places untimed rows beside
their ordered neighbours (the first known time for leading untimed rows, or
the display epoch for a wholly untimed page); it does not persist a synthetic
source time. Attention observes only Items with a known source timestamp.
Terminal follow uses host emission time for runtime events when source creation
time is unknown, retaining the absence on the native source Item.
The historical writer still requires identical content and source timestamps
for repeated stable identities. Import recovery retains the server
`publicationErrorCode` in owner progress and displays that closed code beside
the recovery explanation; native content and server error text stay private.

External Sessions is an optional Agent auxiliary registered through the same manifest Agent identity and plugin generation as the primary runtime. The canonical public SDK owner is `@happier-dev/plugin-sdk/sessions/external`.

An ordinary author places `externalSessions: contribution` on the matching
`definePlugin` Agent entry. Generated activation registers six bounded
source operations: `resolveSource`, `listCandidates`, `resolveLinkIdentity`,
`resolveLinkedIdentity`, `pageTranscript`, and `readAfterTranscript`. The
contribution provides discovery, linking, and transcript source semantics; it
does not own hosted runtime lifecycle, follow demand, materialization, or
takeover admission.

Connected-service snapshot recovery for a linked External Session requires a
marker for the same Agent and exact native conversation identity. Sharing a
working directory does not authorize borrowing another Session's credentials or
materialization identity; an exact conversation match remains valid after a
directory change. Linking retains historical stored identities: their shape does
not identify a donor, so this recovery step does not blindly regenerate identities
or move private Agent state.

In 0.3 development, an optional `readAccounting` facet on that same contribution
reads normalized numeric accounting with a source-owned cursor. Its strict result
distinguishes unchanged, advanced, replacement, gap, unavailable and failure.
`resolveSource` may supply source-accounting observation metadata. The host shares
the existing source/watch demand and finite-work budget; plugins retain native
format codecs, not consent or publication authority. Accounting is parsed before
transcript projection can discard its native evidence, and live usage consumes
the same Agent codec. Pi's canonical `piAgentDir` source pins the actual
`sessionsRoot` separately from `agentDir`; that physical root participates in
source identity and remains fixed when ambient settings change. Old unpinned
inputs are accepted and normalized at the shared Pi source resolver. Retained
accounting custody whose admitted source key no longer matches that resolved
root cannot acquire a reader or watcher; already-captured numeric pending facts
can still publish. Discovery exposes the current root for explicit new consent.
Older contributions without this facet are explicitly
unsupported for machine-wide accounting. See
[actions.md](actions.md#native-usage-sources-development) for source consent and
history controls.

A declarative ACP Agent may instead mark every declared External Sessions source
`resumeOnly: true`, but only when the same Agent is an ACP, Session-primary Agent whose
`capabilities.sessions.open` explicitly includes `resume`; the Protocol contribution schema, the
Plugin SDK authoring gate, and the host's runtime synthesis all reject that declaration otherwise,
so a source can never advertise resume candidates the Agent cannot fulfill. In that narrow case the
host supplies the contribution from standard negotiated
ACP `session/list`; the plugin must not register a competing contribution. The resulting candidates
are available only to the existing “resume in Happier” picker, which routes the selected opaque
session id through the same ACP `session/load` path. This declaration does not establish native
link identity, transcript paging or following, live takeover, terminal attachment, writer safety, or
identity equivalence with an interactive CLI session.

The External Sessions occurrence owns candidate deletion in 0.3 development. For ACP, Browse
advertises `ExternalSessionsCandidatesListResponse.capabilities.deleteCandidate` only when the
connection that served the listing negotiated `session/delete`. The Action negotiates on its own
connection. A database-backed Source can instead contribute `localHistory.remove`. Its occurrence
offers deletion when it can bind the managed Session endpoint and runs the Action through that same
lifecycle. OpenCode uses its native status and parent information to refuse deletion while the
session or one of its descendants is active, or while their activity cannot be verified.

The opaque candidate ID crosses unchanged. The Happier Session store remains intact, and Browse
keeps the row until the Agent confirms removal. An absent capability keeps the delete control
hidden. Owner tests exercise both paths; live Browse replay is tracked separately.

Each of those six callbacks receives the host's bounded invocation controls
(`signal`, `deadlineAtMs`, and `maxSerializedBytes`) plus the existing
`managedEndpointRead` and required `exec` (`ExecService`) services. `exec`
remains governed by the Agent manifest's declared process/tool host access and
the current plugin generation. Reuse its existing process and protocol-client
facilities; External Sessions does not add a process subsystem, HTTP bridge,
callback, registry, or Agent-id host branch. Codex uses this seam to reuse its
existing app-server JSON-RPC `thread/list` client for native candidate
discovery.

For an active native runtime, `session.services.transcripts.followSource` binds
that same ordered source-follow owner to one provider Session. The runtime names
whether this is fresh-session catch-up or historical resume; the host binds the
Agent identity and owns durable publication, generation lifetime, and failure.
Runtime and local terminal consumers share the same provider binding. Providers
that use native consumption evidence receive it through their runtime's
`observeSourceTranscript` method after preceding output has acknowledged delivery.

This development-only terminal path requests `projection: 'terminal'` on
`readAfterTranscript` and `pageTranscript`: forward for fresh catch-up, backward
for historical resume. Historical display rows retain their source selection
and chronological order. Ordered native observations reach the current runtime
with `phase: 'initial_replay'` to establish provider correlation without admitting
historical work or lifecycle activity. Their delivery continues even when the
corresponding display row already has durable custody. Omitted phase retains
live observation semantics.

Terminal follow requires the source declaration
`terminalFollow.userRowClassification: 'explicitV1'`. Live user display rows
must explicitly distinguish terminal-origin input from host prompt echoes;
unclassified `source_fact` rows are historical-only. A producer may instead
deliver ordered native `source_observation` rows to the current runtime's
`observeSourceTranscript` owner, retaining native prompt and queue evidence
without guessing from text equality. Claude's development source declares this
contract: its terminal projection emits native observations for live prompts,
while historical display rows retain `source_fact`. The host still refuses
missing declarations or observers. Failed ordered-history admission keeps
Claude Runtime Activity unknown until the turn ends; turn completion does not turn
a lost native stream into idle.

The closed `source_observation` envelope carries an item identity, timestamp,
and strict JSON native row. It is not a visual transcript record or user
`source_fact`, and it is admitted only for that explicit projection. Ordinary
browsing and author-facing transcript operations keep the user/agent transcript
schema. Provider code retains interpretation and matching authority; the host
only preserves source order and rejects observations without a current observer.
The optional replay phase is a development SDK source-contract change; Agent
authors must handle replay as correlation-only context before rebuilding against
this source cut.

`resolveSource`, `resolveLinkIdentity`, and `resolveLinkedIdentity` may return
bounded `transcriptMediaReadRoots` as transient producer evidence. The host
normalizes and validates these absolute roots, then uses them only to authorize
concrete media files referenced by transcript items through the existing
exact-file media allowance/adoption path. Roots are never copied into
`linkData`, persisted or shared state, or transcript records; they grant no
directory-enumeration or write authority.

In 0.3 development, source admission passes `includeAccountingSource: false`
to `resolveSource`. Claude, Codex and Pi then resolve the source and media roots
without enumerating their accounting history. Accounting discovery leaves this
optional hint unset and retains its file inventory and watch descriptors. Older
contributions may ignore the hint and return the same valid source with their
accounting projection; it changes work demand, never source authority.

This is a development/preview authoring contract from the current source tree;
it does not claim that loaded or packaged release artifacts expose the same
surface. Bundled and externally loaded plugins use the same contribution,
invocation, and host-access contract. The six callback methods and the six
`services.sessions.external` operations remain unchanged; `exec` is an
invocation input, not a seventh method or service operation.

In current 0.3 development source, Codex External Sessions paging and follow share
one transcript-source selection in the plugin. Legacy rollout storage remains the
first choice; missing or paginated rollout storage uses read-only native
`thread/items/list` pagination through the invocation's existing `exec` service.
Native history reads launch a scoped app-server through the existing Codex runtime
owner, using the admitted home and resolved executable, and dispose it after the
read. They do not require an external Agent's live control socket and never resume
the thread or start a turn. Native startup may initialize or migrate its store;
read-only history requests are not a guarantee of filesystem-read-only startup.
Listing previews never become transcript rows. An empty native head alongside a
paginated rollout is unavailable: Codex can recreate an empty SQL projection
without its original history. Unavailable history, unsupported
native item families and non-text user content fail explicitly, so materialization
cannot report a partial transcript as complete. Native cursors retain the admitted
home and provider item identities. Connected-account native reads pin SQLite to
the admitted home: the current state-sharing declaration shares rollout entries,
not ambient user SQLite storage. This adds no SDK service or host-side Codex policy.

Native `webSearch`, `imageView`, and `sleep` items project as `WebSearch`,
`view_image`, and `sleep` tool rows through the Codex app-server projector shared
by live Sessions, native children, and External Sessions history. Compaction
markers, like reasoning lifecycle items, do not create conversation rows. Web searches
publish on completion, when their query is known, and preserve structured results.
The separate rollout projection still omits `web_search_call` response items.

Three optional same-Agent siblings add narrower capabilities without creating another Agent or Provider catalog:

- `externalSessionObservation` supplies resource-scoped status evidence and content-free transcript-change signals. `watch_file_changes` and `observe_resource` can support live follow through the host owner; `reconcile_only` cannot.
- `externalSessionHooks` supplies installation variants plus bounded installation resolution and event mapping. The host owns consent, configuration mutation, durable cleanup custody, target resolution, and linking policy.
- `externalSessionTakeover` supplies only bounded launch data after current linked-identity resolution. Its resolver receives the host-selected `direct` or `persisted` transcript authority so the Agent can select a compatible runtime without a second host-side Agent policy. A launch plan may set `applyConnectedAccountDefaults: true` when takeover creates a new runtime that should use the Account’s configured authentication default; the host still resolves that default through the canonical Session spawn owner, after preserving any binding already recorded for the linked Session. Its optional `runtimeDescriptorV1` is the sole Agent-owned runtime selection and identity carrier to the target Session opener; the generic host validates and copies it without interpreting or mutating its Agent-specific payload. The closed launch-plan/result DTOs accept only own enumerable data properties on plain or null-prototype objects. The descriptor is not a private resume carrier or generic metadata bag. The host retains target selection, authority transfer, admission, environment authorization, and spawn.

In the current development takeover flow, the server's existing admission transaction owns
live publisher and Pending state. It fences the exact publisher before reading that state,
retains queued messages, and checks the operation claim, metadata version, transcript
sequence, and storage/publication identity before admitting the new runtime. The daemon
uses the publication-filtered Session response for source and publication identity only;
that viewer response deliberately omits live facts for partial imports and snapshots.

Persisted takeover retains its verified stopped-process identity in the operation's private
canonical owner evidence before importing. After daemon restart, the existing quiescence
inspector rechecks that identity against current OS process state when its marker is absent.
Every current matching marker takes precedence over retained evidence. All matching
processes must be verified stopped; a newer stopped marker cannot hide another live
owner. Running, reused, unknown, or mismatched process/source identity cannot be
admitted using an earlier observation. This
evidence is omitted from owner progress and shared presentation; marker cleanup remains
owned by the daemon lifecycle. An unreadable or malformed marker inventory is unknown
rather than an absent marker.

`inspectExternalSessionDestructiveQuiescence` is the one owner of whether a conversation
may be taken over, and has three answers. Known busy (a live matching process, or the
Agent's own observation says `working` or `retrying`) always refuses with
`external_process_active`. Proven stopped and unknown go on: the person who asked for the
takeover decided it, and the App's takeover sheet tells them to close the conversation in the
other program first. Every look before the server admission still refuses a busy conversation.
A link without a qualified identity or a current source key can't be checked and is refused.

`services.sessions.external` is the opposite direction: an authorized plugin-to-host mapping to the canonical product operations. It is not an Agent capability declaration or a second source registry.

### Built-in registrations in the current source tree

These rows describe registered source capabilities, not a promise that the Agent executable, source, hook installation, platform path, or a live session is available on a particular machine.

| Agent | Six source operations | Observation mode | Takeover launch hints | Session hooks |
| --- | --- | --- | --- | --- |
| Claude | Supported | `watch_file_changes` | Supported | Supported |
| Codex | Supported | `watch_file_changes` | Persisted takeover is supported. Linked takeover is supported only when the session is loaded in Codex's shared app-server daemon; Happier attaches through the official daemon proxy. An imported conversation always runs in the app-server that Happier starts. | Supported |
| OpenCode | Supported | `observe_resource` | Supported | Not registered |
| Oh My Pi | Supported | `reconcile_only`; no live follow | Supported | Not registered |
| Pi | Supported | `reconcile_only`; no live follow | Supported | Not registered |
| Antigravity CLI | Supported | `watch_file_changes` over CLI print transcripts | Not registered | Not registered |

Auggie, Cursor, and Copilot also register External Sessions source operations in
0.3 development. Their readers use local Auggie session JSON, Cursor CLI and App
conversation stores, and Copilot CLI session events, respectively. Their source
descriptors declare file watches. Each reader handles native format support for
the selected source. See [Cursor native conversation stores](plugin-platform.md#cursor-native-conversation-stores-03-development)
for the separate CLI and App formats. The Cursor plugin also declares a
qualified Connected Account source for Cursor Cloud. Its existing External
Sessions Actions use the selected requester profile for Browse, Link and
transcript reads. Native local readers retain their file observation paths.

Cursor's hosted writes use the separate `cloud-session` Connected Account
purpose. The Agent's Cloud runtime consumes the admitted source descriptor to
start in a saved environment or continue the exact vendor Agent. The
`action.options.resolve` field for Cursor Cloud lists named environments with
the requester's selected Cursor API key. It uses the GitHub origin when the
selected checkout supplies it and returns the vendor's continuation for another
page. A refused or unreachable list returns its diagnostic so the picker can
offer ID entry.

The runtime's per-run SSE uses PluginServices HTTP with the selected host's
credential and stream custody. A paired Machine supplies its daemon HTTP
bridge. With a plaintext Home and a saved vendor environment, Cursor, Devin
and Droid can use the Home publisher and the same portable Session lifecycle.
The selected connected credential needs a Home use grant for that Cloud
Session. See [Home-hosted Cloud Sessions](runtime-core.md#home-hosted-cloud-sessions)
for admission, transcript writes and reopen.

Explicit Cursor Stop uses the run ID from the accepted turn's receipt.
The run stream reports the cancellation outcome. Cursor steering can queue
a later run, so Happier keeps in-turn steering unavailable for Cursor Cloud.

Codex Cloud's environment options use the same Action and the selected ChatGPT
Connected Account. The Codex plugin reads the vendor's personal and workspace
catalogs and returns the runnable saved environments. It marks workspace
entries as shared and prefers the personal entry when the same ID appears in
both catalogs. A typed refusal lets the picker offer manual ID entry.

An Agent's Cloud UI declaration can name the saved-environment Action and field
in `cloud.environment.options`. The host calls that reference through
`action.options.resolve` and reads the result with
`CloudSavedEnvironmentListV1Schema` from `@happier-dev/plugin-sdk/protocol`.
When the declaration names a credential service or requests repository
filtering, the host passes the selected profile or checkout origin. Without an
options declaration, the host offers manual entry. A default that depends on a
GitHub checkout also declares `cloud.environment.defaultRepository: 'github'`.
The Agent's `defaultRepositoryOrigin` declares its Git host and optional alternate SSH authority.
The Where picker and the Agent launch use the same origin rule for that checkout.

The host requires an auxiliary registration to offer External Sessions for an
Agent. Its generic resume and ACP capabilities are independent.

---

## Adding a new Agent (end-to-end)

### Step 0 — pick the id contract (critical)

Choose a new canonical id (example): `myagent`.

Prefer:
- `AgentId === cliSubcommand === detectKey`

If you need variants, use `flavorAliases` (and keep canonical ids stable).

In 0.3 development, `apps/cli/src/agent/catalog/contributionContracts.test.ts`
checks every registered bundled Agent's authored contribution and activation.
Declare `connectedAccounts: []` when accounts are unsupported. Each supported
purpose declares the credential kinds its account producer actually emits;
an unknown stored kind remains admissible, while a known disallowed kind is
excluded by the shared matcher. Account-backed Session Agents declare their
native ACP model source or a preflight model source, and a resume reachability
hook when they support resume. In 0.3 development, Grok uses its native `models`
command for both selected Connected Accounts and native login. Absence of a
separate entitlement signal does not suppress that model list; the upstream
runtime still decides whether a selected model can execute. A hook that
cannot attest reachability returns its typed unsupported result explicitly.
The package install spelling must resolve through the shared Agent identity
owner to the same catalog id.

The family composition tests exercise catalog selection, prepared launch,
reply and native resume through process/network boundary fixtures. Their model
path must yield an account-usable native default or `model_selection_required`;
catalog membership alone does not establish account entitlement. Catalog and
launch use the same account preparation owner rather than checking unprepared
credentials in a daemon prerequisite.

### Step 1 — author the shared Agent definition in its plugin

For a bundled Agent, edit `packages/plugins/<agentId>/src/agent/definition.ts`.
The bundled-plugin generator projects that definition into `@happier-dev/agents`;
`packages/agents/src/manifest.ts` consumes the projection and is not an authoring
table. Do not hand-edit generated definitions or add a parallel resume-key list.

Declare the applicable shared facts:
- `id`, `cliSubcommand`, `detectKey`
- `flavorAliases` (if needed)
- local CLI/auth metadata when the agent has that surface
- declarative auth probe metadata when the auth status can be described declaratively
- ACP metadata when the bundled agent runs through generic ACP
- `resume.vendorResume` (`supported | unsupported | experimental`)
- `resume.vendorResumeIdField` (optional)
- `cloudConnect` (optional)

### Step 2 — choose between Agent-specific plugin runtime code and generic ACP

If the Agent needs executable behavior beyond the generic ACP path, create:
- `packages/plugins/myagent/src/agent/`

Common files (as needed):
- `cli/command.ts` (subcommand handler)
- `cli/detect.ts` (version/login probe spec)
- `cli/capability.ts` (override for `cli.myagent`, if needed)
- `daemon/spawnHooks.ts` (daemon wiring tweaks, if needed)
- `acp/backend.ts` (ACP backend, if applicable)
- `cloud/connect.ts` (cloud connect, if applicable)

If the built-in agent is generic ACP-backed, do not add a bespoke plugin runtime leaf just to shell out to ACP.

Instead:
- declare its shared definition and ACP transport in its plugin, then regenerate the bundled projections
- let `apps/cli/src/agent/acp/catalog/**` instantiate it generically

Configured user-defined ACP backends/presets do not become `AgentId`s.
They run through the single declared `custom-acp` contribution and live in:
- `packages/protocol/src/acp/catalog/**`
- the private Account ACP catalog row, not a writable Settings root
- CLI configured launch materialization under `apps/cli/src/agent/runtime/registry/engineRegistry/accountConfiguredAcp.ts`

Tool normalization (if the Agent emits tools):
- Ensure the CLI normalizes Agent tool calls/results into canonical V2 tool shapes (so the app can render them).
- See: `docs/tool-normalization.md` (V2 schemas + normalization entrypoints + trace/fixtures workflow).

### Step 3 — author the plugin once with `definePlugin`

Keep serializable shared Agent facts in
`packages/plugins/myagent/src/agent/definition.ts` when the bundled package needs
them, then compose the actual plugin through its public `definePlugin` entry. Put
each executable behavior on the matching focused Agent field instead of exporting
a runtime aggregate.

Pattern for a custom Session Agent:

```ts
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createMyAgentRuntime } from './agent/runtime.js';

export const MYAGENT_PLUGIN = definePlugin({
  id: 'happier.agent.myagent',
  version: '0.0.0',
  entrypoints: { daemon: './.happier-plugin/daemon.js' },
  agents: {
    myagent: {
      declaration: {
        title: 'My Agent',
        runtime: { kind: 'custom' },
        primary: 'sessions',
        capabilities: {
          sessions: {
            open: ['create', 'resume'],
            delivery: ['newTurn'],
            cancel: true,
          },
        },
      },
      factory: createMyAgentRuntime,
      sessionRunnerFactory: {
        module: './agent/runtime.js',
        export: 'createMyAgentRuntime',
        runtimeApiVersion: 1,
      },
      // Add focused cliAuth, preflightSessionControls, or other public seams
      // only when this Agent owns that behavior.
    },
  },
});

export const PLUGIN_MANIFEST = MYAGENT_PLUGIN.manifest;
export const activate = MYAGENT_PLUGIN.activate;
```

The CLI catalog reads resolved plugin declarations and their generated focused
registrations through `apps/cli/src/agent/catalog/registry.ts`; do not add
filesystem-scanned, side-effect, private-overlay, or raw registration paths.

### Step 4 — add plugin-owned UI descriptors

Keep Agent UI facts with the plugin:

- `packages/plugins/<agentId>/src/ui/descriptor.ts` for serializable UI metadata;
- `packages/plugins/<agentId>/src/ui/uiBehavior.ts` only for behavior that cannot be expressed declaratively;
- `packages/plugins/<agentId>/src/ui/settings/**` for Agent-owned settings descriptors/components when needed.

Run the bundled-plugin projection generator so the descriptor is represented in `apps/ui/sources/agents/registry/generatedBundledPluginEntries*.ts`. Host registries consume generated projections; do not hand-maintain an Agent-specific branch in a generic screen.

### Step 5 — update `@happier-dev/protocol` only when the boundary truly changes

If you need new daemon/app fields, add them to:
- `packages/protocol/src/*`

Then update both sides (CLI implementation + app consumer) to match the new stable contract.

For External Sessions, keep Agent-native source parsing, cursor/revision semantics, media roots, observation evidence, and launch-hint derivation in the plugin leaf. Reuse the public auxiliary registrations above; do not add a host Agent-id branch, another source catalog, or a seventh source method.

### Step 6 — verify (repo-local and happy-stacks)

Repo-local:

```bash
pnpm run typecheck
pnpm run test
```

Scoped:

```bash
pnpm --dir apps/cli run typecheck
pnpm --dir apps/ui run typecheck
```

If you’re running this repo via happy-stacks, prefer:
- `happys typecheck happy`
- `happys test happy`

---

## Connected-account quota recovery (0.3 development)

The host Session lifecycle reports classified accepted turn failures, including
provider-started Codex goal turns. A missing credential identity stays unknown:
daemon intake authorizes recovery against the tracked pool without assigning a
limiter to its current member. Sessions without a Connected Account binding
retain Session-owned native-login recovery. See
[usage-limit recovery](cli-architecture.md#usage-limit-recovery-03-development)
for wait ownership and reset checks.

Account Usage surfaces offer a reset when the Connected Account's quota
runtime publishes a recovery credit. The reset Action sends the exact
qualified service key and profile to the selected Machine's quota coordinator.
The Action also accepts existing bundled service IDs. Both names for a
bundled account resolve to the same debit key.

Claude subscription pools declare in-turn application through the plugin runtime
auth adapter. The catalog projects that declaration into `supported_in_turn`,
which the shared predictive policy consumes for both soft-threshold switching
and healthy-sibling generation application. The host rewrites the shared Claude
home and verifies its selected profile, generation, credential revision and native
auth before accepting application. Claude re-reads those credentials between
requests, so the current request finishes on the old account and the next request
uses the selected account (maintainer live evidence, 2026-07-08).

Codex can apply an automatic account change during the lead turn. When Happier
can observe native helper activity, a move to a different ChatGPT account waits
for working helpers to finish. Pressing Stop during the wait interrupts the
helpers and applies the account change. Renewing credentials for the active
account applies immediately. When its own sign-in interrupts the lead answer or
compaction, Codex retries it once in the same conversation. Other Agents retain
their declared restart or turn-boundary behavior; predictive
switching cannot fall back to a restart. The pool threshold measures percentage
remaining on its most constrained tracked allowance, including any configured
usage-limit selection, rather than percentage used.

The quota coordinator records suppressed group reads, switch evaluation and
switch requests through its existing diagnostics. Default-on daemon file logging
retains these reasons and proactive switch results without credential payloads.
Fresh authoritative V4 quota observations hydrate canonical profile and group
usage sources through the response's validated provider-account identity; they
do not require a legacy quota lease or another provider request.

The same quota coordinator registers a `not_loaded` Home usage source for newly
connected and already-saved Accounts whose runtime supports quotas. Registration
does not acquire provider usage; it makes the existing manual Refresh addressable
before the first sample. The established runtime admits the selected authentication
mode and its configuration. A missing configuration sidecar does not disqualify a
mode that declares no configuration.
For a service that supplies no provider Account ID, usage belongs to the exact
qualified connected Account. Its provisional subject includes the service and Account
address; Home admits that source for writes, reads and Refresh without claiming
provider-global or organization identity. Proven provider subjects keep their existing
ownership checks.

## Node-safe imports (tests)

Some tests import the app agents catalog in a Node environment. Avoid importing native/icon modules from code that executes during those imports.

Patterns we use:
- the catalog entrypoint lazy-loads `registry/registryUi.ts` to avoid loading image files in Node.
- if an Agent behavior needs a React Native component (for example action chips), lazy-load it inside the hook.

---

## Anti-patterns (please don’t)

- Don’t “auto-discover” backends by scanning the filesystem. We want deterministic bundling and explicit reviewable changes.
- Don’t do side-effect self-registration (“import this file and it registers itself”). It makes ordering brittle and behavior hard to audit.
- Don’t hardcode Agent-specific logic in generic screens; add a typed hook in the Agent plugin's `uiBehavior.ts` instead.
- Don’t import native assets from code that must run in Node tests (keep assets in `registry/registryUi.ts` and lazy-load).

## Code placement (moved from root AGENTS.md)

The root `AGENTS.md` points here.

- Agent contributions live in `packages/plugins/<agentId>/src/agent/**` and project through `apps/cli/src/agent/catalog/**`. Agent UI contributions live in `packages/plugins/<agentId>/src/ui/**` and project through `apps/ui/sources/agents/catalog/**` and `registry/**`.
- Do not recreate the retired `apps/cli/src/backends/**` or `apps/ui/sources/agents/providers/**` host trees.
- Protocol-owned Agent policy/defaults belong in `packages/protocol/src/agents/<agentId>/**`.
- Provider contributions live in `packages/plugins/<providerId>/src/provider/**` and project through `contributes.providers`.
- Provider definitions, connections, grants, selections, catalogs, and migrations belong in `packages/protocol/src/providers/**`.
- Provider-agnostic CLI resolution/probing/materialization belongs in `apps/cli/src/providers/**`; Provider UI composition belongs in `apps/ui/sources/providers/**`.
- Internal packages may use `src/providers/<providerId>` only when “provider” is that package’s genuine bounded-domain term, not an alias for executable Agents.

### Native Session hook settings (0.3 development)

The `session.hooks.manage` Action reaches file-backed Agent hook settings
through the Session's ACP runtime contribution. CodeBuddy supplies its
project and user `.codebuddy` settings and their native `disableAllHooks`
flag. Droid supplies `.factory` hook files and settings with their native
`hooksDisabled` flag, in order from the launch directory through the Git root
and then the user configuration. Outside Git, it uses the launch directory
and user configuration. It reads legacy `hooks/hooks.json` only if the same
scope lacks `hooks.json`, and exposes the legacy file as read-only. Each row
reflects the effective member setting. Droid reloads its hook settings live.
Configured hooks in commented files remain read-only. Unreadable files are reported without a
known hook state. An unreadable file or hook directory reports an unavailable
state while other locations remain visible. Copilot lists repository
`.github/hooks` files and read-only user files under `$COPILOT_HOME/hooks`
even in Sessions outside a Git worktree. These files reflect the effective
`disableAllHooks` setting in local, repository, then user settings precedence.
[GitHub hooks reference, revision 08c20a4](https://github.com/github/docs/blob/08c20a4f4a5023044da53e042196030af1b8b62e/content/copilot/reference/hooks-reference.md#hooks-locations).
The [GitHub configuration reference, revision 08c20a4](https://github.com/github/docs/blob/08c20a4f4a5023044da53e042196030af1b8b62e/content/copilot/reference/copilot-cli-reference/cli-config-dir-reference.md#configuration-file-settings)
documents these keys and their merge order. Kimi lists personal and
organization-managed TOML rules and the organization's hook policy as
read-only. A disabled event is Off for both rule sources. Managed-only
policy also disables personal rules.

## Agent and Provider architecture

Agents are executable coding backends such as Claude Code and Codex. Providers are model sources such as OpenRouter, DeepSeek, Ollama, and LM Studio. Do not use one term for the other. Read `docs/providers.md` when changing these domains.

- Generic host code must not branch on Agent or Provider ids when a typed contribution, catalog hook, registry result, or Agent provider-binding adapter can own the variation.
Project starters are registry items (`kind: starter`) and use the same source and Store discovery path as other registry kinds. Their repository metadata is resolved at project creation time by SCM; starter catalog entries do not decide a commit independently.
