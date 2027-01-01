# Compatibility and version skew

This document defines when Happier preserves old behavior across UI, CLI, daemon, server, installers, and persisted state. The goal is safe upgrades and mixed-version operation without turning undeployed implementation history into permanent compatibility debt.

## Trigger

Apply this policy when a change affects a cross-component wire shape or semantic, persisted/session/settings data, schema or migration, feature/capability negotiation, installer or service state, upgrade/coexistence, or rollback. Routine internal refactors that leave these seams unchanged do not need a compatibility matrix or shim.

## Baseline classes

### Hard released obligations

- Active stable and preview releases count because both can exist on user machines or deployed infrastructure.
- Resolve each component independently. UI, CLI/daemon, server, desktop/mobile, and stack tags may point to different commits.
- Discover the current channel through rolling tags such as `cli-preview`, then record the immutable component version tag, commit, and relevant artifact/deploy evidence used by the check.
- Older releases count only when explicitly supported by policy or task scope; tag existence alone does not imply indefinite support.

### Non-obligations

- `dev`/`*-dev.*` builds, untagged commits, abandoned experiments, and undeployed internal module paths are not lasting compatibility contracts.
- Do not keep aliases or adapters solely for an atomic internal rename/move whose old path never shipped.
- Repository-specific predecessor rules may add a prospective baseline, but they do not convert every historical intermediate implementation into permanent support.

## Map the seam

For the changed concept, identify:

- the canonical domain owner;
- every producer, consumer, reader, writer, serializer, parser, and persisted artifact;
- the old/new component versions that can actually meet during rollout or rollback;
- the wire, semantic, persistence, and operational expectations at that seam;
- any existing split-brain, duplicate decision path, fallback, or compatibility adapter in the touched corridor.

An existing same-concept split-brain in the touched corridor must be consolidated at the canonical owner. A compatibility adapter may translate released shapes, but it must not independently decide domain behavior.

### Delegated conversational answers (0.2 development)

The UI sends a live conversational question answer from an edit-only share
through `session.userQuestion.answer.v1` when the session advertises support.
The relay checks message access. The CLI's existing permission-response router
validates the structured answer and the live request owner limits the operation
to conversational questions. Claude terminal trust, tool approvals, and other
terminal dialogs still require the permission-approval grant.

Owners and approvers retain the released answer routes. Older UIs and CLIs
retain their original controls. A relay without the new forwarding method
reports it as unavailable. The UI preserves the selected answers and never
falls back to the approval route for an edit-only share.

## Direction and rollout

### Self-hosted independent upgrades

Self-hosted operators can upgrade clients, daemons, relays, and persisted
state independently. Release evidence therefore covers the reachable
directions rather than imposing a fleet wait or a global cutover:

- current clients, CLI, and daemon against a supported older stable relay;
- bounded supported older client/daemon core flows against the current relay;
- persisted state from an older writer into current readers; and
- current writes into older readers only when supported rollback or
  coexistence makes that direction reachable.

The last direction is conditional, not an excuse to add dual writers or a
permanent fallback. The release agent derives the affected, reachable
directions from the actual diff and supported released baselines. Scripts prove
only named behaviors against exact artifacts; they do not issue a general
compatibility verdict. The named Docker relay-upgrade scenario is selected
automatically only when the release changes the server and a supported
published relay predecessor exists. Installer and broader Docker validation
remain risk-selected; deep certification owns cross-OS, provider, mobile, and
comprehensive review.
Product seams still own the actual compatibility implementation.

In 0.2 development, the CLI keeps recovered transcript history in its durable
session outbox while connected to `server-v0.2.1`. That relay's message event has
no fields for the original timestamps or history provenance. Live messages still
use the released event. After the CLI reconnects to a relay with transcript
observations, it delivers the queued history with its original metadata. The
runtime outbox stores these rows under `session-mutations/recovered-history/`
regardless of the current relay version. CLI v0.2.27 reads the original session
journal filename during rollback, so ordinary pending mutations remain available
and recovered transcript rows are held for the next upgrade. If the newer CLI
finds history in the original file, it moves that history before trying to send
it. The outbox restores the recorded queue order when it loads both files.
Live transcript observations use the same released journal key and preserve the
exact provider identifiers in the message payload. Ready notices keep the
existing session event representation when delivered through the journal.

A current CLI can include the exact Pending identities it holds in its existing
provider claim. An identity with live provider acceptance lets the current
publisher request the next eligible explicit action while the earlier settlement
waits in the session outbox. The relay replies with status for the requested
identities. Earlier relays ignore these optional request fields and keep their
usual rejoin behavior. Earlier clients omit them and receive the same claim
behavior they used before. Inherited claims still use the existing recovery path.

- New readers accept supported old shapes; new writes use the canonical current shape.
- Old readers need to accept new writes only when coexistence, independent component rollout, or rollback makes that direction reachable.
- New clients talking to old servers must capability-negotiate or degrade safely instead of assuming the new contract.
- Old clients talking to new servers retain released behavior for ordinary compatible changes and for every operation the new server can still execute safely. A major incompatible server change may require a newer client for the affected operation, but that support boundary is an explicit developer/product decision—not an agent-selected default.
- Persisted-state changes consider both old-writer → new-reader and, when rollback/coexistence is supported, new-writer → old-reader.
- Prefer operation-scoped graceful degradation over connection-wide rejection: admit the old client, keep unaffected reads and writes available, and return a typed upgrade requirement only when the requested operation cannot be performed safely. Reject the whole connection only when no authenticated operation can be made safe.
- For an incompatible transition, prefer prepare/expand → activate/migrate → contract when mixed-version coexistence or rollback is an approved requirement. Do not assume that old clients must read new writes merely because the server is self-hosted.

Before adding dual writers, parallel persisted formats, rollout modes, operator flags, socket-drain protocols, or a mandatory client floor, compare their lifetime cost with the actual user behavior required. If preserving old-client/new-server behavior for a major change would require substantial machinery, stop and obtain an explicit developer/product decision among: operation-scoped degradation, a documented client update requirement, or the heavier compatibility transition. An agent must not silently choose either forced upgrades or heavy compatibility machinery. This exception is for genuinely incompatible, high-cost transitions; routine server changes must remain compatible and must not manufacture client-update requirements.

### Connected-service reader support in 0.2 development

The Antigravity integration extends a released closed service enum. UI/server
0.2.15 (`88d45f33`) and CLI 0.2.14 (`df8241c8`) supplied the original failing
reader contracts; current UI 0.2.16, server 0.2.16 and CLI 0.2.15 stable/preview
releases are independently resolved at `22ac8263`. Their release records and
binary metadata establish the published component basis; they do not attest a
particular deployment.

`packages/protocol/src/connect/connectedServiceReaderSupport.ts` owns the
recognized-service policy. Authenticated HTTP requests advertise reader support
with the `happierConnectedServices` query, and sockets use `connectedServiceIds`
in their auth payload. Missing or malformed declarations retain the released
service set. This avoids adding a cross-origin request header that old relays
cannot accept.

Outward profile projection filters profiles/groups and credential revisions
together. Session-detail/list/turn and socket projections omit unsupported
optional service/quota references from runtime issues while retaining generic
failure, retry/reset and status facts. Stored identity is unchanged. Encrypted
transcript records and recovery metadata retain their existing per-record
degradation on older clients; the server cannot rewrite encrypted content.

A session notice can carry an action as the `actionV1` sidecar on the passthrough
`type:'message'` agent-event arm (`SessionEventActionV1Schema`). The `open_url`
kind has the same shape as a runtime issue's `usageLimit.action`
(`SessionOpenUrlActionV1Schema`); writers also end the prose with the URL, so
older clients still show the link as text. The `continue_with_history` kind (a
failed resume whose native conversation is gone) carries no payload; the prose
states the failure, and the client starts the existing Replay fork from the
latest message. Clients read the sidecar only through `readSessionEventActionV1`,
which accepts http(s) links and returns `null` for an unknown kind, so a released
client that predates a kind renders the notice as plain prose. The sidecar field
stays `unknown` in the transcript schema, so no kind can invalidate a row.

