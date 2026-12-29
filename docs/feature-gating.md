# Feature Gating

Happier uses one canonical feature gating system. New code must use it instead of ad-hoc env checks, direct payload poking, or feature-specific inference logic.

## Decide whether a gate is appropriate

Fail-closed behavior answers what happens after a gate exists; it does not justify creating the gate.

- Refactors and replacements of existing behavior are performed in place at the canonical owner. Do not add an off-by-default flag, inverted default, hard-coded admission constant, or parallel implementation merely to de-risk a requested refactor. Manage that risk with RED → GREEN, a composed live gate, and recoverable Git history.
- Gates are appropriate for genuinely new or experimental user-facing capabilities. Use the canonical Happier feature system and name the live consumer, activation/validation condition, intended default, and graduation or removal condition.
- A time-bounded prepare/expand → activate/migrate → contract sequence is appropriate only when supported released components, persisted data, independent rollout, coexistence, or rollback makes it necessary. Name the exact compatibility direction and old-path removal condition; do not preserve undeployed internal architecture.
- An emergency kill switch may select between two coherent, complete behaviors when operational risk justifies it. It must have an owner, observable state, tested fail-closed behavior, and a removal/review condition.
- A gated program must not weave dormant consumer branches into live runtime paths before every enabled producer and the activation lifecycle are proven. Live-path corrections needed during gated work land as independent consumed verticals, not as partial activation of the dormant replacement.

An off-by-default parallel implementation of existing behavior is a split-brain finding unless the user explicitly requested staged rollout or the compatibility analysis proves it necessary.

A feature bit, flag, default-off switch, dormant branch, or unwired consumer whose only reason is
"not validated yet", "until the producer lands", "until the composed journey passes", or "rollout
safety" is not a gate: wire the feature completely and default it on. A server-represented bit may
still exist as the Home capability boundary — so a current client degrades against an older Home and
an operator can opt out — but its default must be `true`, and a bit with no user-facing Settings
toggle must never sit at `false` as a staging device. Keep a default-off bit only for a genuine
user-facing setting a user turns on themselves, or when a *fact* other than validation holds it
closed (an unmet catalog dependency, an inactive persistence contract, an absent signing key).

## Canonical sources

- Feature catalog: `packages/protocol/src/features/catalog.ts`.
- Feature decision primitives: `packages/protocol/src/features/featureDecisionEngine.ts`, `packages/protocol/src/features/decision.ts`.
- Server enabled-bit helpers: `packages/protocol/src/features/serverEnabledBit.ts`.
- `/v1/features` payload schema: `packages/protocol/src/features/payload/featuresResponseSchema.ts`.

## First-run defaults and setup admission (0.3 development)

`packages/cli-common/src/happierCloud.ts` owns `BuildDefaultProfileSchema`, its reusable
`BuildDefaultProfileFields`, and `resolveBuildDefaultProfile()`. The closed build profile is
`{accountService?:{url,locked?}, home?:{url,webappUrl?,locked?}, personalHome?:{value:'auto'|'offer'|'off',locked?}}`.
The optional lock fields reserve the same field shape for organization-policy composition;
baked configuration supplies defaults, and deliberate saved endpoint choices remain authoritative.
Account-service and Home URLs are independent. `resolveDefaultWebappUrl()` applies a configured
Home's separate web client only to that Home and otherwise uses the Home's origin.

Expo inlines `EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON`. The CLI-common build validates
`HAPPIER_BUILD_DEFAULT_PROFILE_JSON` through the compiled canonical parser, then embeds it in
its staged runtime output. Missing configuration produces an empty profile; malformed present
configuration throws `BuildDefaultProfileError` with a field path and issue code, without raw values.
Official EAS, desktop, CLI/npm and Docker workflows supply the Cloud Account service and Home,
the Cloud web client, and `personalHome.value:'offer'`. In 0.3 alpha, Happier Cloud
(`https://api-alpha.happier.dev`) takes no new Accounts yet, so the release profile names neither
an Account service nor a Home: the App and the CLI start with a Home of the person's own. The
hosted alpha App at `https://alpha.happier.dev` is no Home itself. Expo builds receive the release channel through
`EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL`. The CLI uses its resolved release ring. A Docker
`HAPPIER_WEBAPP_SERVER_URL` still takes precedence for Home selection. Unconfigured source
builds supply no Cloud defaults.
Web retains same-origin Home selection; native/CLI first run asks for a service or Home.
The historical CLI v4→v5 migration retains its original Cloud credential audience independently
of current build defaults, so changing a build cannot retarget existing credentials.

UI setup admission belongs to `setupSurfacePolicy.ts#resolvePersonalHomeAdmission`: it combines
the platform bootstrap-host fact, setup policy and the profile's Personal Home choice. Only
`auto` starts automatic setup; `offer` exposes the full Personal Home bootstrap on demand;
`off` refuses new installation and leaves an existing Home intact. A Personal Home uses the
configured Account service, preserving explicit installed-runtime configuration, or the
server's existing `self` sign-in-service mode when no external service is configured.
These defaults do not create server-enabled feature bits or override their canonical decisions.

## Payload contract

- `features` is the only location for gates.
- Gates are booleans under `features.<featureId path>.enabled`.
- `capabilities` may contain configuration, details, diagnostics, or explanations, but clients must not use it as a gate.
- Treat missing or malformed server enabled bits as disabled. Call-site checks must be `readServerEnabledBit(payload, featureId) === true`, never `!== false`.

In 0.3 development, the server resolves Home feature switches through the
environment overlay before applying dependency closure. An explicit deployment
value takes precedence over a saved Home value. Only `applyFeatureDependencies`
sets the optional `blockingDependencyId` on a `FeatureDecision`. It identifies
the dependency responsible for the disabled or unknown decision, so a client can
explain it. Feature admission still uses the canonical server enabled bit.

### UI discovery across reloads

In current 0.3 UI source, `apps/ui/sources/sync/api/capabilities/serverFeaturesClient.ts` owns
public feature discovery and its cache. The normal UI runtime retains successful public
observations in device-local storage, scoped to the Home and its URL. A reload restores the
last-known observation synchronously, with its
original freshness, so known gated destinations do not disappear while discovery refreshes.
Expired observations still use the incumbent refresh/deduplication path; a fresh answer replaces
them, including disabled bits. Canonical invalidation removes the retained observation. A cold
device or unreadable/mismatched stored entry has no inferred support.

When the health probe for an explicitly selected saved Home fails, that feature observation
settles. A person can retry it, and the normal connection lifecycle can request a new observation.
The last feature declaration received from the Home stays available for reload.

Authenticated descriptors, diagnostic endpoint probes, and demo/test priming are not persisted
by this path. This is cache custody, not another feature-decision owner or an availability gate.

## Restricted Machine choice (unreleased 0.3)

`machines.restrictedChoice` is a server-represented, fail-closed catalog feature
that depends on `machines`. Every Home of this version advertises it. A person
connected to an older Home doesn't get the choice.

The Home-scoped canonical feature decision controls the cloud default selector,
the sharing grant selector and Restricted for me. New Restricted grants and
`restrictSelf: true` requests also fail closed at the server API and Action grant
writer with `unsupported_operation` where the feature is disabled. Existing
Restricted grants, classes, labels and enforcement remain intact. Missing or
malformed support keeps the choice unavailable on older Homes. An existing
Restricted for me choice always retains its reason and control to return to Full,
including while the feature is disabled.

## Dependencies

- Dependencies are declared only in the protocol feature catalog.
- Enforce dependencies through `applyFeatureDependencies(...)`.
- Do not duplicate dependency logic at call sites.

### Account opt-outs and new work (0.3 development)

The Account preference registry (`actions/settings/featurePreferenceMutations.ts`)
owns one Settings toggle for each optional top-level surface. Browser, Search,
Discussions, Board, Following, Teams, local provider discovery, Devices,
Deployments, Bots and Subagents default on. Pets retains its existing
control and default. Children inherit their parent's decision through catalog
dependencies; consumers do not add child preferences.

`deployments` and `bots` are server-represented, fail-closed features. Current
Homes advertise both by default. Operators can opt out with
`HAPPIER_FEATURE_DEPLOYMENTS__ENABLED=0` or `HAPPIER_FEATURE_BOTS__ENABLED=0`,
or deny either id through `HAPPIER_BUILD_FEATURES_DENY`. Missing or malformed
bits from an older Home remain disabled.

An Account toggle controls presentation and admission of new work. It does not
cancel admitted work, delete records, or stop an executor. Deployment preparation,
publishing, linking and new execution consume the `deployments` decision. Bot
creation, template drafting, release, instantiation and update admission consume
`bots`. The Action family mapping lives in `actionRequiredServerFeature.ts` and
server admission uses `serverFeatureGate`. Reads, receipts, cancellation,
delete/unlink and teardown remain reachable. Existing Bots can be demoted or have
their pause changed with the expected Bot marker. Signed
continuations use their existing admitted execution authority rather than
re-evaluating the feature decision.

In 0.3 development, Runner activation creation consumes the runtime
`sessions.ephemeralRunner` decision, including its `sessions`, `machines` and
`sessions.drafts` dependencies. Reading or cancelling an existing activation
continues through the captured Account transport after the Home disables the
feature or one of its dependencies. The Home gates new activation creation;
existing activation operations retain authentication and activation ownership.

### Store publishing and My listings (0.3 development)

The built-in Happier Community catalogue reads the server configured as the
build's default Account Service. Unconfigured builds use `https://api.happier.dev`.
A Home that enables `communityIndex` adds its own Index as a second Store
source under the Home's name for the Accounts on that Home. It appears beside
the built-in catalogue and never replaces it. The same catalogue is listed once
when the Home is itself the default Account Service, or when a person already
added its address. People can turn the source off, and other Homes can add its
address in Store Sources. When either Index doesn't answer, its source is
unavailable and the other Store sources continue to load.

**My listings** uses the same publishing availability decision as **Publish
to Store**. It supports the current Home when `communityIndex` is enabled.
When the Home enables `happierCloud.publishToCommunity` and the client holds
a sign-in for the selected Account Service, it can also manage listings at
that service. Republishing from a source item uses the Index recorded when
that item was first published.

### Rich Markdown editor preference migration (0.3 development)

Rich Markdown editing is standard and enabled by default. Account Settings v9
retires the `files.markdownRichEditor:false` value seeded by earlier experimental
defaults, including 0.2 v8 settings. The Protocol settings migration owner
applies this transition only below v9, on reads and before current mutations.
Raw pending writes migrate the baseline before overlaying new choices.
The Features switch still writes an
explicit opt-out, which subsequent reads and schema upgrades preserve.

The 0.2 Features screen overwrites this preference when enabling Experiments,
including in a v9 document. Such a write cannot be distinguished from a deliberate
opt-out by the current reader; it requires a correction in that older writer.

### Attachment uploads (0.3 development)

Uploads are available by default in the app and embedded Sessions, without an
Experiments opt-in or Account feature preference. Retired local upload toggles no
longer affect availability. The canonical `attachments.uploads` server enabled bit
remains required: only `true` enables uploads; missing or malformed bits fail closed.
The Home defaults this bit on; operators can disable it with
`HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED=false`. Embedded surface capability
settings and Session/grant upload authority still narrow what a frame can do.

### Machine speech (0.3 development)