New-service authoring requires the server's typed `supportedServiceIds` operation
declaration. Clients keep recognized IDs when a newer relay advertises unfamiliar
string IDs in the same list. Missing or malformed lists fall back to released
services. Session launch separately requires the selected daemon's real
materialization support. Current clients reject unsupported operations before
effects, preserving existing services. Deploy server admission/projections before enabling
new-service authoring; this is an operation-scoped transition, not a fleet-wide
upgrade requirement.

The settings owner in `account/settings/connectedServicesSettings.ts` splits
saved defaults into disjoint service subsets: released services remain in
`connectedServicesDefaultAuthByAgentIdV1`; additional services use
`connectedServicesAdditionalDefaultAuthByAgentIdV1`. One reader/writer presents
the combined defaults. New bindings must not be inserted into the released map,
whose old parser would discard unrelated defaults too. Historical UI
read/edit/write retention is a required validation gate. An older local CLI
cannot honor the additional service default and needs an upgrade for that
operation.
Fetched settings that reject the canonical schema refuse launch defaulting;
they do not fall back to cached or native authentication. Ordinary network
failures retain the existing account-settings cache policy.

Remove these outward/default-carrier adapters when the supported closed-enum
readers retire, consolidating at their existing owners. The undeployed 0.3 line
uses qualified account services and its existing one-way upgrade boundary;
0.2-created Antigravity data still needs its storage-ingress mapping there.

### Pool application and legacy credential rows (0.2 development)

Pool-capable servers return a revision for every credential row, including a
stable `csr_` digest for rows predating explicit revision metadata. A missing
commit-time read-back revision is therefore resolved by reading the selected
account again at application. Successful application always carries that real
revision into the existing available-truth RPC, which releases the runner's
availability fence and exact-application Pending wake.

The CLI 0.2.15 reader at `22ac8263cfdbcdb845441b9044ff18199cf7652e`
requires a string revision in both available truth and generation application
proof. Those wire shapes are unchanged; no nullable-proof negotiation is needed.
The exact server 0.2.1 credential adapter remains for direct credentials, but
that server has no pool/group routes and cannot originate this committed-pool
flow. A genuinely revisionless application observation is retryable and never
acknowledged as runner availability. Provider identity checks and write fences
remain intact.

### Quota recovery details (0.2 development)

Reset availability remains in the existing strict recovery-credit inventory.
Optional `recoveryCreditDetails` supplies quantities, applicability and display
reasons by provider credit id; these facts do not authorize redemption.

The inspected UI/server 0.2.16 and CLI 0.2.15 readers at
`22ac8263cfdbcdb845441b9044ff18199cf7652e` reject extra fields inside the strict
Provider Account Usage body. The canonical supplemental-facet splitter therefore
extracts both subscription facts and recovery details before writing that body.
Encrypted details use the existing account-scoped sealing owner and travel beside
the base ciphertext. The released non-strict sealed envelope ignores this optional
facet, retaining ordinary usage and the original recovery-credit shape.

Plain V3 writes place details in outer metadata only when the server explicitly
advertises `connectedServices.quotaRecoveryCreditDetails`. Its canonical dependency
is `connectedServices.quotas`. A missing or malformed bit keeps the released plain
body and metadata shape; saved quantities and display reasons are then omitted.
The current server admits, persists and projects that facet through the existing
usage-record owner and refuses it when disabled. Subscription gating does not
erase independently supported recovery details. Tests use the exact released
strict body and sealed-envelope declarations, rather than reconstructed readers.

### Quota refresh outcomes (0.2 development)

Provider observation time and refresh completion are separate facts. Protocol's
`isProviderAccountUsageRefreshRequestSettled` settles a request only when
`fetchedAt >= refreshRequestedAt` or `refreshErrorAt >= refreshRequestedAt`.
A failure uses the existing `error_last_known_good` snapshot state and diagnostic
`observedAtMs`; it preserves the last provider observation and meters. The quota
projection carries the diagnostic as evidence, including retry timing when known.
The server clears `refreshRequestedAt` through its usage-record write policy;
the UI follows that marker after a successfully opened read rather than inferring
completion from meter freshness.