The CLI local policy for `voice.daemonInference` defaults to enabled. Operators
can opt out with `HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED=false` (or `0`).
Daemon bootstrap and Machine RPC registration both consume the canonical CLI
feature decision, including the catalog's `voice.agent` dependency and the Home's
Voice enabled bit. An unavailable or disabled dependency still closes the path.

Enabling the daemon policy creates the inference handle and registers its RPCs;
it does not download speech models, load a native model or spawn an inference
process. Model installation is explicit, and runtime loading remains demand-driven.
The Account-level **Voice agent** and **Machine speech** preferences are
standard and enabled by default in 0.3 development. Their switches remain in
Settings → Features, independent of Experiments, and stored explicit choices
are preserved. They do not determine the daemon's local policy. Effective use
still requires the catalog dependencies: Voice Agent requires Voice and Subagents
(`execution.runs`), and Machine speech requires Voice Agent. Subagents is standard
and enabled by default in 0.3 development (owner ruling 2026-11-05), independently
of Experiments. Its existing `featureToggles['execution.runs']` key preserves explicit
choices; an Account with no stored choice uses the enabled default. It is a
client-represented feature, so it has no server enabled bit or server default to
change. Voice remains server-represented: missing or malformed `voice.enabled`
bits still disable Voice Agent and Machine speech through catalog dependencies.

### Friends (0.3 development)

Friends is available without an Experiments opt-in or Account feature toggle.
The shared preference registry no longer authors or applies a Friends preference;
stored `social.friends` choices remain readable and have no availability effect.
The canonical `social.friends` server bit still governs availability: only an
explicit `true` enables it, and missing or malformed bits fail closed. Home
identity policy and Session sharing authority remain with their existing owners.

### Browser automation capability ids

`browser.automation` is the server-owned automation availability decision. The development
`browser.automation.injectedPage` and `browser.automation.eval` ids retain their catalog
dependencies and capability vocabulary, but do not introduce separate local environment
opt-ins. UI and CLI local policy no longer read the former injected-page/eval `__ENABLED`
variables. This does not add an eval implementation or bypass adapter support, the automation
decision, or action approval requirements.

In current development source, native agent navigation Actions consume the same
`browser.automation` decision through the shared Action-to-feature policy. A disabled or
unavailable decision returns typed Action unavailability; it does not remove the Action's
declared surface. Human manual browsing enters the same navigation Actions with trusted
`surface: 'ui'`, `authority: 'present_user'` context and does not require automation. The shared
Action-to-feature owner defaults missing context to the Agent automation floor; UI execution
supplies its admitted context. Explicit `browser.automation.*` Actions retain their gate even
for human callers. Takeover and hand back remain manual controls too. Keep the two capability tiers independent rather than making
`browser.sidecar` depend on `browser.automation`.

### External Sessions feature id

**External Sessions** is the product and UI name. Its deployed feature id remains exactly `sessions.direct`.

The feature catalog has no alias or canonicalization seam, so `sessions.external` is not a valid alias and must not be added as a second id. Doing so would create two independent gates for one capability. Use `sessions.direct` in feature decisions, local policy, test names, and dependency declarations; use External Sessions in user-facing copy.

The catalog entry is client-represented, has `defaultFailMode: 'fail_closed'`, and declares no dependencies. Consumers must resolve it through the canonical feature decision runtime rather than reading a server bit or inferring availability from an Agent registration.

Features that declare `sessions.direct` as a dependency, including the current Claude unified-terminal and Codex app-server feature rows, are disabled by `applyFeatureDependencies(...)` when External Sessions is disabled or unknown. Call sites must not reproduce or bypass that dependency closure.

### Compact Usage batch representation

`usage.compactBatch` is the default-on Home representation boundary for compact
Usage slices and grouped private-price operands, not an Account preference or
operator rollout switch. The existing `resolveServerUsageAnalyticsCapabilitiesFeature`
producer publishes its additive enabled bit through its existing registry entry;
the strict diagnostic `capabilities.usageAnalytics` object is unchanged.
The one Usage batch API owner reads the captured Home's existing feature discovery
and uses `readServerEnabledBit(..., 'usage.compactBatch') === true`. Missing,
disabled or unreadable support selects the exact incumbent request bytes without
retrying an HTTP400. An initial cold read joins that existing discovery attempt,
not a Usage-owned probe, cache, timer or retry. Remove the old-shape path when no
supported or development server lacks the bit. Both request shapes remain at the
same accounting owner during that transition.

### Paid plans feature id (0.3 development)

`plans` says a Home has plan limits or use to show. `plans.paid` is its child and says
the Home offers at least one plan with a positive price, or has a Polar product for monthly Team seats at a positive price. It is a
fact of that configuration, not an operator switch or an Account preference, so it has
no environment key of its own. `resolvePlansFeature` decides both bits from the one limit
table and the existing `HAPPIER_FEATURE_PLANS__ENABLED` opt-out; the catalog dependency
keeps `plans.paid` off whenever `plans` is off. A Home that only shows base limits (a
Self-Hosted server with a pin or retention limit) publishes `plans` on and `plans.paid`
off. Only an explicit true child bit enables paid Plans presentation.

Native startup skips Plan discovery when the Home explicitly reports no paid Plans
and Supporter is off. Older Homes with Plans enabled may omit the child bit and still
offer a Store product. The signed Account Plan remains the source of the Store
mapping used to attach the purchase observer.

The account Plans page uses the same decision to show paid offers. The Home console
offers Billing and Economics, and a person's Plan & usage on People,
only when the captured Home's `plans.paid` decision is enabled and the viewer can manage
Home settings. `homeConsoleDestinations.ts` owns that rule; the rail, the phone index,
People and the two pages consume it. The bit decides what the console offers. Each
billing and economics request is still authorized by the Home.

### Supporter payment prompt release timing (0.3 development)

The Home reads `HAPPIER_SUPPORTER_PAYMENT_PROMPT_ENABLED` at deployment to admit
the follow-up payment prompt after Star closes. Leave it unset for launch and
set it to `true` for the launch + 1 release. Manual Supporter offers, the Star ask,
and existing signed Account closes continue under their current feature policy.
The Home returns no payment prompt when the setting is unset, false, or invalid.

### Public Account profiles feature id

`account.publicProfiles` is server-represented, fail-closed and independent of
Friends. Its canonical server resolver defaults on; operators can opt out with
`HAPPIER_FEATURE_ACCOUNT_PUBLIC_PROFILES__ENABLED=0` through the normal live Home
configuration. This advertises delivery support, not consent: publishing still
requires an explicit reviewed Account disclosure and configured public ingress
and report contact. Owner reads, pause and unpublish remain reachable when the
feature is disabled. A client without a valid enabled bit refuses publication.

### Session Agent switching feature id

`sessions.agentSwitching` gates continuing one Session with another Agent (`agent-transition.md`).
It is server-represented, `defaultFailMode: 'fail_closed'`, and depends on `sessions`.

Its server value is produced by `resolveSessionAgentSwitchingFeature`
(`apps/server/sources/app/features/sessionAgentSwitchingFeature.ts`), registered in
`apps/server/sources/app/features/catalog/serverFeatureRegistry.ts`, reading
`parseBooleanEnv(env[FEATURE_ENV_KEYS.sessionsAgentSwitchingEnabled], true)`. It is therefore
**enabled by default**, with `HAPPIER_FEATURE_SESSIONS_AGENT_SWITCHING__ENABLED` as an operator
opt-out. The registry is resolved at process start, so changing it needs a server restart.

Default-on and `fail_closed` are orthogonal and both correct: a server that answers advertises
`true`, while a missing or malformed bit resolves to the client's disabled default.

In 0.3 development, Account section operations share the incumbent `sessions`
availability boundary. The retained `sessions.folders` reply bit mirrors that
final availability for older clients; it has no independent operator setting,
local opt-in or feature decision. New section consumers use `sessions` directly.

### Session Code Mode feature id

`sessions.codeMode` advertises Code Mode and on-demand MCP delivery in 0.3 development.
It is server-represented, fails closed, and depends on `sessions`. Current Homes enable
it by default. Set `HAPPIER_FEATURE_SESSIONS_CODE_MODE__ENABLED=0` to disable it.
Clients treat missing or malformed values as disabled.

### Workflows feature id

`workflows` is the single availability decision for Workflow definitions, new Runs, and
discovery in Action/MCP surfaces. It is server-represented and fail-closed.
The released `automations` id is a compatibility alias resolved to `workflows` by the Protocol
feature owner, not a second gate or dependency. Dependencies are enforced centrally.

`resolveWorkflowsFeature`, registered in the one `serverFeatureRegistry`, reads
`HAPPIER_FEATURE_WORKFLOWS__ENABLED` and defaults on after the approved integrated activation.
The released `HAPPIER_FEATURE_AUTOMATIONS__ENABLED` variable is a fallback alias; an explicit
canonical variable takes precedence. Current servers publish the legacy `features.automations.enabled`
bit from the same final decision, including build-policy denial, for supported older clients.
This default means a current Home explicitly advertises support; it does not make absence truthy.
Current clients and daemons require an explicit `true` for new Workflows work. In the App,
an explicit `false` means the Home has switched Workflows off. A missing or malformed bit
leaves Workflows unavailable. Older clients drop the additive unknown field and retain
their representable one-shot Automation behavior.

Workflow definition and trigger configuration routes use `createServerFeatureGatedRouteApp`
with `workflows`. Run admission checks the same Home decision for both direct and automatic Runs,
after resolving an exact replay. Server operations on an existing Run, including claim, reclaim,
worker assignment catch-up, lease renewal, progress, result, reads and Stop, use their
existing Account or claim authorization. The Inbox still lists admitted Runs that need an
answer when the Home switches Workflows off. Runtime
registration, UI routes, and Action/MCP availability consume the same catalog decision through
their existing feature-policy owners. A legacy-only response is not proof of Workflow support,
and capabilities, Action presence, route probing, or local environment checks must not replace the
canonical decision. The gate controls availability only; existing authorization, Account mode,
machine assignment, definition validation, runtime currentness, and permission checks still apply.

When a Home explicitly advertises Workflows as off, the App can still open an addressed Run.
The person's existing Run access governs reading its result, answering a waiting step, and stopping
the Run. Discovery, authoring, and starting Runs still require Workflows to be enabled.

Workflow Actions keep a failed feature observation distinct from unreadable saved content.
A transient failed or missing live observation refuses execution with `storage_unavailable`.
In 0.3 development, the CLI's Workflow Action cause identifies `workflow.feature.availability`
and carries the observation reason and HTTP status, when available. Permanent probe refusals and
settled disabled/unsupported decisions still fail closed without a storage-retry claim.
An explicit Home switch refusal reaches Workflow Actions and Agent tools as `feature_disabled`.
Automatic occurrences retain that reason when the Home refuses a new Run.

`workflows.hostedEscrow` (depends on `workflows`) says whether this Home can hold an encrypted
Workflow for an Account while its computers are offline. `resolveWorkflowsFeature` publishes it on
only while `HAPPIER_SERVER_STORAGE_KEYRING` is configured, the same keyring `initEncrypt` seals with.
The trigger custody row offers "Held by this Home" only while it is on and otherwise says the Home
cannot hold the Workflow; the save refuses before reading the Account's opt-in. The server keeps its
own check at the point of effect: a hosted arm on a Home with no active sealing key refuses with
`automation_hosted_escrow_not_supported` before any database read.
Currentness HTTP failures likewise retain their host-local cause for the
Workflow failure classifier; invalid content and unavailable encryption material remain separate.