The released server and CLI stable baseline is 0.2.17 at
`a2c45c86804b24e60ac0b76146a3ef36dfcaa15b`. The inspected active previews are
server 0.2.18-preview.2 and CLI 0.2.18-preview.1 at
`67123c84ca168ac6f7847532a531eaa7f5566111`. Their versioned release
`latest.json` assets name those build commits and downloadable binary checksums:
[stable server](https://github.com/happier-dev/happier/releases/download/server-v0.2.17/latest.json),
[stable CLI](https://github.com/happier-dev/happier/releases/download/cli-v0.2.17/latest.json),
[preview server](https://github.com/happier-dev/happier/releases/download/server-v0.2.18-preview.2/latest.json)
and [preview CLI](https://github.com/happier-dev/happier/releases/download/cli-v0.2.18-preview.1/latest.json).
This establishes published artifacts, not a claim about a running deployment.

Both inspected server versions have strict V3 plain-write metadata. Updated
daemons therefore keep that write shape unchanged: the server derives
`refreshErrorAt` from the already-supported plain snapshot diagnostics. V2 sealed
write metadata is passthrough, so the daemon adds optional `refreshErrorAt` there;
the server cannot inspect the encrypted diagnostic. Updated reads add the same
optional metadata fact; released UI and CLI readers accept it without changing
the existing snapshot shape. Source-link identity and authorization are unchanged.

An older server accepts these writes but cannot use the new failure fact to
settle the request. An older daemon does not produce that fact. Older UIs retain
their existing completion presentation; accepting additive metadata does not
give them the new failure UX. Prompt failure completion therefore depends on
updated producers, server lifecycle handling and UI consumers, while ordinary
quota reads and successful provider observations retain their existing contract.
No failure path advances provider observation time to emulate a successful read.

### Browser request headers and CORS

A new request header is both a wire-contract change and, for cross-origin web clients,
a browser CORS change. Before emitting one, verify the new client against the exact
supported predecessor relay: the browser's `Access-Control-Request-Headers` must be a
subset of that relay's `Access-Control-Allow-Headers`. Updating only the current server
allowlist cannot make a new browser client compatible with a relay that is already
deployed.

Prefer a CORS-safelisted request header, query/URL negotiation, or an existing typed
request body when those preserve the operation's semantics. If a custom request header
is necessary, emit it only when the peer has already advertised support, unless every
supported predecessor already allows it. Test the real `OPTIONS` preflight against a
provenance-pinned predecessor, including the exact requested header list. A custom
response header is a separate browser contract and must also appear in
`Access-Control-Expose-Headers` before browser code can read it.

### Self-hosted relay release checks

For stable releases, prioritize current UI, CLI, and daemon core flows against
the supported older self-hosted relay. Check the bounded reverse direction only
for core usability affected by the changed seam. Check released persisted state
against current readers/migrations, and current writers against old readers
only when rollback or coexistence makes that direction reachable.

The registry may automatically select the exact `docker-release-assets`
published-channel-to-current-source upgrade when the server changed and a
supported published predecessor exists. That proves one named SQLite/Postgres relay
upgrade; it is not a generic compatibility verdict. Release orchestration never
waits for client adoption, self-hosted relay upgrades, daemon drain, migration
cohorts, or a global cutover.

For desktop setup and managed-CLI/service state, the `desktop-setup` suite
(`scripts/release/release-assets-e2e/README.md`; it gates the production desktop
publish at the `desktop:validate` release node, using the candidate CLI release) runs the
hsetup shipped in a Linux desktop artifact against a fresh systemd machine, and
upgrades a machine set up by the previous published stable desktop + CLI (pinned
immutable tags) to the candidate. It proves the Linux systemd user-service path
only; macOS launchd and Windows schtasks are not covered by it.

## Proportionate matrix

List all affected reachable directions and mark each `required`, `unreachable`, or `unsupported` with a reason. Direct seam tests cover each required direction. End-to-end rows are selected by risk and real deployment order.

Do not run a full Cartesian UI × CLI × daemon × server matrix for an internal or unrelated change. Require broader combinations when a shared protocol, persistence shape, installer/service state, or rollout ordering actually couples those roles.

## Evidence and tests

- Prefer real released/predecessor artifacts, serializers, clients, or provenance-pinned golden vectors.
- A fixture reconstructed from current types is not evidence that the released reader/writer behaves that way.
- Use the smallest discriminating test for each material direction, then add risk-selected upgrade, coexistence, rollback, and state-continuity flows.
- Do not multiply shallow permutations. A new test must distinguish a plausible incompatibility, reader/writer mismatch, semantic change, or rollout failure.
- Record the exact tag/commit/artifact, component roles, direction, command, and result.

## Compatibility path lifecycle

Every retained compatibility path records:

- the released or prospective source shape it supports;
- its producer and consumer;
- whether it exists for upgrade, coexistence, rollback, or persisted historical data;
- the canonical owner it delegates to;
- its removal condition.

Remove the path when its support window has ended and evidence shows no supported reader, writer, or stored shape still requires it. Do not remove a released-data reader merely because current writers stopped producing that shape.

### Native reminder picker on older mobile binaries (0.2.15)

The UI 0.2.12 source at `a357c65536ba89669422977d6f7daf9aa0d17e73`
does not include `@react-native-community/datetimepicker`, but shares the manual
`0.2.7-native` OTA runtime with later UI sources that include it. An OTA update
cannot add that compiled native module to an already-installed app.

The native `SessionReminderPicker` adapter therefore checks the installed
capability before loading the SDK: the iOS native view, or all four Android
modules eagerly required by SDK 8.4.4. The reminder modal consumes that same
availability decision and omits unsupported picker buttons. Its existing manual
date/time fields and submission rules remain available; equipped binaries retain
their native picker. Web uses its existing JavaScript picker unchanged.

This is an older-native/new-JavaScript compatibility path, not delivery of new
native code through OTA. Remove the guard only when no supported binary eligible
for these updates can lack the SDK. Native renderer fixes and app-link entitlement
changes still require a native app build.

### Android device CA trust (development)

Android native builds from development source opt into both the platform system
and user-installed CA stores through the Expo network-security configuration
plugin. HTTP and WebSocket clients retain platform certificate-chain and hostname
verification. The configuration consumes the same resolved cleartext setting as
Expo build properties because Android gives network-security configuration
precedence over the manifest's cleartext flag.

Older installed binaries retain their original trust policy; neither a server
update nor an OTA JavaScript update changes their native CA trust. A new native
Android build is required. This introduces no JavaScript/native API requirement
or relay protocol change, and does not change iOS, web, or desktop trust policy.
Published release availability and device-level TLS confirmation remain separate
from source validation.

### Android file actions native runtime (development)

The development UI's Android Save As, Open With, and Share actions require the
compiled `HappierFileActions` Expo module. Released binaries on the
`0.2.7-native` OTA runtime do not include it. Non-publicdev lanes use the new
`0.2.8-native` runtime train for this native surface; publicdev continues to use
the existing Expo fingerprint policy. Publish a new native build before updates
for this train, and do not force this JavaScript bundle onto older native runtimes
using the maintenance override.

This changes the local Android handoff only. Encrypted workspace transfers and
their daemon-owned limits retain their existing wire contracts. Web and iOS
downloads keep their existing platform actions.

### Android horizontal overflow native runtime (development)

The development UI's shared horizontal overflow scroller requires the compiled
`HappierHorizontalOverflowContainer` Expo view on Android. Released binaries on
the `0.2.11-native` OTA runtime do not include it. Non-publicdev lanes use the new
`0.2.12-native` runtime train for this native surface; publicdev continues to use
the existing Expo fingerprint policy. Publish a new native build before updates
for this train, and do not force this JavaScript bundle onto older native runtimes
using the maintenance override.

Code blocks, Markdown tables, and unwrapped diffs consume the same Android
gesture owner. iOS and web retain their existing scrollers and text selection.
This introduces no relay protocol or persisted-data change. Kotlin compilation
and device gesture validation remain native release checks.

### Herdr terminal metadata (development)

The released stable UI `ui-web-v0.2.12` and preview
`ui-web-v0.2.12-preview.4` at
`a357c65536ba89669422977d6f7daf9aa0d17e73` reject `herdr` in both
`terminal.mode` and `terminal.requested`. That failure rejects the Session's
entire metadata, not just its terminal attachment.

`packages/protocol/src/sessionMetadata/terminalMetadata.ts` owns the development
wire projection: Herdr uses the released `plain` enum value with additive
`hostKind: 'herdr'` and, independently, `requestedHostKind: 'herdr'` for a Herdr
preference. The existing Herdr terminal identity and control-serviceability
fields are preserved. New readers normalize these wire selectors immediately
to the canonical `herdr` domain values and remove the recognized selectors;
later domain mutations cannot retain competing host choices. All Session
metadata write boundaries apply the same projection, before either plaintext
serialization or encryption. Machine metadata and message bodies are unaffected.

Older UIs retain core Session metadata and can preserve the additive fields when
editing metadata; they do not acquire Herdr-specific authoring or attachment
controls. Current UIs and CLIs retain those controls. A provenance-pinned
released-reader fixture covers current writes through old reads/edits back into
new readers. The projection may be removed only when UIs with these strict enums
are no longer supported; readers of persisted additive projections remain needed
while such Session metadata can still be encountered.

The agent-manager terminal host (`agent_manager`) uses the same projection, which
every released UI needs because none of them knows the value: `plain` with
`hostKind: 'agent_manager'` and, independently, `requestedHostKind:
'agent_manager'`, plus an additive `agentManager` identity block (`sessionName`,
`socketPath`, `terminalId`, `paneId`). Older UIs read these sessions as plain.

### herdr-core terminal metadata (development)

`herdr_core` is a later terminal host than every released UI enum, including released UIs
that already accept `herdr`. It uses the same wire projection owner and rule as Herdr
(`WIRE_PROJECTED_TERMINAL_HOSTS` in `terminalMetadata.ts`): `mode: 'plain'` with
`hostKind: 'herdr_core'`, and `requested: 'plain'` with `requestedHostKind: 'herdr_core'`.
Its identity is the additive `terminal.herdrCore` object, which strict released readers
preserve as passthrough. Released UIs therefore keep the Session's core metadata and gain no
herdr-core controls; the released-reader fixture covers the round trip.

Its account and machine selections use the agent-manager extensions described under
terminal-host account settings below. `herdr_core` is also a new value of the Claude setting
`claudeUnifiedTerminalHost` (`CLAUDE_UNIFIED_TERMINAL_HOSTS`), which the CLI reads; settings
are parsed per field, so a released UI falls back to that field's default. A daemon without
the host receives `terminal.mode: 'herdr_core'` only from a UI that offers it; pair the
updated app with an updated CLI on the target machine, as for Herdr.

### Terminal-host account settings (development)

The same released UI at `a357c65536ba89669422977d6f7daf9aa0d17e73`
strips unknown fields inside `sessionTmuxByMachineId` and its machine editor
writes the complete parsed map. Non-tmux machine choices therefore live in the
additive top-level `sessionTerminalHostByMachineId` setting, which its raw-baseline
writeback preserves when editing another machine. `terminalSettings.ts` owns the
effective host for both launch and presentation. Modern edits update that map and
the legacy tmux projection in one account-settings patch; none/tmux choices use
the released boolean settings and retain tmux names, isolation and temporary paths.

A released UI selecting tmux on the same machine remains authoritative through
`useTmux: true`. A false value also accompanies a non-tmux choice and cannot
distinguish a repeated old-client echo from an intent to disable Herdr. Older UIs
do not gain Herdr controls. Current readers normalize the development-only nested
`terminalHost` shape when the top-level map is absent; an explicit new-map clear
cannot revive it. Remove this development reader once retained nested development
settings are no longer encountered.

Released stable `ui-web-v0.2.27` at `59cc5917bcf338f9df7dacf8341f1859eb0fca6e`
parses `sessionTerminalHost` and `sessionTerminalHostByMachineId` with closed
enums: one unknown value resets the whole field to its default, and its machine
editor writes the reset map back, erasing other machines' Herdr and Zellij
choices. The per-machine agent-manager (`agent_manager`) and herdr-core (`herdr_core`)
hosts are kept in the additive top-level `sessionExtendedTerminalHostByMachineId`,
whose values are open strings that readers act on only when they know them.
Choosing one writes `useTmux: false` and removes the machine's
`sessionTerminalHostByMachineId` entry in the same patch; any other choice removes
the machine's extended entry. For a machine, released `useTmux: true` wins,
then `sessionTerminalHostByMachineId`, then the extended entry, then the existing
fallback. A released UI can replace an extended host by choosing tmux, Herdr or
Zellij for that machine, but its "none" and account-default choices leave the
entry in effect for current UIs.

The account default uses `sessionExtendedTerminalHost` with
`sessionTerminalHost: 'legacy'` and `sessionUseTmux: false`. Released readers
see a valid plain-session default and retain the additive field when updating
unrelated settings. An explicit host in `sessionTerminalHost` or a legacy
`sessionUseTmux: true` wins. Current writers clear the extension when choosing
another account default. Machine overrides still take precedence over the
account choice. Synchronized session drafts never carry
`agent_manager` or `herdr_core`, which released draft readers reject; new-session spawns read the
host from these settings. The extensions can fold back into their respective
original fields when UIs with the closed enums are no longer supported.

### Same-machine session handoff (development)

Same-machine session handoff extends the existing tracked handoff operation and target-path field; it adds no session identity, storage format or transport strategy. The v2 daemon capability response adds `sameMachineHandoff`. Admission requires that field to be exactly `true` for a local move and continues to accept older capability responses for cross-machine handoff. Local preparation reuses the source export through the existing direct-peer strategy without requiring a network transfer carrier.

Source start validates a distinct local destination before stopping the session. Once the target is committed, source cleanup preserves its v2 job and does not stop the resumed session on the same daemon. Cancellation addresses that shared job once through the existing abort owner. The v1 cleanup adapter remains available for source cleanup; it cannot mutate an uncommitted v2 target job.

For a Claude transcript transfer, the target importer carries the installed project through the existing resume environment. The runner verifies the requested native conversation in that project before reporting readiness. Final handoff binding drops source transcript and checkpoint references through the shared Agent metadata projector. Later resumes use the target binding until the target runtime publishes its proven transcript path.

### Existing-state session handoff (development)

The existing Start/Prepare handoff schemas accept optional `stateTransfer: 'existing'`. The public `session.handoff` CLI Action consumes the existing tracked source entry point, whose coordinator requires source and target daemons to advertise `existingState: true` through their v2 capability owner before source stop/export. The raw source handler independently checks target support before effects. Missing or older peer support refuses admission. Explicit `transfer` normalizes to omission on outgoing requests so default transfer retains its existing peer contract.

Existing-state preparation verifies the target's actual native session instead of publishing, receiving, or importing a provider bundle. Workspace transfer must be disabled. Claude requires a resolved transcript file; Codex requires its native index row and the indexed rollout file. The existing durable handoff records carry the selected mode through prepare/status/recovery, and the original target resume/confirm, binding, commit, and abort owners retain authority. A missing target session leaves the canonical source Machine binding intact; stopping the source remains recoverable through the same handoff lifecycle.

The CLI observes the shared Action Operations owner after its historical preparation receipt and reports success only at terminal handoff completion. A daemon restart can make that transient operation observation unavailable while the durable handoff recovery record remains. Inspect recovery before redelivery. This addition is development-only; an already-running predecessor daemon does not acquire support when its checkout changes.

The development picker exposes one default-on **Transfer session data** toggle for
cross-machine moves. Its Action adapter and delegated start preserve explicit `existing`;
that selection disables workspace transfer. Both peer capabilities must prove support
before the option can be turned off, and the shared Agent handoff policy must admit the
native-state mode. Source admission also requires the actual catalog resolver before it
stops the session. Missing target-native state is checked after that stop and produces
`existing_session_state_unavailable` through immediate and persisted prepare results and
launch-time revalidation. That refusal is
kept inline in the same picker, without retrying transfer automatically; turning the toggle
on and submitting again is a new explicit choice. Same-machine moves hide the toggle and
retain default transfer. The current 0.3 V3 capability is not a V2 compatibility proof.

### Explicit title on Session creation (development)

The CLI sends `initialTitle` as an optional spawn field. For a fresh Session,
the daemon hands it to the runner through the shared private startup-file
handling. Title files have their own directory so their age-based cleanup
cannot remove a pending Session attach file. The runner seeds the title before
the first turn. This field takes precedence over a user-authored
`TITLE:` directive. The CLI keeps the pending prompt text intact across the
spawn boundary, including when a released daemon ignores the new field.

For a fresh runner, the daemon confirms the title from the runner's existing
readiness report. An `initialTitleAccepted: true` acknowledgement travels in
the existing spawn result or nonce resolution and lets the CLI skip its
post-spawn title update. That update remains the fallback when the title
file cannot be created, the runner cannot read it, or the runner otherwise
does not confirm the title. Released daemons such as `cli-v0.2.27` and
`cli-v0.2.28` also use this fallback. On nonce recovery with no acknowledgement,
a title already authored on the Session survives.
Replay-seeded Sessions commit the title with the new row. When a retry rejoins
an authenticated row, it fills a missing title before attaching and preserves
a later authored title.

### Direct-session import and takeover operations (development)

The released `cli-v0.2.14` and `cli-v0.2.14-preview.1` daemon at
`df8241c8b1068aa964ec7723000ff356ba3a00ef` executes
`daemon.directSessions.takeoverPersist` synchronously. Updated daemons retain that
method as a completion-waiting adapter to the shared daemon Action Operations
runner used by handoff, fork, and session creation. `takeoverPersist.start`
acknowledges admission with the shared operation snapshot. Direct takeover and
import admission share writer/auth/source checks and exclude competing requests
for the same linked session; repeat delivery joins the existing completion.

The runner owns both the early admission receipt and final completion for tracked
spawn, fork, handoff, and takeover requests. Reusing a request identity with changed
canonical input is rejected. Spawn admission uses the existing native nonce identity
(including trimmed padding) while preserving the forwarded nonce bytes. Handoff
does not keep a second admission receipt registry. These private changes add no
fields to the released operation snapshot.
The development-only `import.status` and `import.cancel` endpoints and dedicated
import operation store are removed. Status and Stop use the shared
`actionOperation.list.v1`, `actionOperation.get.v1`, and
`actionOperation.cancel.v1` methods.

Updated UIs start import through the asynchronous method and observe the daemon's
phase, message counts, cancellation eligibility, and terminal result through the
existing account-scoped Action Operations revision stream and connection-time
reconciliation. The footer and Activity read the same store; the footer does not
poll a separate import lifecycle. Reconciliation decisions use the newest shared
snapshot after merging transport responses: a delayed start acknowledgment or
status response cannot revive an older revision, hide a terminal refresh error,
or settle the pending send of a newer retry. A transport request deadline does not
set an import deadline. The existing transcript footer
also renders for empty imports and remains available through metadata conversion.
Observation retains the original daemon address until terminal refresh succeeds,
so conversion cannot strand a pending send; failed refresh remains recoverable
through the same Refresh action. If the start acknowledgement is
lost, the UI reconciles the shared operation by request identity without starting
a second import. A missing method on
an older daemon asks the user to update the daemon before starting work; it does
not fall back to the synchronous import path. Existing relay RPC routing requires
no server schema or persistence change.

Development UIs persist Action Operations seen and terminal-dismissal decisions
locally in the existing MMKV storage, under
`action-operation-acknowledgements-v1` qualified by server and account. The shared
operation store hydrates these decisions when sync activates that scope, before
daemon replay. Complete machine lists prune acknowledgements for operations the
daemon no longer retains. Snapshots and daemon outcomes remain authoritative:
explicit dismissal hides a terminal failure from Activity and Inbox without
changing its failed result; Clear recent preserves failures, active work, and
unresolved setup attention. Dismissal of an unavailable active projection is
session-local and is cleared when that work is observed again. These local
preferences are not synchronized across devices. Older UIs ignore the new key;
upgrading cannot recover acknowledgements lost by a previous app restart.

Persisted takeover checks the target runner's workspace before committing history.
A retry can choose the saved workspace again if another client has already updated
it. A running session in a different workspace blocks the takeover before import.
If an existing runner stops during import, the session stays linked so the user can
retry takeover. If only its launcher exits, takeover can continue with the same
runner after the daemon transfers its tracking to the runner's PID.

Cancellation is cooperative during transcript reading and uploading. The current
page, media or upload effect may finish before cancellation settles. No further
message or runner startup follows. Accepted messages remain stored with the existing
stable import IDs, so retry deduplicates them. Cancellation becomes unavailable
when the daemon proceeds with runner acceptance. Completion still requires the
existing metadata conversion. Operations follow the shared daemon-local retention and recovery
rules: reopening the session recovers status, while daemon restart loses the
operation record. An authoritative missing record marks status unavailable and
settles pending UI work without claiming completion. Retry uses a new request
identity and the existing importer IDs to preserve accepted history.

### Workspace selection for Windows paths (development)

A Windows drive or UNC path that the daemon's host would interpret as relative
fails before directory access or creation. Ordinary Resume returns
`DIRECTORY_CREATE_FAILED` and a readable message with an optional, path-free
`workspace_path_platform_mismatch` detail. Synchronous Direct takeover keeps its
existing `internal_error` response and adds the detail. Persisted Direct takeover
reports the same reason in the existing Action Operation failure before importing
history. Explicit recovery retries on the same machine and uses the existing
`replace_with_runtime_identity` attach policy to publish the chosen workspace.
The daemon checks the chosen folder before stopping another writer or importing
history. If launch later fails, the Direct link stays in place. A retry reuses
the import's message IDs.

Released `cli-v0.2.27` and `ui-web-v0.2.28` at
`8b2df2ce7f9ba571dea6c2797a99d7530f258490` use passthrough Direct response schemas
and normalize ordinary spawn errors without unknown details. Older clients can
show the failure messages. Updated clients send the optional Direct
`workspaceDirectory` input only after receiving the typed failure from that
daemon. An older daemon reports no such detail and keeps its existing behavior.

### ACP session-list browse source

The released `cli-v0.2.12` and `cli-v0.2.12-preview.1` daemon at
`a357c65536ba89669422977d6f7daf9aa0d17e73` does not register the ACP session-list
capability method and its direct-session source schema rejects `{ kind: 'acpSessionList' }`.
Updated UIs therefore probe `daemon.directSessions.acpSessionList.capability.get` through
the canonical machine direct-sessions operation before sending that source. A missing method
degrades only ACP candidate listing to `provider_unavailable`; legacy direct-session listing
continues unchanged. Updated daemons advertise protocol version 1 with `resumeOnly: true`
for the source kind. The released `cli-v0.2.27` and `cli-v0.2.27-preview.1` daemons
advertise that capability and reject Goose at candidate-request schema validation because
their provider ID enum predates Goose. If a locally validated ACP candidate request receives
that bare `invalid_request` response, the app shows that the machine needs an update. The
capability applies to candidate listing for resume only.

The probe can be removed only when daemons predating this method are no longer supported.
Directory validation remains daemon-owned after successful negotiation, and a relative `cwd`
continues to return `invalid_request` rather than being reclassified as compatibility fallback.

### Account-pool option policy (development)

Pool policy stays on the existing V3 groups endpoint. The released account-profile
group reader (UI/server 0.2.15 at `88d45f33a5e5faf3235f621ee168a6f0ca58762d`,
also pinned in `releasedV0215AccountProfile.ts`) is strict, so adding policy to
that projection would reject the profile for those readers. This correction
changes neither the profile payload nor the V3 group schema.

Updated option consumers receive nullable `autoSwitch`: true and false describe
known V3 policy; null means unknown. A failed or unavailable V3 read retains
profile-projected choices without claiming automatic switching is disabled.
The adoption suggestion requires known true. Feature-disabled group choices
remain hidden. No persisted binding, server migration, or old-client write path
changes.

### Priority-pool primary recovery (development)

The group active-member mutation records its cause in the existing
`state.lastSwitchReason` and `state.lastSwitchAt` fields. Runtime-state refreshes
preserve recorded provenance. Manual selections, including older clients that
omit a cause, replace an automatic cause with `manual`; removing or disabling
the active member does the same when it selects a replacement.

With priority strategy and `autoRestorePrimaryWhenReset` enabled, the canonical
candidate selector can restore the highest-priority eligible member ahead of
the active member from fresh healthy quota observed after an automatic limit
fallback, even while the first member remains exhausted and without a provider
reset time or surviving member failure marker. Restoration requires headroom
above the soft-switch threshold. Explicit manual provenance prevents this
override. Older persisted groups without provenance retain the landed-reset
proof; missing evidence is not treated as an automatic fallback.

The CLI sends the optional `x-happier-connected-service-switch-reason` header,
leaving the strict V3 mutation body unchanged. The stable and preview server
readers at `server-v0.2.16` and `server-v0.2.16-preview.1`
(`22ac8263cfdbcdb845441b9044ff18199cf7652e`) ignore that header and still perform
the switch, but cannot record its new provenance. The missing-marker recovery
therefore requires an updated relay. Browser clients do not send this header.

### Account-pool quota-reset opt-in (development)

`autoUseQuotaResetsWhenExhausted` is optional in the V1 pool policy; absence means
false. Do not materialize a default in the wire schema. The `connectedServices.autoQuotaReset`
server feature bit negotiates authoring; older servers do not advertise it, so updated
clients do not offer the opt-in there.

Updated group readers send `Accept: application/json; happier-connected-service-auto-quota-reset=1`.
This uses a CORS-safelisted header so updated browsers can still reach older relays.
The existing V3 group-route response boundary omits only this field for readers without
that header. Policy PATCH remains a merge, so older clients can edit the fields they
understand without erasing the opt-in. This projection preserves the strict readers in
`cli-v0.2.11` and `server-v0.2.11` (commit `98ea8fb76733b1dd785d38c31360179cafa84824`);
it can be removed when those strict response readers are no longer supported.

### Model-entitlement pool disable opt-in (development)

`autoDisablePlanInvalidAccounts` is optional and absent means false. Updated V3
clients negotiate the field independently with the CORS-safe
`happierAutoDisablePlanInvalidAccounts=1` query parameter; the response boundary
omits it for older strict readers without disturbing the existing quota-reset
Accept negotiation. Writes require the corresponding server feature bit.

Only the exact Codex ChatGPT-account unsupported-model response becomes
model-scoped `plan_invalid` evidence. The daemon records a 24-hour per-model
exclusion and, when the pool opt-in is true, disables that member. Manual
re-enable clears the automatic-disable marker and runtime blockers. Generic
`plan_invalid` evidence does not persistently disable an account.

Updated V3 clients persist the marker and disabled flag together through the
member PATCH's optional `state` plus `expectedRuntimeStateRevision` fields. They
send that shape only after observing the negotiated opt-in; older clients never
author it, and ordinary member PATCH requests retain their predecessor shape.

The same response boundary masks the opt-in while its server feature or dependencies
are disabled, without changing the stored policy. Existing recovery reads therefore
observe automatic spending as disabled; re-enabling the feature restores the saved choice.

This is forward coexistence, not an old-server rollback guarantee. An older server's
persisted-policy parser rejects the new field and falls back to its complete default
policy. Do not roll back a database containing this opt-in to that reader without a
separately validated, authorized data reconciliation. No database rewrite is performed
by the response projection.

### Claude pool native waiting preference (development)

The optional `claudeCodeAutoContinueAtUsageLimit` pool policy field defaults to
Happier-managed recovery when absent. Updated V3 readers send
`happierClaudeCodeAutoContinueAtUsageLimit=1`; the existing reader-capability
projection omits the field for older strict clients. Older-client policy patches
merge with the stored policy and preserve this preference. The predecessor query
schema at `a2c45c86804b24e60ac0b76146a3ef36dfcaa15b` accepts and strips unknown
query keys, so updated ordinary reads remain usable against that predecessor.
This is source-schema evidence, not a live mixed-version deployment check.

As with the other optional pool-policy extensions, this is forward coexistence,
not old-server database rollback support. A pre-field server rejects the stored
field and falls back to its whole default policy. A database containing the new
preference needs separately validated, authorized reconciliation before such a
rollback. The reader projection does not rewrite storage.

### Account-pool quota-limit selection (development)

The development daemon's soft-switch target gate and live-session model exclusions
use existing V1 member runtime state and group operations; they add no wire or
persisted fields. For automatic active-member disable, the daemon commits the
selector's replacement with the existing active-profile operation before disabling
the former active member. Released server source at
`22ac8263cfdbcdb845441b9044ff18199cf7652e` supports both operations. If no usable
replacement exists, the runtime-state exclusion remains while physical disable
waits. The server's priority fallback remains unchanged for manual disable,
member/profile deletion, initial membership, and older daemons. This preserves
their existing behavior without adding server-owned quota or model selection.

`quotaLimitSelection` is optional in the V1 pool policy and absence means all
provider-reported allowances. Updated clients author it only when the server
advertises `connectedServices.poolQuotaLimitSelection`; `selected` always
contains at least one unique provider allowance ID, while `all` contains none.

Updated group readers send the CORS-safe
`happierPoolQuotaLimitSelection=1` query parameter. The existing V3
group response boundary omits the field for strict predecessor readers while
preserving the independently negotiated quota-reset and plan-disable fields.
When the field is absent in storage, a negotiated reader receives the explicit
`all` shape. Older-client PATCH operations remain merges and cannot erase a
stored selection.

`windowDurationMs` is an optional additive quota-meter fact. Updated readers use
it for presentation and expiry-first ranking; absence preserves eligibility semantics and older
readers safely ignore it. Pool-selected usage projection filters only meters and
preserves account-, subscription-, freshness-, and recovery-credit fields.

Provider credits (Codex `credits`, Claude `extra_usage` or an in-band Claude
`overageStatus`) travel as an ordinary quota meter with `unit: 'credits'` and no
`details.limitCategory`; Codex adds the balance as `remaining` and the provider
verdict as `isExhausted`. No wire field or enum value is added, so released readers
parse it unchanged and treat it as one more meter. Updated readers classify it with
the protocol `isConnectedServiceQuotaCreditMeter` owner: it is never an included
allowance, every pool `quotaLimitSelection` keeps it, and an account whose included
usage allowances are spent stays usable (ranked after accounts with included quota)
while it has credit headroom. A provider usage-limit error remains authoritative.

Provider rejection codes (for example Claude's `rate_limit`) are not allowance
IDs. When the provider does not identify the exhausted allowance, recovery keeps
that identity unknown and uses the existing account-level recovery policy; only
an explicit allowance identity can be excluded by the pool selection.

The existing V1 runtime-auth recovery event's `cancelled` carrier also contains
terminal policy outcomes. Its existing `reason` distinguishes explicit
cancellation from recovery that stopped without an automatic retry. Current
readers use the shared protocol interpretation; no new event enum or persisted
recovery state is introduced. Primary-session failures remain visible even when
independently owned background runs continue.

### Failed-request account attribution (development)

Runtime-auth failure classifications add optional `providerReportedOrganizationId`
evidence. Explicit `null` means the provider organization is unproven; absence
retains predecessor classification behavior. Request-issued provider account and
organization fields likewise preserve explicit unknown values. Recovery intents
keep their existing V1/V2 versions and keep the failed classification separate
from their pending or adopted target. Intents written by the 0.2.18 and 0.2.19
writers remain readable without migration; missing evidence cannot reconstruct
an identity that was already recorded incorrectly.

Member runtime state adds optional `lastFailureProviderLimitId` so fresh positive
quota evidence can be matched to the failed allowance. A second report of the
same rejection (same failure kind and same declared reset) without an allowance
id keeps the recorded id. Absence retains the conservative account-level rule: at
least one usage allowance must have a reading, and every reading must have quota
left. An allowance without a reading, such as an idle five-hour window, is not
evidence in either direction. Existing freshness and policy cooldown govern
clearing failure-derived blockers; the soft-switch freshness gate is unchanged.
These are additive daemon/member-state facts, with no new server operation or
recovery event version.

Session group-binding metadata adds optional `appliedProfileId`. Updated session
labels use it as observed account evidence; absent values retain the previous
pool-account presentation. The existing `profileId` remains the fallback.
Auth-choice writes omit observed evidence. Predecessor readers ignore this
optional metadata fact without changing their selection behavior.

Live Claude identity observations use the runner/daemon local turn-lifecycle
transport. A predecessor daemon rejects the new observation event; the runner
logs that rejection by default and retains existing session-account behavior.
This evidence event is separate from turn success and failure, so it cannot
clear blockers or prove a failed request's credential.

### Account-pool expiry-first strategy (development)

The canonical V1 policy defaults to `expiry_first` for newly created or absent
policies. Explicitly persisted `least_limited`, `priority`, and `manual` choices
remain unchanged. The daemon's existing candidate selector first prefers fresh
headroom above the pool's soft-switch threshold, then the earliest future reset
of its longest selected usage allowance or independently fresh, non-renewing
subscription end. Ties and candidates without adequate headroom use the existing
least-limited ranking and priority tie-break. Missing, stale, renewing, and passed
subscription dates provide no urgency; eligibility, current-account stickiness,
switch budgets, and hot-auth application are unchanged.

Updated group readers negotiate `happierPoolExpiryFirst=1`. The existing response
projection represents this strategy as `least_limited` for older strict readers;
it does not rewrite storage. Unrelated older-client patches preserve the stored
strategy, while an explicit strategy patch remains an intentional choice. Updated
UI clients offer the new choice only when `connectedServices.poolExpiryFirst` is
advertised; this bit controls authoring, not runtime selection. Older daemons
continue their supported least-limited behavior. As with the other development
policy extensions above, rollback to a server whose persisted-policy parser
rejects this enum is not a preservation guarantee.

### Session draft rollout

The current development UI stores browser draft repositories and pending-message outboxes in
IndexedDB, outside Web Storage's small synchronous quota. Native clients retain MMKV. Browser
startup prepares drafts before restoring Sync or rendering draft consumers; a failed preparation
uses the existing app recovery boundary rather than treating saved drafts as absent.

The draft repository writes a compact local v2 envelope and reads both v1 and v2. Equal base/local
documents and pending fields are stored once and reconstructed on read; independent conflict
values are retained. This does not change the synchronized draft document or server wire format.
Older UI binaries cannot read this local v2 representation.

Legacy browser values are removed only after their IndexedDB transaction commits. Migration
preserves conflicting copies and reports a failure instead of silently choosing one. Reload older
open tabs when updating the UI so they stop writing the retired Web Storage records. Concurrent
editing from an unupgraded tab during migration is not supported: old Web Storage writers cannot
participate in IndexedDB transactions. Browser
outbox operations await local transaction completion before reporting local custody; enqueue
acknowledgements cannot retire a concurrently recorded cancellation.

Draft autosaves retain failed writes in memory, expose the existing error status, and retry through
the repository's flush owner. Browser draft updates preserve unrelated replicas written by another
tab and reject conflicting changes to the same replica. IndexedDB still has browser/disk limits:
an error is not permission to discard drafts or pending messages, and unsaved in-memory edits must
be preserved before reloading. These device-local stores are not substitutes for server acknowledgement.

Synchronized Session drafts are negotiated through the `sessions.drafts` server feature bit. A new
client fails closed when that bit or the typed routes are unavailable and retains the incumbent
local-only behavior; it does not send draft records through generic Account KV routes. A capable
server reserves the draft KV prefix so old generic-KV clients cannot read or overwrite typed draft
rows.

The first capable client imports the retired local existing-Session text/semantic stores and the
singleton new-Session draft into the canonical draft repository. It removes each legacy value only
after the corresponding canonical record is durably acknowledged, so an interrupted import remains
recoverable. The legacy readers are migration adapters, not parallel writers, and may be removed
when supported persisted local state no longer requires them.

During supported 0.2/0.3 coexistence, the draft authoring map remains closed except for explicitly
enumerated compatibility keys. The 0.2 reader accepts and preserves the 0.3 `executionTarget`,
`organizationPlacement`, `agentTarget`, `modelSelection`, and `runtimeDescriptorV1` fields but does
not treat them as 0.2 execution authority. The 0.3 reader validates and preserves the published 0.2
`machineId`, `serverId`, `agentId`, `backendTarget`, `modelId`, and `codexBackendMode` fields; its UI
projects only exact safe equivalents into canonical execution, Agent, and native-model selections.
Canonical 0.3 fields, including explicit clears, win over predecessor values, and each version's
writers continue to emit only their native catalog. Remove these reader bridges only after
0.2/0.3 coexistence and persisted drafts from the other catalog are no longer supported inputs.

Draft documents preserve unknown extension fields as JSON. This lets a client without a newer
composer contribution edit fields it understands without deleting newer semantic data; it does not
authorize that client to execute the unknown contribution. Raw files, handles, secrets, and other
device-only state remain outside the compatibility shape.

### Unreadable account-settings entries (development)

The released web readers `ui-web-v0.2.21` and
`ui-web-v0.2.21-preview.212` at `f6f4032ffe21310f83a652c0c7dc07a205e66ee8`
omit profiles, saved secrets and execution guidance entries they cannot parse
from the runtime view. Replacing an array with that view can erase the omitted
entries and their pruned profile-secret bindings.

Updated 0.2 writeback uses the same entry schemas as the reader and retains
unreadable baseline entries and their bindings. They remain unavailable to
runtime consumers. Readable entries can still be edited or deleted; an unreadable
collection or an identity collision refuses the affected write rather than
overwriting unknown data. Profile editors validate with the canonical profile
schema before submitting. The stored format and server API do not change.
Older clients retain the destructive write behavior; this correction cannot
restore entries already erased by an earlier write.

0.3 keeps legacy profile/guidance arrays and bindings as read-only import sources;
current profile entity admission and the saved-secret mutation owner validate
writes separately. Its raw settings writer must not reintroduce writable legacy
arrays to reproduce the 0.2 implementation.

### Request notification previews (development)

`requestIncludeMessageText` extends the existing account notification preferences and
notification-channel objects. Remote readers default a missing field to true;
an explicit false omits request content. The device-local preview setting
is independent of account writeback and defaults to true. No session, permission
response, or webhook payload shape changes: richer text uses the existing body and
`request.toolDetails`, and disabling previews omits details from both.

The released `ui-mobile-v0.2.11` and `ui-web-v0.2.11-preview.186` readers at
`98ea8fb76733b1dd785d38c31360179cafa84824` strip unknown nested notification fields.
Their notification editor rebuilds both preference objects, and raw settings
writeback replaces those objects rather than merging their members. An old-client
edit can therefore erase this flag. The user-selected default is to show previews, so losing an explicit
opt-out restores previews; users can disable them again from an updated client. Older CLI senders ignore
the flag and retain their existing reduced hints. There is no new server operation,
migration, duplicate settings owner, or client-update requirement.

### Notification permission occurrences (development)

Updated CLI permission publication adds an opaque `occurrenceId` to the existing
agent-state request and notification payload. It remains stable when the same
occurrence is republished, including session-reference replacement; a replacement
occurrence receives a new identifier. It contains no tool arguments or their hash.

The additive `session.permission.respondToOccurrence.v1` method requires that
identifier and delegates to the existing permission admission/settlement owner.
The actual agent-state update rechecks it, so a delayed response cannot settle a
new occurrence sharing the local request ID. Existing `permission` callers retain
their released method and payload; no second permission executor is introduced.

Updated notification handlers do not fall back to the legacy method. A live or
background response without occurrence identity records a generic review notice
without navigating on either mobile platform. An unhandled cached launch response
opens review without sending a decision. An unsupported receiver or relay produces operation-scoped recovery.
Other app operations and in-app
permission controls remain available. An older UI can continue using its legacy
permission operation against an updated CLI. No phone-side permission journal,
parallel state writer or migration is needed.

The account-scoped Session RPC resolves authenticated access and the existing
plain, data-key, or legacy credential-key encryption mode without mounted UI.
An optional Account hint must match saved credentials. Background actions use a
caller-owned one-shot socket while foreground networking is paused, retaining
the same authenticated-origin checks. Completion or cancellation disconnects
that socket even when native encryption is pending; a late connection cannot
send an expired action. The lightweight permission-action entry owns one scoped
RPC timeout budget across cold execution-module loading, preparation, and
dispatch. Loading does not borrow the optional notification SDK's shorter
timeout or restart the operation budget. Cancellation settles even while the
module is loading, and a later load cannot send an expired action.
That budget is not an Android execution guarantee and
does not resume background sync or change the active server. It is not an iOS
background-execution guarantee either.

All live mobile permission callbacks use that same Account- and URL-bound
executor and coordinator without switching Home or navigating. Cached permission
responses and legacy pending decisions are review-only and gain no execution
authority from navigation. Ordinary taps, Answer, and cached review destinations
use the canonical Session navigator with the captured saved server profile;
explicit notification URLs retain their existing routing.

The development-only iOS path extends Expo's existing NotificationCenterManager
and Emitter. Apple's live response completion stays pending until the shared JS
executor finishes or UIKit expires its background assertion. Live pending
deliveries and their events are separate from cached response observations;
expiration aborts the shared executor, and native completion ends the assertion.
Before execution, JS atomically claims the existing native delivery record.
Expo's manager and unfinished records can survive an in-process JS reload, so
claimed deliveries are excluded from later events and pending-response drains.
They remain only for Apple completion or OS expiry, preventing the same OS intent
from automatically executing again after a reload. This claim is process-local;
it adds no journal, persistent identity, server state, or separate permission owner.
Both Allow and Deny require authentication to unlock the device, preserving the
existing SecureStore WHEN_UNLOCKED credential policy. Default taps and Answer
retain foreground behavior. An older native binary or development host missing
the live-delivery methods uses foreground buttons, while cached cold-start responses
remain review-only. This is user-initiated notification response work, not a
silent-push delivery guarantee.

The iOS extension requires a new native runtime; an OTA-only update cannot add it
to an older binary. Native lifecycle tests, UIKit compilation, and simulator
category registration pass. On the iOS 18.6 test simulator, actual banner Allow
and Deny presses reached the encrypted occurrence-bound RPC and settled the CLI
request without foregrounding Happier or changing Home. Delivery used simulated
APNs payloads, not the remote push service. Notification Center list expansion
still failed to expose the actions on that simulator; terminated-state actions
and physical-device validation remain pending. This is not released or physically
validated behavior.

The foreground listener and native task share one coordinator. Identical active
decisions share work; conflicting active decisions cannot overwrite it. Only
explicit application success confirms the response. Within the same JS runtime,
an identical Account, occurrence, and action reuses that confirmed acknowledgement
so a second native delivery cannot produce a false recovery notice. Other outcomes
release their work slot and require fresh intent to retry; no confirmation memory
survives JS runtime recreation. Runtime response-consumption notes prevent a
handled cached response from navigating again after remount. Only a generic
presentation-recovery notice is persisted, optionally naming the saved Home and
Account for explicit Inbox review. It contains no request identity, permission
decision, token, tool arguments, or lifetime request quota. The previous `1` flag
remains readable as untargeted aggregate-Inbox review; neither shape authorizes
execution.

Android task registration is attempted once per runtime using the existing
notification native-call budget; late completion still delivers through the
same coordinator. This source adds `expo-task-manager` and bumps the native
runtime, so it requires a new Android build rather than an OTA-only update to
an older binary. Expo SDK 54 action-task delivery does not replace the
foreground listener. Force-stop, battery restrictions, and native background or
terminated-state delivery remain subject to physical-device validation.

The SDK 54 dependency patch backports [Expo's Android task-lifetime fix](https://github.com/expo/expo/pull/43821)
to `expo-task-manager` 14.0.9. Expo's existing event lifecycle keeps React Native
timers active until the last task event finishes; the app does not add a second
background service or task lifecycle. The UI package's Android autolinking
`buildFromSource` declaration includes `expo-task-manager` and its existing
`unimodules-app-loader` Gradle dependency, so native builds compile the patched
source instead of its bundled Maven publication. The existing
postinstall compilation verifier checks that declaration. This patch can be
removed when the installed SDK includes the upstream fix, as SDK 55 in the 0.3
line already does. It shares this PR's new native-runtime requirement and cannot
be delivered to an older binary by OTA alone.

The SDK 54 `expo-notifications` 0.32.16 patch also backports the dispatch change
from [Expo's notification-startup fix](https://github.com/expo/expo/pull/43245).
An ordinary notification tap uses foreground startup without starting a second
headless instance. Foreground-opening custom actions open the app before their
existing task dispatch; background Allow and Deny delivery is retained. That
module is also selected for Android source compilation and checked by the same
postinstall verifier. SDK 55 already includes this correction, so the 0.3 line
needs neither predecessor patch nor its source-build overrides.

### Inline question replies and notification presentation (development)

Android remote action notifications in development use Expo data-only delivery
when the existing push-token registration advertises the native
`androidActionPresentationV1` capability. The CLI bounds the actual wire
payload and preserves the selected category, channel, and request routing data.
The native Expo presenter attaches the registered actions and applies the
existing foreground policy. Firebase's automatic display bypasses that
presenter for standard notification messages delivered in the background.
This path requires the updated Android binary, relay, and CLI. Registrations
without the capability continue to receive standard messages. Re-registering
the same token without the capability clears it, including after an Android
binary downgrade. iOS and non-action notifications use standard delivery.

The existing structured-question descriptor normalizer projects supported single
questions into optional `questionAnswerV1` notification data. Static native
categories offer up to three numbered choices, whose complete mapping remains in
the body, or a system text-input reply. Disabled previews omit both inline data
and controls. Complex questions retain the existing session-review action. The
Expo payload-budget owner drops inline controls and metadata before truncating a
body that would otherwise lose its choice mapping; it never retains actionable
buttons with an incomplete mapping.

Replies reuse `session.structuredQuestion.respond.v1` with an optional
`occurrenceId`, checked by the existing live request coordinator and again at
settlement. The same question-response operation serves ordinary session UI,
Actions, and exact Account-scoped notification replies. Notification replies
require their captured Account and occurrence, share the existing action lifetime
and coordinator, and require an explicit success acknowledgement. Cached replies
never replay. No second question store, permission-response fallback, or answer
journal is added.

Confirmed notification actions reconcile OS presentation immediately, including
background execution without a loaded Session. Cleanup matches the saved Home,
Account, request and occurrence against the current native inventory, preserving
newer occurrences. Cleanup failure retains the confirmed decision and does not
replay it. An RPC approval without answer fields cannot settle an
`AskUserQuestion`; the question remains pending for a valid answer or denial.

Released CLI `cli-v0.2.17` and `cli-v0.2.17-preview.1` at
`a2c45c86804b24e60ac0b76146a3ef36dfcaa15b` use a strict structured-question request
schema without `occurrenceId`; they reject these new notification replies rather
than answering without the occurrence check. Ordinary older callers that omit
the optional field retain their existing contract. Older apps that have not
registered the new native categories retain ordinary notification-tap review.

The canonical local notification producer captures the current Account alongside
Home and request identity; the remote sender derives Account from its own
authenticated credential, replacing caller-supplied Account data. Android local
delivery now passes the already-selected channel through the native adapter.
Presented ordinary permission/question notices are removed only when the loaded
canonical session has a matching completed occurrence and no matching pending
occurrence. Inventory is rechecked against current Home/Account after native
awaits. Missing pending state alone, unloaded sessions, foreign Accounts, and
legacy notices without exact identity prove no settlement. This best-effort OS
presentation cleanup does not write request state or depend on local sending
being enabled.

### Remote-push diagnostics (development)

The push troubleshooting action captures Home, Account, phone token, and an online
machine, then resolves that phone's registration on the captured Home. The
owner-account machine RPC `daemon.notifications.testPush` accepts the existing
registration ID and uses the canonical CLI `PushNotificationClient`; callers
cannot supply an arbitrary recipient or message. Older daemons report the method
as unsupported. There is no new server sender or server endpoint in this line.

The sender reports accepted and failed tickets separately. An exhausted or
terminally rejected send is not success, and a token-lookup failure cooldown
reports unavailability rather than an empty registration list. Ordinary broadcast
delivery retains partial acceptance without automatically resending successful
siblings. A transport timeout leaves the diagnostic unconfirmed and does not
automatically resubmit it. Expo acceptance is service evidence only; phone
receipt and display require separate observation.

## Migration history

Migration source has a stricter authoring boundary than ordinary internal code:

- A migration is **local-only** while it has not shipped in a supported stable or preview artifact. Local-only migrations may be edited, renamed, consolidated, or removed before publication.
- Once a migration ships in a supported stable or preview artifact, its name and bytes are immutable. Correct later behavior with a new append-only migration; do not rewrite, rename, or delete the released migration.
- Shared development branches and `*-dev.*` artifacts are evidence that a development database may need explicit reconciliation, but they do not create a lasting product compatibility obligation. Before the next supported release, their migration source may be corrected or consolidated in place when the final transition is still unreleased.

Before publishing a feature, consolidate local-only migration churn into the smallest clear transition from the published schema to the intended final schema. Do not retain add-then-drop columns, temporary tables, renamed draft identities, checksum aliases, or corrective migrations solely because a developer database applied an earlier draft. Retain multiple migrations only when each step serves a real rollout, backfill, transaction, provider, or mixed-version requirement.

If a persistent development database applied a local-only draft that is later rewritten:

1. back up or snapshot the database;
2. compare its actual schema and migration ledger with the published baseline and intended final schema;
3. prepare a database-specific, reviewable reconciliation procedure;
4. obtain explicit approval before mutating a database that contains retained user or development data;
5. verify the reconciled schema and ledger against the canonical migration set.

The migration edit and its retained-development reconciliation are one work unit. Compare the complete physical schema—not only columns, but also indexes, constraints, and foreign keys—and test the procedure on a current backup or clone after the final migration edit. Any later edit to the migration invalidates earlier checksum/ledger reconciliation evidence and requires the procedure and proof to be refreshed before handoff.

That reconciliation is an operator/development action, not a shipped compatibility path. Do not add runtime checksum exceptions, migration-name aliases, duplicate no-op migrations, or automatic ledger repair merely to preserve unpublished development history.

Keep PostgreSQL, SQLite, and MySQL migrations aligned by intent. Before publication, validate both a clean migration from the published baseline and the approved reconciliation path for any retained development database. After publication, preserve the exact migration history and test upgrades append-only.

### Contributor grants (0.2 development)

The migration creates a separate, database-assigned Contributor sequence and backfills attached legacy grants in grant-date order. For a legacy row that also carried a financial grant, the date comes from the original grant timestamp shared by that row. The migration keeps the historical Supporter rows and their numbers. The plan and public wall count active financial kinds only.

GitHub grants a Contributor pass to an authenticated account after verifying a merged PR in `happier-dev/happier`. Detached codes continue to carry financial sponsorships. A self-hosted server that receives legacy contributor facts from a detached-code lookup assigns the local account its own Contributor number. Billing reconciliation changes financial facts independently and keeps an enabled avatar ring while the account has a Contributor pass.

`GET /v1/account/plan` adds an optional `contributor` object with its number and ISO 8601 grant date. Updated readers accept the retired `supporterKind` value from older servers and normalize that value to null.

### Wallet export (0.2 development)

`GET /v1/account/plan` includes an optional `walletAvailable` object with boolean `apple` and `google` fields based on that server's credential configuration. Clients can hide both export controls on older servers that omit the field.

With the Supporter feature enabled, authenticated `GET /v1/supporter/wallet/apple.pkpass` and `POST /v1/supporter/wallet/google` issue a signed export for the account's explicit `card` selection. The GET accepts the selection as a query parameter and the POST accepts it in a JSON body. An omitted selection prefers an active financial Supporter grant and falls back to a Contributor grant. Missing provider configuration returns `503 wallet_unavailable`. A missing grant returns `404 pass_not_found`. The exports carry the account's profile name and public QR destination. Google Wallet object IDs are scoped to the holder, so a grant transfer produces a new object. Saved passes are snapshots of the issued card.

### Unistyles native bindings (development)

The development UI upgrades Unistyles from 3.2.4 to 3.5.3 and Nitro Modules
from 0.35.6 to 0.37.1. Non-publicdev lanes use the new `0.2.9-native`
runtime train, so this JavaScript cannot be delivered to binaries containing
the previous bindings on `0.2.8-native`. Publicdev retains Expo's fingerprint
policy. Rebuild the native development client after installing these dependencies;
a Metro reload alone cannot update the native bindings. Publish the matching
native build before publishing an OTA update for this train.
React Native's CocoaPods post-install owner marks glog's namespace-fragment
headers textual, so Swift can import Nitro's public Fabric headers without
Clang attempting a submodule import inside `namespace google`.