The UI lists one Workflows preference. Its released `featureToggles.automations` storage key remains
the one read/write location, so an older client's preference change is not shadowed by a second
stored flag. Action and build-policy inputs accepting `automations` delegate to the same owner.
Missing or malformed canonical enabled bits never fall back to the legacy bit on current clients.

A current client hides Workflows for a 0.2 Home advertising only `automations`:
0.3 Workflow surfaces require `/v3/automations*`, while the released 0.2 Home
serves `/v2/automations*`. The released alias preserves older inputs and clients;
it does not establish support for the new client's API.

### Connected Services pool quota-limit selection

`connectedServices.poolQuotaLimitSelection` gates authoring and projection of the optional
`quotaLimitSelection` pool policy. It depends on both `connectedServices.accountFallback` and
`connectedServices.quotas`. Servers preserve a stored selection while the feature is disabled,
but omit it from group responses and reject attempts to author it; clients therefore cannot
mistake a strict older reader for support. Absence and `{ mode: 'all', providerLimitIds: [] }`
both keep the predecessor behavior of using every provider-reported allowance.

Provider plugins remain the sole owners of allowance identity and model applicability. The pool
stores only stable `providerLimitId` values already present in quota snapshots. A selected id that
is temporarily unreported remains selected and produces unknown quota evidence rather than
silently falling back to all limits.

The gate is **enforced at the server boundary**, not only in the UI. The cutover route
(`registerSessionAgentTransitionRoute`) carries
`createServerFeatureGatePreHandler('sessions.agentSwitching')`, so a server with the opt-out set
answers `404 { error: 'not_found' }` and the lifecycle mutation never runs — a hidden surface is not
a gate. That route is the only place the switch becomes durable, so one gate at that choke point
refuses the operation for every caller, UI or not.

### Teams feature id

The development-only Teams implementation uses the single server-represented `teams`
feature id. `resolveTeamsFeature`, registered in `serverFeatureRegistry.ts`, enables it by
default; operators can opt out with `HAPPIER_FEATURE_TEAMS__ENABLED=0`, and the existing
build policy can deny it. An absent payload field defaults to disabled, so older Homes do
not advertise Teams support.

Team domain routes must use `createServerFeatureGatedRouteApp`. The bit controls availability;
current Home and Team capabilities still authorize each operation. Home Account lifecycle,
Home roles, owner protection, and Home Administration remain core behavior and do not use
a separate `home.governance` gate.

Private Account-owned Saved Secret resources are also core Account behavior in current
0.3 development source: their resource routes and Actions do not require `teams`.
An operation's actual Team or Group audience still requires the existing Team feature
decision and current Team authentication qualification at the resource service.

Credential sharing uses the child gate `teams.credentialResources`, which depends on
`teams` in the canonical catalog. Its server resolver enables it by default, with
`HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED=0` as the operator opt-out. A
missing child bit is still disabled on the client, so a current client degrades against
an older Home. The bit does not establish resource entitlement or source readiness.

External API access uses the narrower
`teams.credentialResources.externalApi` gate and depends on
`teams.credentialResources`. It is likewise on by default with
`HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES_EXTERNAL_API__ENABLED=0` as the operator
opt-out, and the dependency resolver keeps it disabled unless the parent
credential-resource vertical is enabled. This bit controls route availability only;
current resource, membership, key, policy, limit, and broker admission remain mandatory
for every request.

### Session collaboration feature ids

Account, Team, and Group Session grants, responsibility, primary-Team context,
and atomic initial access are Session sharing. They are served wherever the
exact Home's `sharing.session` decision is enabled; there is no separate
collaboration bit. The former server-only `sessions.collaboration` bit and its
`HAPPIER_FEATURE_SESSIONS_COLLABORATION__ENABLED` switch were retired on
2026-09-24: the bit had no user-facing toggle and existed only as the
current-component boundary, which the one-way 0.3 upgrade (every component
updates together) removed. The environment variable is no longer read.

The grant and responsibility routes are mounted through
`createServerFeatureGatedRouteApp(app, "sharing.session")`; the server's
collective-access evaluator, filtered-listing audience query and atomic
initial-access admission read the same decision through
`isSessionCollaborationEnabled()` in `session/access/sessionAccess.ts`. UI hosts
consume it through `useSessionCollaborationAvailability`, whose two states are
`available` and `unavailable`, and the CLI through `resolveCliFeatureDecision`
on `sharing.session`. There is no direct-only mode and no legacy direct-share
adapter. Direct Account shares created by 0.2 stay effective and readable
whatever this decision says; disabling Session sharing withholds collective
Team/Group sources and the access routes, it never deletes grants.

When the decision is off, every refusal names that cause with the one
protocol code `session_access_sharing_unavailable`
(`SessionAccessErrorCodeV1`): the atomic create answers `409` with it, the CLI
preflight throws the same answer before POST, a daemon-spawned creation carries
it to the Action as the `session_creation_access_refused` terminal detail, and
the UI maps the gated routes' `404 not_found` and its own `unavailable`
decision to it. It is never reported as `update_required`, and its copy never
asks the person to update the Home.

Human Session presence is not governed by this decision. It is an
independently negotiated socket protocol over an already readable Session.
Session-to-Session Follow remains under the separate `sessions.following` owner
and runtime capability; neither feature bit is a substitute for current access
admission.

### Session Follow feature id

`sessions.following` is the one boundary for durable per-Account Follow of an
accessible Session, its notification and Voice preferences, and the four
relationship default rules (`assigned`, `direct`, `team`, `group`). It is
server-represented, `defaultFailMode: 'fail_closed'`, and depends only on
`sessions` in the Protocol catalog — not on `sharing.session`, because
following a Session you can already read is not a Team capability.

`resolveSessionFollowingFeature`, registered in the one `serverFeatureRegistry`,
reads `HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED` and defaults on, with `=0` as
the operator opt-out. The Follow and Follow-source routes mount through
`createServerFeatureGatedRouteApp`, and the in-process consumers read the same
decision through `isServerFeatureEnabledForRequest`: automatic follow on a new
relationship, the `following` listing scope, the socket Follow handlers, push
routing, and the Account remote-alert policy. None of them reconstructs the
decision locally, and none of them is a second place where following can be
turned off.

The bit governs the Follow *relation*, not read state. Durable viewer read state
is `AccountSessionReadState`, owned by
`apps/server/sources/app/session/personal/readState.ts` and reachable for any
Account holding `readTranscript`; see
[session-collaboration.md](session-collaboration.md).

### Autonomous exchange accepted-start contract (0.3 development)

`sessions.autonomousExchange` is the server-represented, default-on Home
capability for an exact host-stamped starting input on a Session Turn. It is
fail-closed and depends on `sessions`. A current Home advertises it through
`resolveSessionAutonomousExchangeFeature`; an older Home omits the bit. The
current CLI only sends `startingInputId` when
`readServerEnabledBit(features, 'sessions.autonomousExchange') === true`.
Missing or malformed support holds a countable autonomous input before a
provider effect; it does not change ordinary human Turn begin.

This bit is a wire-contract boundary, not a second check-in policy. The
original accepted input and its Account setting remain the canonical exchange
owner, and the exact accepted input/Turn-start join determines whether a new
turn is counted. The bit alone grants neither Session access nor permission to
act for another Account.

### Filtered Session listing feature id

`sessions.filteredListing` is the Home capability for structurally filtered
Session listing before Home-local pagination — the scope, Team, Group, tag and
attention query the flat released listing cannot express. It is
server-represented, `defaultFailMode: 'fail_closed'`, and depends only on
`sessions`.

`resolveSessionFilteredListingFeature` reads
`HAPPIER_FEATURE_SESSIONS_FILTERED_LISTING__ENABLED` and defaults on, with `=0`
as the operator opt-out. The query route mounts behind
`createServerFeatureGatePreHandler`. Because the bit is fail-closed on the
client, a current client facing an older Home falls back to the released flat
listing rather than probing the query route by failure. Disabling it narrows
which listings a Home can answer; it does not change access, and it is not a
place to hide Team Sessions from a member who may read them.

### Session Conversations feature id

`sessions.conversations` gates the Session-owned human Conversation routes and mounted
Collaboration surface. It is server-represented, fail-closed, and depends exactly on
`sessions` and `sharing.session`; the dependency is declared in the Protocol catalog and applied
by `applyFeatureDependencies(...)`.

Its server value is produced by `resolveSessionConversationsFeature`, registered in the one
`serverFeatureRegistry`, from `HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED`. The resolver
defaults on, with `=0` as the operator opt-out, and still resolves false when Session
sharing is absent, disabled, or malformed. The nested Discussion routes use
`createServerFeatureGatedRouteApp`, while the UI consumes the same published decision through
`useFeatureEnabled`; neither side reconstructs the dependency locally.

The bit is a Home capability boundary, not a rollout stage. Disabling it is not permission to
delete Conversation functionality or split it into smaller feature bits.

### Session Board feature id

`sessions.board` is the single development-only availability decision for the shared Session
Board, its exact `surface` System Record reads, the atomic Board mutation route, Board Actions,
and every client entry point. It is server-represented, `defaultFailMode: 'fail_closed'`, and
depends only on `sessions` in the Protocol catalog.

`resolveSessionBoardFeature`, registered in the one `serverFeatureRegistry`, reads
`HAPPIER_FEATURE_SESSIONS_BOARD__ENABLED` and also consumes the existing Session System Records
v1 activation fact. The environment value defaults on, with `=0` as the operator opt-out, so the
Home publishes `true` once its System Records contract is active and `false` before that. A
missing or malformed payload bit is disabled on clients, so a current client degrades against an
older Home. The persistence-contract fact — not a rollout stage — is what holds the bit closed.

The Board aggregate route and exact host `surface` reads enforce this decision before mutation or
disclosure. Generic System Record writes cannot mutate the typed-only Board kinds. UI, CLI, and
Agent/native-tool consumers resolve the same decision for the exact Session Home; they do not use
the selected Home, capabilities, plugin presence, renderer availability, or route probing as a
substitute. The bit controls availability only. Current `readTranscript` and
`editSessionRecords` capabilities, storage mode, Action policy, installed-plugin currentness, and
renderer admission remain separate decisions at their existing owners.

Hosted HTML and installed Session-targeted `widget` content do not add feature bits. They are source/runtime
availability within an enabled Board. Unsupported renderers and unavailable plugins preserve the
shared item and show a recoverable unavailable state.

### Temporary computer feature id

`sessions.ephemeralRunner` is the single development-only gate for the Temporary computer
creator flow and the Happier Runner activation route family. It is server-represented,
fail-closed, and depends on `sessions`, `machines`, and `sessions.drafts` in the Protocol
catalog. The dependency resolver therefore keeps it unavailable when ordinary Sessions,
Machine identity, or the synchronized waiting-draft owner is unavailable; routes and clients
must not reconstruct that dependency locally.

`resolveSessionEphemeralRunnerFeature`, registered in the one `serverFeatureRegistry`, reads
`HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED`. The resolver defaults on, with `=0` as the
operator opt-out. Missing or malformed payload bits are still disabled on clients, so a current
client hides Temporary computer against an older Home and ordinary Session creation remains
usable.

The bit gates route availability only. It does not prove that a signed Runner artifact exists,
that the selected Agent and trusted external plugin generation can run on the target, that an
exact broker Machine is ready, or that the creator and restricted runtime are authorized.
Those decisions remain with their existing publication, Agent/plugin, broker, authentication,
and Session-access owners, and each of them refuses on its own terms. The bit is a Home
capability boundary, not a rollout stage, and it is not permission to remove Runner capabilities
or split them into mechanism-level flags.

In 0.3 development, Runner package discovery uses the shared release-runtime GitHub
reader and the binary self-update credential precedence (`HAPPIER_GITHUB_TOKEN`,
then `GITHUB_TOKEN`). The Home selects `HAPPIER_PUBLIC_RELEASE_CHANNEL` (stable by
default) and `HAPPIER_GITHUB_REPO` (`happier-dev/happier` by default). A missing
release is an empty package list; failed discovery retains a typed publication
cause, including GitHub's rate-limit reset time, rather than implying that no
package was published. These reads acquire public release metadata only; they do
not depend on an online Machine or Account encryption material.

### Machine Pools feature id

The 0.3 development implementation uses the single server-represented
`machines.pools` feature id for personal Pool administration and resolution. It is
`defaultFailMode: 'fail_closed'`, enabled by default, with
`HAPPIER_FEATURE_MACHINES_POOLS__ENABLED` as the operator opt-out. Its only declared
dependency is `machines`, the Machine control-plane parent; there is no Teams
dependency, and dependency evaluation stays with the shared catalog owner rather
than a Pool-local check. Missing or malformed payload bits are disabled, so clients
do not expose or call Pool operations against an older Home.

The server gate covers all six `/v1/machines/pools/*` routes through the shared
`createServerFeatureGatePreHandler` owner, ahead of the route body and before any
Pool data is read. A disabled feature answers `404 { "error": "not_found" }`, the
default refusal envelope, rather than a Pool-specific disabled code. Current Account
and Machine ownership checks remain separate authorization decisions; the feature bit
never grants access. Exact Machine selection, existing session creation, picker
consolidation, and socket identity extraction are existing behavior and stay ungated.
Once a Pool resolves, the normal exact-target path is used without consulting this
feature again.

`resolveMachinePoolsFeature` is the only server producer, and it publishes a feature
bit only. The family adds no `capabilities` leaf, and consistent with the general
rule above, nothing in `capabilities` may be read as a Pool gate: only
`readServerEnabledBit(payload, 'machines.pools') === true` enables the family.

The decision is Home-specific. In a multi-Home client, one Home may expose Pool
administration and selection while another does not. Definitions never migrate or
merge across Homes, and an unsupported Home still contributes its ordinary exact
Machines. A missing bit, failed feature read, or signed-out Home must not be treated
as an empty-but-current Pool list or a zero-connected observation; clients may keep
cached rows only as unavailable context until the canonical projection refreshes.

This gate enables personal Pool administration and the Pool choices in New Session
and credential-resource editing. The credential-resource routes remain independently
gated by `teams.credentialResources`; neither bit grants Team, resource, source, or
Machine authority.

Current development source supports Pool-backed broker placement. The source-owning
daemon answers a current-only, content-free eligibility request for each generically
available candidate, the Home applies the one Pool selector, and the existing broker
path receives one exact Machine. That Machine stays pinned for the broker lifetime;
reconnect and signed-authority renewal revalidate the resource, source, request
policy, Machine, endpoint and usage admission without reranking the Pool. Resource
readers who are not the source owner never receive the personal Pool identity or
roster. Exact-Machine brokerage is unchanged and does not depend on this feature.

Advanced capacity admission, sharing, automatic failover, and Team-owned Pools remain
deferred product extensions, not additional hidden feature bits and not removed
requirements.

### Search feature id

`search` gates Personal Home plaintext transcript search: the Home derived-index lifecycle and its
authenticated query route. It is server-represented, `defaultFailMode: 'fail_closed'`, and declares
no dependencies — in particular it does **not** depend on `memory.search`, which gates only
daemon-local memory indexing/search and its settings surfaces.

Its server value is produced by `resolveSearchFeature`
(`apps/server/sources/app/features/searchFeature.ts`), registered in `serverFeatureRegistry.ts`,
reading `parseBooleanEnv(env[FEATURE_ENV_KEYS.searchEnabled], true)`. It is therefore **enabled by
default**, with `HAPPIER_FEATURE_SEARCH__ENABLED` as the operator opt-out, in the same default-on +
`fail_closed` shape as `sessions.agentSwitching`.

Admission is a lifecycle decision, not only a route check: `resolveHomeSearchRuntimeConfig`
(`apps/server/sources/app/search/homeSearchCapability.ts`) returns `null` when the feature is off,
so no derived index is opened, no reconciliation runs, `registerHomeSearchRoutes` is never called,
and `/v1/features` omits `capabilities.homeSearch` entirely. There is no `feature_disabled`
capability reason.

`capabilities.homeSearch` is diagnostic only — readiness, `indexing`, and `index_unavailable`. It
never authorizes the route or the client provider decision: the UI requires the `search` bit **and**
a ready capability before choosing the Home provider (`useMemorySearchProvider`). The universal
search shell itself is ungated; only the Home transcript section depends on this feature.

### Native email/password deployment keys

`HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED` and
`HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED` are **not** a published feature id:
there is no `auth.login.emailPassword` capability and nothing in the catalog represents them.
They are deployment configuration read once by `readAuthEmailPasswordFeatureEnv`
(`apps/server/sources/app/features/catalog/readFeatureEnv.ts`) and consumed only by the
`email_password` module of the effective authentication-method decision.

Both **default to `true`**, with each key as the operator opt-out. What actually decides the
method is the persisted Home governance policy (`enabledMethodIds`, the administrator setting;
in both directions where the deployment leaves the key unset, while an explicitly set key is a
lock the policy cannot override — `homeAuthenticationPolicyEnv.ts`, Home owner console plan §3.4),
and self-service provisioning additionally requires transactional-mail readiness — the effective
decision owner folds both in and answers `method_not_enabled`, `provisioning_not_enabled` or
`email_delivery_unavailable` accordingly. A deployment-only default of `false` would be a second
decision-maker for a fact the policy owner already holds, and a staging device of exactly the kind
the rule above retires.

The static `/v1/features` auth projection now publishes `email_password` through
the same effective-method decision as the contextual `POST /v1/auth/entry`
projection. The former omission existed only for the superseded released-0.2
mixed-cohort transition; 0.3 components update together under the approved
one-way upgrade and classify the native method directly rather than as an OAuth
provider. This is a projection contract, not an independent feature gate.

### Provider feature dependencies

The first-class model-provider program uses these canonical ids:

- `providers` — Provider settings, registry projection, connection resolution, and Provider UI/CLI surfaces;
- `providers.localDiscovery` — local process/listener candidate discovery; depends on `providers` and `localServices.inventory`;
- `providers.localModelManagement` — local model load/unload management; depends on `providers`.

`localServices.managed` gates only the Local Services product and UI surfaces for managed launch, naming, health, and lifecycle. It is not a Provider gate and must not guard or alias the public managed-Provider runtime (`/managed-services`, SVC09), whose admission stays under the Provider feature boundary. Provider discovery never implies process ownership or permission to manage an adopted process.

Provider gates are enforced before reading Provider settings, resolving Saved Secrets, probing the network, or starting processes. Missing gates and unmet dependencies fail closed; callers must not reconstruct these dependencies from capabilities or process state.

## Build policy

Global allow/deny policy lives in protocol:

- `packages/protocol/src/features/buildPolicy.ts`
- `packages/protocol/src/features/embeddedFeaturePolicy.ts`

Inputs come from:

- `HAPPIER_BUILD_FEATURES_ALLOW`
- `HAPPIER_BUILD_FEATURES_DENY`
- `HAPPIER_FEATURE_POLICY_ENV`
- `HAPPIER_EMBEDDED_POLICY_ENV`

Server assembly of `/v1/features` applies build-policy denies centrally in `apps/server/sources/app/features/catalog/resolveServerFeaturePayload.ts`. Route handlers must not re-evaluate build policy ad hoc.

## Default enablement for experimental UI toggles

For features intended to be user-opt-in via UI Experimental Features toggles:

- Server-represented gates should generally default to allow so the UI can display the toggle.
- Client/UI policy should default to disabled so users explicitly opt in.
- Prefer build-policy denies for builds where a feature must be removed or hard-disabled.
- Security/compliance-sensitive features may default fail-closed on the server; document and test that exception.

## Server rules

- A server-represented gate needs a **resolver registered in `serverFeatureRegistry.ts`**, not only a
  catalog entry. Without one, nothing ever writes `features.<id>.enabled`, so
  `readServerEnabledBit(...)` returns the schema default in every deployment, permanently, and the
  feature is dark everywhere while its client half looks complete. This shipped once
  (`sessions.agentSwitching`). When a gated surface never appears, check the producer before the
  consumer.
- `/v1/features` assembly is centralized in `resolveServerFeaturePayload.ts`.
- Route gating should use `apps/server/sources/app/features/catalog/serverFeatureGate.ts`:
  - `createServerFeatureGatePreHandler(featureId)`
  - `createServerFeatureGatedRouteApp(app, featureId)`
- Do not add per-route env-only bypasses for server-represented features.

## CLI rules

- Resolve feature decisions through `apps/cli/src/features/featureDecisionService.ts` and owned helpers; in 0.3 development, an explicit environment takes priority, otherwise policy uses the current hosted Session environment and falls back to the physical process environment outside a Session.
- CLI local policy belongs in `apps/cli/src/features/featureLocalPolicy.ts`.
- For server-represented features, no server snapshot is fail-closed/unknown.

## UI rules

- Resolve feature decisions through `apps/ui/sources/sync/domains/features/featureDecisionRuntime.ts`.
- Rare direct server-bit reads must use `readServerEnabledBit(snapshot.features, featureId) === true`.
- Prefer `FeatureDecision.state` over raw booleans.
- In 0.3 development, `serverFeaturesClient.ts` owns one active snapshot per Home: signed-in reads use `/v1/features/authenticated`, signed-out reads use `/v1/features`. Authentication replaces the public view, and credential changes retire the previous view. Full authenticated descriptors stay in memory; only public discovery snapshots enter device-local persistence.
- UI design/copy for feature-gated surfaces still follows UI token, text-scaling, and translation rules in `apps/ui/AGENTS.md`.

### Voice settings access (0.3 development)

The Voice hub and Dictation page remain independently accessible. Conversations
consumes the existing `voice` decision from the settings page catalog; rail/search
discovery and settings Actions use that same page decision. Its Expo Router
`WorkspaceRouteBody` wraps the screen in `SettingsPageFeatureGate`, which reads
`readSettingsPageGate` and the shared `resolveSettingsPageGateUnavailableReason`
before mounting it. Disabled direct links show the existing unavailable surface
with navigation back to the hub, rather than probing a provider or acquiring a
microphone. Missing or malformed enabled facts cannot admit the screen.

This aligns consumers of an existing gate. It adds no Voice-experience rollout bit,
and turning conversations Off does not disable the independent Dictation input.

## Feature-scoped tests

Feature-scoped tests include `.feat.<featureId>.` in the filename, for example:

```text
something.feat.connectedServices.quotas.slow.e2e.test.ts
```

Vitest excludes denied feature tests using `scripts/testing/featureTestGating.ts` with dependency closure. Use `HAPPIER_TEST_FEATURES_DENY` in addition to `HAPPIER_BUILD_FEATURES_DENY` when a feature's tests must be disabled in CI without changing embedded policy.
