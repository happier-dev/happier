# Same-Session Agent transition

One Happier Session keeps its identity and transcript while the Agent running it is replaced. The
product name is **Continue with another Agent**. In current 0.3 development source, mutation enters
through the admitted `session.agent.transition` Account Action; the raw `session.agentTransition`
machine mutation is retired. Inspection and brief preview retain read-only Machine RPC transport.
The admitted transition also carries its source Stop's metadata retirement: the server accepts
the same owner-tuple PATCH as standalone Stop, bound to the transition's exact Session. Inspection
cannot use that mutation phase, and the existing metadata writer retains content and owner access
admission.

> **Release status.** Unreleased. This exists in the current development source of `dev` and
> `../0.2`. Do not describe it as available in a
> stable or preview build. Execution ledger and gate standing:
> `.project/plans/2026-08-15-same-session-cross-agent-continuation/PLAN.md` §12.4/§12.5; QA state:
> the sibling `QA-MATRIX.md`.

## What it is, and what it is not

A transition is a **planned restart of the existing Session runtime with a different committed Agent
descriptor**. It is not a Thread, a segment, a handoff saga, a second queue, a publisher-fencing
project, or a new Session-creation subsystem.

Adjacent concepts with their own owners:

| Concept | Changes | Owner |
|---|---|---|
| Agent transition | the Agent, in place | this page |
| Session fork / replay | creates a child Session | `apps/cli/src/session/actions/lifecycle/fork/**` |
| Session handoff | the owning Machine | `apps/cli/src/session/handoff/**` |
| Model selection | the model on the current Agent | `docs/providers.md` |

An armed Agent, model or source continuation is a submit intent even with a blank composer.
The composer controller supplies the localized `common.continue` prompt through
`resolveSessionComposerSend` when no authored text, attachment or review comment exists.
The original draft remains the compare-clear snapshot, and transition retries retain their
first resolved input. Active dictation keeps its finish/cancel action until it settles.

In current development source, the start-only title preference belongs to the Happier Session,
not each fresh Agent conversation. The shared Protocol title-guidance owner omits initial naming
instructions when Session metadata already has a usable title or legacy name. Native Agent title
initialization uses the same title-presence reader through the canonical `display.title` binding.
Explicit rename tools and ongoing title guidance remain available; created-as-Bot Sessions retain
their conditional persona-name policy.

## Wire contract

In 0.3 development, selecting an Agent in the composer enters
`session.draft.agent.set` with an exact Session composer reference. Agents and MCP
use the same Action to arm the next message; `session.draft.model.set` edits an
already armed choice. The mounted continuation picker owns eligibility and the
Session draft write. Explicit Action demand awaits the inspection owner's exact
selection without opening the picker. An unavailable inspection or stale Account
scope leaves the choice unarmed. Sending later enters `session.agent.transition`.

The cutover HTTP serializer keeps `legacy_v0` requests compatible with the moving
0.2 server: it omits `usageTimingV1` from both the current view and divider, whose
0.2 request objects reject unknown fields. Missing timing remains unknown to Usage.
Envelope-layout requests retain timing through their existing owner patch and
divider. This development compatibility path uses the existing layout discriminator;
it adds no server feature bit or retry after a 400 response.

`packages/protocol/src/sessions/agentTransition.ts` owns the request and coordinator result.
`packages/protocol/src/actions/sessionAgentTransitionActionFamily.ts` declares the mutation Action.
Its input uses the request below without `v`. The composer operation invokes the real UI Action
executor, which selects the Session Machine and admits requester custody before daemon execution.
In 0.3 development, picker inspection uses the read-only `session.continuation.inspect`
Action without switch approval. It accepts either `selection` or `selections`; a batch
returns ordered inspection queries through one Machine batch RPC. The hosting adapter
retains `session.read` authorization and the existing single-target fallback for older
daemons. Inspection never grants transition authority or decides eligibility in the UI.
Action failures retain their typed owner code and use the existing Action failure presenter in the
composer banner. Known refusals preserve the prompt and arm; the canonical Action unknown-outcome
classification still blocks resend until reconciliation. No raw-RPC fallback is attempted.
The daemon's input-permission capability follows its installed Account Action executor; it does
not depend on the retired raw mutation handler. Session-process registration does not offer it.
The transition uses that executor's effective `sessionStop` effect with `lifecycle_control` intent.
An admitted requester therefore reaches the same native Stop owner as standalone Stop, without
another raw Stop RPC to its own Machine or another Action admission. The Stop owner's existing
confirmation predicate still decides when cutover may proceed; transition does not author an explicit-Stop hold.

The request is strict: `{ v: 1, sessionId, expectedCurrentAgentId, selection, input? }`. `selection`
carries `agentId` plus optional canonical `modelSelection`, `acpSessionModeId` and
`sessionConfigOptionOverrides`. Current 0.3 development retains the exact V1/V2 model ref through
armed draft persistence, inspection and cutover. Team refs keep their resource revision and delivery
choice; cutover uses the existing V2 intent writer and Team slot-binding owner. Retained flat
`modelId`/`providerConnectionId` inputs remain readable, requiring a model whenever a connection is
set. Older strict readers reject the canonical field rather than silently dropping its source.
`input` extends the ordinary user-message send request with a
**required** `localId` when present. Ordinary composer continuations retain that exact first input.
In unreleased 0.3, the [existing-Session planner](#existing-session-field-application)
omits `input` from bulk Compose transitions. The coordinator stops the source and commits the target
selection and divider without admitting a message or starting an empty runtime. If the person
submitted text, the planner schedules delivery as a later `session.message.send` stage for that
same Session. An input-free transition uses the admitted Action request id as its correlation
identity. Retrying that cutover under the same id reconciles its existing divider. A transition with
input uses the submitted message's `localId`.

This settings-only form requires matching 0.3 Protocol and daemon readers. The prospective 0.2
frontier still requires input on its raw transition RPC and does not expose the admitted
`session.agent.transition` Account Action; the new flow does not add a raw-RPC fallback.

The result union discriminates on `type` and has four arms:

| Arm | Shape | Meaning |
|---|---|---|
| `accepted` | `{ localId }` | Cutover committed and divider appended; input admitted when supplied. Without input, `localId` is the admitted Action request id. |
| `rejected` | `{ code, sourceEffect: 'none' }` | Nothing happened. Codes: `unsupported_operation`, `forbidden`, `same_target`, `stale_selection`, `target_unavailable`, `source_not_idle`, `source_stop_failed`. |
| `partially_applied` | `{ localId, applied, code }` | A definite partial effect. `applied: 'source_stopped'` (source confirmed stopped, nothing committed; codes `context_unavailable`, `cutover_conflict`) or `applied: 'current_view_committed'` (the Session **is** the target; codes `divider_unavailable`, `target_start_failed`, `input_admission_failed`, `input_rejected`). |
| `outcome_unknown` | `{ localId }` | Genuinely indeterminate. Deliberately carries **no code**. |

`rejected`'s `sourceEffect: 'none'` is a promise, not decoration. Anything that could have touched
the source must not use this arm. `reconciliation_required` was removed as a wire code.

Arm construction is type-gated rather than conventional:
`packages/protocol/src/sessions/agentTransitionEffectStage.ts` exposes an effect-stage ledger
(`SourceUntouched` → `SourceFenced` → `SourceStopped` → `CurrentViewCommitted`) entered through
`beginSessionAgentTransitionEffects`. A handle only offers the arms its stage can truthfully make, so
a `rejected('...')` after a stop is not expressible. `rejectUndispatchedSessionAgentTransition` is
the one escape, for transport failures where the request provably never left the client.

Inspection returns `{ type: 'available', protocolVersion, sameSessionTransition }` or
`{ type: 'unavailable', reason }`. `sameSessionTransition` is the only field. A `nativeReturn`
diagnostic was removed under `AM-24`: it had zero readers on every released channel and cost a
protected-file read plus a `stat()` per offered target on every picker open.

## Configured ACP continuation

The daemon and current-view producers below are implemented in development source.
In 0.3 development, Bulk Compose uses the definition ID for both the requested and
expected current engine. Reselecting every recipient's current engine retains its
settings and sends without a transition. The picker disables switches whose ID
cannot be represented by the existing transition request.

Configured targets use the existing open `agentId`, `acp:<backendId>`, on the request,
inspection batch, armed draft, preview, and divider. Two configurations of the same executable
remain distinct targets. There is no additional wire identity or configured-only RPC on this line.

`resolveSessionContinuationTargetAgent` is the shared inspection/mutation owner. For a configured
ID it resolves the exact definition from the current Account catalog row through the existing
configured ACP engine owner, including launch-environment materialization, before stopping the
source. Bundled targets retain
catalog Sessions-surface inspection. Loading the configured engine is confined to that branch:
bundled inspection does not activate the configured runtime composition path.

The persisted identity owner, `resolveSessionPersistedRuntimeIdentity`, validates the configured
metadata and rejects contradictory Agent evidence or a different `acp:` flavor. Continuation
projects that exact identity onto the existing open ID for currentness and recovery; it does not
broaden the generic Agent metadata resolver. The current-view projector writes the target's
`acpConfiguredBackendV1` and clears the departing provider session identity through the canonical
binding writer. Same-Agent carry retains its own configured metadata.
Immutable `sessionCreationCorrespondenceV1` remains creation provenance, including its original
profile and Saved Secret references. The persisted runtime owner uses its qualified target only
while it addresses the current Agent; after a cutover it resolves the current persisted backend
target without rewriting the original correspondence. This applies to configured and bundled
cutovers alike.

A configured cutover starts a fresh ACP conversation with Happier's conversation-text context.
It neither transfers an opaque ACP session ID from another configuration nor claims that two
configurations of the same executable share a native conversation. Removing a target definition
after cutover does not erase the committed view: retry reconciliation first recognizes the exact
requested ID and preserves the ordinary current-view-committed recovery result.

## The transition divider

`packages/protocol/src/sessions/agentTransitionDivider.ts` owns the whole shape.

- Reserved localId prefix `agent-transition:`; the divider's id is
  `agent-transition:<correlationId>`, using the input's `localId` when present or the admitted
  Action request id for settings-only cutover, which makes the operation idempotent by construction.
- Sidecar key `sessionAgentTransitionV1`, strict
  `{ v: 1, fromAgentId, toAgentId, sourceCutoffSeqInclusive }`.
- `sourceCutoffSeqInclusive` is **required**. It is the transcript-visible input to the bounded
  context pass that outlives the cutover — `replaySeedV1.seedText` is blanked the instant the target
  accepts it — so a divider without it could never explain its own boundary. Native return keeps its
  separate device-local `departureSeqInclusive` lower bound. `0` is a recorded "nothing was carried
  over", not an absence. A sidecar that omits the field fails the strict parse, so the row is not a
  divider at all and degrades to its stored prose through the same path an older reader takes; the
  only writer that ever produced that shape is an unreleased intermediate build of this feature.
- The row rides the **shipped** `type: 'message'` agent-event passthrough arm. No new
  `AgentEventSchema` variant was added, so old readers decode it as an ordinary informational event.
- `readSessionAgentTransitionDividerV1` is the single reader, and it requires **both** halves of the
  divider's identity: the reserved outer `localId` and a strictly valid sidecar. The sidecar alone is
  not proof — its key name is writable by anyone who can post an agent event, so a sidecar-only
  reader would let an authorized session writer silence their own row and manufacture an attribution
  boundary the transition never made. The reserved prefix is what makes the answer trustworthy,
  because every generic ingress refuses it (below). Nothing re-parses the shape.
- `readSessionAgentTransitionDividerFromStoredRecordV1` layers the record-wrapper checks
  (`role: 'agent'`, `content.type: 'event'`) on top of that same reader; it is not a second reader.
- Rendered by `apps/ui/sources/components/sessions/transcript/agentTransition/AgentTransitionDividerRow.tsx`
  through `TranscriptSeparatorRow`, not through the generic event arm.

### The reserved prefix is an ingress boundary

Only the transition owner may write a reserved-prefix localId. Guards are in place at every writer
that can reach the transcript — observed in `apps/server/sources` at
`app/api/routes/session/registerSessionMessageRoutes.ts`, `app/api/socket/sessionUpdateHandler.ts`
(two sites), `app/session/pending/pendingMessageService.ts`,
`app/api/routes/session/pendingRoutes.ts`, and `app/session/sessionTranscriptWrite.ts`.

The last of those was a reproduced defect (`AM-19`): a `sessionShare`
collaborator at `edit` level forged a reserved localId through `/transcript/import` and received
HTTP 200 in both plaintext and E2EE, which would have let a non-owner permanently deny continuation
on any Session they can edit. The fix lives at the canonical historical-batch writer
`sessionTranscriptWrite.ts`, not at its HTTP adapter, because that writer has two callers.

**Enumerate reserved-prefix ingresses by writer, not by route.**

## Cutover: two transactions, on purpose

`apps/server/sources/app/session/agentTransition/applySessionAgentTransitionCutover.ts` is the
server owner. It does two things in sequence, not one:

1. `commitSessionAgentCurrentView` — one narrow transaction: owner access, `archivedAt = null`,
   `active = false`, metadata and version CAS, clearing the current runtime-activity and
   source-runtime-request projections, and — when the target's Team defaults resolved — writing the
   target's Session Team slot bindings (`teamCredentialBindings`) through the canonical binding owner
   (`writeSessionTeamCredentialBindingsInTx`). The cutover is the transition's one Session switch
   mutation, so the witness the Home admits Team credential use through is accepted by the same
   owner that writes it at Session create (lane 10 child 01 principle 3). A refused binding aborts the
   transaction: neither the target view nor the witness commits (`400`, `effect: none`).
2. the divider, appended through the canonical message owner `createSessionMessage` as an ordered
   idempotent write.

Current development source also clears the departed Agent's current turn and runtime-issue
projection in that transaction, advancing the previous observation timestamp in the runner's
clock domain. The canonical current-view publisher carries that clear in the same event as the
target metadata for both layouts. Historical turn rows retain their failures; late historical
bookkeeping cannot restore them as current. An exact retry leaves the target's new state intact.

The split is deliberate and must not be "fixed" by writing the divider inside the transaction.
`writeSessionTranscriptMessageInTx` already exists with two in-transaction callers, so the argument
is **not** that atomicity would need a new extraction. The argument is that a raw in-transaction
write bypasses eight behaviours `createSessionMessage` performs, all verified exercised: session
edit access, stored-content admission for the Account's encryption mode, hosted write authority,
message-role resolution, the activity/ready projection, participant change cursors, the read-cursor
advance and badge accounting that keep the divider from minting a phantom unread, and the
publication inputs the route emits — plus non-trusted localId reconciliation.

**Publisher fencing is not among them.** Fencing runs only on the trusted-provenance path, which
this write cannot use: it compares against a *current* Session publisher, and the source publisher is
gone by the time the cutover runs. Anyone re-defending the split argues those eight, never fencing.

A missing, conflicting, unreadable, or unverifiable divider after a committed view is one real
partial state: `partially_applied / current_view_committed / divider_unavailable`. The owner keeps
the storage-specific evidence internally; it does not become a second public recovery policy.

Idempotency survives because the message owner catches the `(sessionId, localId)` unique violation
and reconciles on the non-trusted path too — **overwriting on differing content**. That is precisely
why the service pre-checks rather than letting the constraint protect it.

## `attentionImpact` is derived, never persisted

`SessionMessage` has no `attentionImpact` column and no migration creates one. Every read re-derives
it from content, so a write-time "this row is quiet" value could never have worked.

The decision lands once, at the shared protocol owner `agentEventAttentionImpact(event, localId)`
(`packages/protocol/src/sessions/messages/transcriptRawRecordV1.ts`): a row whose
`readSessionAgentTransitionDividerV1` succeeds resolves to
`SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT`. Both re-read resolvers delegate there —
`resolveMessageAttentionImpact` on the server
(`apps/server/sources/app/session/messageAttentionImpact.ts`) and the client resolvers in
`apps/ui/sources/sync/domains/messages/messageUserAttention.ts`.

Three properties are load-bearing:

- `localId` is a **required** parameter, so the compiler proves every re-read supplies it. The
  exemption needs the reserved localId as well as the sidecar; without it, any authorized session
  writer could silence their own message by adding the sidecar key.
- the exemption is conditioned on a **valid** strict sidecar, not on `type === 'message'`. Adding
  `message` to the type-keyed no-attention set would silence every passthrough event.
- a malformed or wrong-version sidecar is **not** silenced. It stays attention-bearing.

The deciding test is client-side, over the canonical unread/meaningful-activity fold. A server-only
assertion passes while the product regresses.

## Historical Agent attribution

Owner: `apps/ui/sources/components/sessions/transcript/attribution/sessionTranscriptAgentAttribution.ts`.

`buildSessionTranscriptAgentAttributionIndex` walks the transcript once, collecting divider
boundaries through the single protocol reader. `resolveHistoricalAgentIdAtSeq` places a row strictly
after a divider with its `toAgentId` and a row at or before the earliest divider with that divider's
`fromAgentId`. Everything else returns `null`.

`null` means **keep the live answer**, not "render nothing" — every consumer falls back to its
existing live-metadata resolution, so an unswitched Session behaves exactly as before. The
no-divider index is a shared frozen empty object so an unswitched transcript never invalidates a memo.

**No per-turn Agent evidence is read** (`AM-17`). A turn-based tier was rejected on data, not taste:
`dev` persists `turn.agentId` server-side but has no hydrated client read (no `sessionTurns` field on
`Session`; the live-socket and warm-cache paths carry only `rollbackEligibleTurnStarts`), so a
turn-based resolver would attribute correctly after a cold fetch and then silently degrade to neutral
after any live update. `../0.2`'s `SessionTurnV1` has no `agentId` field at all.

**The one documented bound:** divider-boundary attribution is exact for every row written in the
ordinary flow, but a source row the canonical writers accept *after* the divider sequence — the
stop/cutover race — falls on the target's side and is attributed to the **target**. That is an
accepted approximation recorded at the resolver and pinned by a fixture that deliberately places such
a row in `targetAgentSeqs`. Do not rediscover it as a defect or answer it by rebuilding attribution.

## Runtime flow and its ordering rules

`apps/cli/src/session/agentTransition/sessionAgentTransitionCoordinator.ts` owns the daemon-side
sequence.

**The Session's recorded machine is NOT a gate.** Neither the mutation nor the inspection refuses a
Session because its recorded `machineId` names another machine, and that removal was deliberate. A
machine id is only a PROXY for "can this Session be continued here", and every failure the gate
claimed to prevent is already detected by the component that actually knows: `requestSessionStop`
finds no local process for a Session that is not here and reports it, the per-Agent native-return
record is DEVICE-LOCAL so its absence already degrades to a full replay, the cutover is server-side
and machine-agnostic, and activating the target on this host succeeds or fails loudly. The proxy was
wrong in both directions — it refused a user who had legitimately moved a Session to this host, while
still admitting a same-id Session whose vendor conversation had been deleted — so it removed real
capability to prevent nothing, and it cost one Account-scoped machine-replacement read per inspected
target.

The user's machine-replacement ruling — replacing a machine must not strand the Sessions the previous
one hosted — therefore holds **by construction** in this path: nothing here can refuse a replaced
machine. Session rows are never re-homed, so a recorded host stays the predecessor forever, and that
no longer matters.

The inactive goal, catalog and usage-limit controls keep their own locality gate
(`resolveMachineControlLocalityProof`, `apps/cli/src/session/machineControlLocality.ts`). That is a
different question: those controls read and write the Session's WORKSPACE FILESYSTEM and vendor
config, so a daemon that is not the host would answer from its own filesystem — silently and
plausibly wrong — rather than fail loudly.

A not-here Session reaches the stop and comes back `not_found`. Since `AM-27` that is no longer
`outcome_unknown`: the stop owner classifies it, and when the canonical Session row is observed
inactive it reports the confirmed `already_stopped` arm, so the transition proceeds normally. The
fix is at the stop owner, not a machine guess in the coordinator.

1. **Preflight, no source effect.** Transport resolve, session match, not archived, owner-metadata
   decrypt (failure is `forbidden`), external/linked-session exclusion,
   already-target reconciliation, currentness (`stale_selection`), target catalog and model
   resolution (`target_unavailable`), the target's connected-service binding from the Account's
   stored default through the one spawn-defaulting owner (a durable Team default that no longer
   resolves on the Home is `target_unavailable`, never a silent native launch), idle wait
   (`source_not_idle`).
2. **Quiesce and stop.** A live source takes an input fence before `requestSessionStop` and
   reopens that fence on a pre-stop exit. An inactive source goes directly to the same stop
   owner after the pre-stop read confirms it is still inactive.
3. **Context.** Native eligibility is resolved before the brief; the bounded activation brief is
   built; `unavailable` is `partially_applied / source_stopped / context_unavailable`. An empty
   source is `available` with a `null` seed — collapsing it into `unavailable` stopped a fresh
   Session and then failed the transition.
4. **Cutover.** Seal the target current view, call the server owner with the target's Team slot
   bindings the defaults owner resolved in preflight, retry a `version-mismatch` exactly once by
   refetch-and-rebuild; a second loss is `cutover_conflict`.
5. **Custody, then activation when input is present.** Settings-only cutover settles after
   clearing any admission fence. A transition request with input proceeds to custody and activation.

### "Confirmed stop" has an exact meaning

Confirmed is `isSessionStopConfirmed(stop)`, the predicate exported beside `SessionStopResult`. The
coordinator never reads `stop.stopped` or a status string itself: liveness is one fact with one
owner, and the transition consumes that owner's answer. Nothing on the target side happens before it
is true. Four mappings, and the second one is the easy mistake:

- resolution failed before any stop attempt (`session_not_found`, `session_id_ambiguous`,
  `session_lookup_timeout`, `unsupported`) → `rejected('source_stop_failed')`. Nothing was touched.
- **unconfirmed** (`physical_stop_unconfirmed`, `stopped_projection_unconfirmed`,
  `stopped_cleanup_incomplete`) → `outcome_unknown`. The source may already be gone, so
  `rejected`'s `sourceEffect: 'none'` would be a false promise, and `partially_applied` would be
  equally untruthful because no cutover occurred.
- **confirmed** — `stopped: true`, or `already_stopped`. Both mean the canonical Session row was
  observed inactive: the first after signalling a runtime, the second after finding none to signal.
  A cold Session is stopped, and treating "no runtime exists" as "could not determine" is what made
  it permanently untransitionable (`AM-27`).
- thrown or `null` → `outcome_unknown`.

The unconfirmed cases are derived from `SessionStopOutcomeSchema` and filtered through
`isSessionStopConfirmed` rather than listed, so a new outcome cannot silently fall into the wrong
arm in either direction.

### Custody precedes activation

`AM-13`: input custody is taken immediately **after** cutover and **before** target activation.
`sendSessionMessage`'s invariant is enqueue-then-resume, so activating a runtime with no durable
Pending row behind it creates unrecoverable work if anything fails in that window.

This is not the removed held carrier. The carrier was cut because a durable row existing *before*
cutover could be claimed by the source; after cutover the source is terminal and the Session already
is the target, so only the target can claim it. The daemon holds the input snapshot only from RPC
receipt to post-cutover enqueue.

Admission goes through the ordinary owner in both trees — `sendSessionMessage` with
`resumeInactiveSession: false`, so custody lands before the runtime starts. The trees differ in
shape, not behaviour: `../0.2` extracted `apps/cli/src/session/services/admitSessionUserMessage.ts`,
while `dev` calls the same owner through the coordinator-local `admitExactInput`. Neither is a second
admission decision-maker, and neither tree should grow one.

## State disposition

The transition calls `projectCurrentAgentSessionView` with `agentScopedCurrentState: 'clear'`. The
projector, its `carry` / `clear` policy, and the one-flat-vendor-key rule are documented in
`agents-catalog.md#session-current-agent-identity-one-flat-vendor-key`; do not restate the key list
here or in a third place.

Two dispositions are easy to get wrong and are worth naming:

- **Permission intent carries.** It is Session-global Happier safety intent, not Agent state. A
  transition must never quietly loosen it.
- **Archive state is untouched.** It is user intent. The source stop must leave the Session inactive
  and resumable, which is why archive-on-termination was removed at the termination-archive owner
  rather than suppressed locally (`AM-1`).

- **Work state is captured before it is cleared.** `sessionWorkStateV1` has two clauses in §8, and
  they belong to different owners. The coordinator's brief builder is the last reader of the source
  view before the cutover, so it reads the snapshot through `readSessionWorkStateV1FromMetadata`
  (`readDisplayableSessionWorkStateV1` in `../0.2`) and hands it to the replay owner as
  `workState`; the projector then drops the field. The items are a structured projection rather than
  transcript prose, so without the capture the in-flight plan is deleted at the cutover and the
  target continues the same Session unaware of it. This was half implemented — clear only — until
  2026-08-17 (`F-10`).

  Because the projector clears the field and the arriving Agent republishes into the same durable
  key, the capture is only possible from the departing Agent's own current view. The brief owner
  therefore takes that view as an explicit `departingAgentCurrentView` input — separate from the
  Session-global metadata it also reads — and reads the work-state snapshot and the departing
  Agent's native log path from nowhere else. The read-only rebuild behind the transcript card
  (`session.agentTransition.briefPreview`) passes `null`, because after the fact those keys hold the
  CURRENT Agent's live values and nothing per-boundary distinguishes them: the divider records only
  the cutoff and the Agent pair. Both components are therefore OMITTED from a rebuild rather than
  approximated, and the card's own reconstruction notice states the omission.

## Context handed to the target

The brief is built by the existing replay owner: `resolveReplaySeedDraft` →
`buildHappierReplayPromptFromDialog`, with `kind: 'same_session_agent_change'` and strategy
`recent_messages`. `summary_plus_recent` is deliberately excluded — it would start an LLM summary run
in a window where the source is already stopped and the user is waiting.

The current development Replay budget owner derives the writable preference minimum from the
smallest complete structural seed and one transcript line. The renderer consumes those same
structural literals; it reserves no guessed amount for future references. Stored preferences below that minimum
read as the default; retained positive integer wire hints remain readable. No provider-sized ceiling
is inferred. The transition composes its seed using the Account's
`sessionReplayMaxSeedChars`, falling back to `configuration.replaySeedMaxChars` when no usable Account
budget is available; unlike fork, its request carries no `maxSeedChars` override. A legacy explicit
`recentMessagesCount` bounds the aggregate dialog independently of the transcript API's 500-row page.

The machine's operator cap remains authoritative at dispatch:
`configuration.replaySeedMaxChars`, from `HAPPIER_REPLAY_MAX_SEED_CHARS` (default 120 000). Its configured
usable integer is kept unchanged; an undersized operator setting uses the default. The seed's own
framing and the required current-input context frame
count inside the **same** total; `fitHappierReplaySeedWithinTotalBudget` refits a sealed seed to the cap
in force at dispatch. Final dispatch and replay fitting share the same context renderer, including
references, selected typed evidence, browser context, provenance and review notes. This is the
existing replay operation's budget, not a mention or model-context ceiling: required current context
is never truncated or refused to satisfy it. The transcript tail gives way; if no seed fits, current
input still dispatches intact and the seed remains unsettled for the next dispatch. Without a
selected-model context-window contract at its canonical owner, the Provider's own limit and error
apply. During composition, a nonempty
source whose structural frame and transcript cannot fit returns `unavailable` with the typed
`seed_budget_too_small` reason, which the spawn recipe reports as a budget refusal; only a genuinely
empty source returns `no_source_dialog`. No fixed minimum can establish feasibility for every frame
and reservation.

The strict owner-metadata envelope carries the sealed seed without a separate `seedText` size clamp.
The containing ciphertext and HTTP request admissions still apply; neither Account mode nor key
ownership changes. These are development source contracts, not released or loaded-daemon certification.

That replay total is counted in **UTF-16 code units**, and
`packages/agents/.../happierReplayPrompt.ts` owns the unit: every length it measures and every slice
it takes is `String.prototype.length`. Dispatch measures the actual rendered required context in
that same unit, including its separator. There is no fixed reference reservation or separate
reference-character charge. The former 2,000-character mention caps and their derived reservation
were removed under the owner's 2026-11-10 correction and the standing no-invented-limits ruling;
the cited D-27 concerned Claude UI synchronization, not mention context.

Refitting can give transcript space to the actual current context or to a smaller dispatching
daemon budget. A fork or UI `maxSeedChars` may be larger than this daemon's `replaySeedMaxChars`, and
because a sealed seed retires only on provider acceptance it also outlives a daemon restart — so an
operator who lowers `HAPPIER_REPLAY_MAX_SEED_CHARS` makes the next dispatch of an already-sealed seed
give way to the new, smaller total. That is the guard working rather than a defect: obeying the cap
in force at dispatch is the point of the cap, and pinning the sealing-time value would let a stale or
larger per-request budget defeat the limit the operator set. No reservation can pre-empt it either —
the sealing daemon cannot reserve against a cap that does not exist yet.

Keeping the frame whole while deleting the rows it names would tell the target Agent it already holds
messages that were dropped on the way out, and it would page *before* them — skipping them for good.
**So the frame makes no claim about the body.** The `More history:` block keeps only what no deletion
can falsify: which Session holds the transcript, and where the source Agent's native log is. The
range-bearing lines — `Already inlined below: … seq A to B.`, the paging anchor, the rendered cursor,
and the re-request note — are emitted at the **head of the `Recent transcript:` region**, above every
line they name. Both truncators keep a *suffix* of that region and drop oldest-first, so the claim
survives only when every row it names survived, and is deleted with them otherwise. Degrading to no
claim is the safe direction: the target no longer knows what it already holds, so it re-reads a tail
it has — costing tokens, stating nothing false. Reconciling the two after the fact was attempted
twice and is not the mechanism; the second attempt restated the claim onto "the newest inlined seq",
a row the sealed text cannot prove is still present.

Placement alone is not the guarantee, because placement only constrains the *fit*. The claim is also
**verified at render time**, immediately before it is emitted: every row the span names must be
present in the lines below it, **whole** and in order, each matched by its entire rendered line. The
rows it checks are not only the ones the span *names*. The target pages **backwards** from the span's
oldest end, so every row of the pointer's own Session at or above that cursor is one paging can never
reach — including a row lying *above* the span, which the span names nothing of — and it must be
present below on the same terms. Rows below the cursor are exempt, because paging reaches them — but a
row whose `seq` the retrieval never knew is exempt from nothing, because nothing places it relative to
the cursor at all; it has to be present below whatever the span says, and when it is not, the span is
refused even though every numbered row it names is there. Each row is also matched only against the
lines of **its own seq space**: two Sessions can render byte-identical turns, and a foreign copy
standing in for a dropped own row is the same permanent skip. If any is missing or clipped, the claim
is not emitted and the pointer degrades to the no-range
wording — `None of that transcript is inlined below.` plus a cursor that starts at the newest
message. This is what closes the builder's own clip: when the newest turn alone overflows the region
the builder keeps a marked fragment of its TEXT and still counts the row kept, so the span would
otherwise name a message the seed truncated, and the target would decline to re-fetch it. The check
is deliberately indifferent to *which* step clipped, so a future step that clips cannot reopen this.
It cannot see what it is not given: rows the bounded retrieval never fetched are outside the span by
construction, and the dispatch-time refit runs after the seed is sealed — there the suffix rule above
is the mechanism, and it holds because the claim block survives the refit only when the body was not
trimmed at all.

The three range-bearing **openings** are reserved scaffold markers in their own right —
`Already inlined below:`, `To read older context, page BACKWARDS from seq `, and `Requesting seq ` —
and untrusted content the **frame** renders containing one is defanged exactly as `Recent transcript:`
is. The reservation is charged by SLOT, not by position. A replayed turn always carries its `User: ` /
`Assistant: ` label and so cannot open a line — a reserved sentence inside one is prose, and it is
delivered byte-identical, because mangling real context to prevent nothing costs as much as the
forgery would. The summary and the pinned last user instruction are rendered **unlabelled**, one
escaped line each, and both are transcript-derived: without the reservation either block can *be* a
range claim the target Agent cannot tell from the framer's own. The Session title and the work items
sit behind their own prefixes and could not open a line either, but they are defanged as well, because
they render *before* the transcript marker and the dispatch-time split finds that marker by scanning
the seed rather than by matching a line. All three openings are reserved because they carry the same
statement in three grammars — the span, the cursor that moves onto it, and the note that its text is
already inlined.

Three consequences worth knowing. The span scan starts at the **newest** row and stops at the first
row that *declares* another Session; if any row it reaches is unnumbered, or does not ascend with its
turns, the window claims **no range at all**. Rows above that declared break are never examined by the
scan, so `[own@5, own@3, parent@9, own@40, own@41]` claims `40 to 41` — only `40, 41` are scanned, and
the render-time check above is what covers what lies above the break. And a fork chain, which concatenates rows from more than one Session — each with its
own seq space, and able to ascend straight across the join — claims only the **newest unbroken run of
rows in the Session the retrieval pointer names**, because one `A to B` span over two spaces promises
rows the seed never carried. A row says which space its `seq` belongs to; undeclared reads as the
pointer's own, which is the window every single-Session retrieval builds. And a seed sealed
by the *predecessor* layout, which put the claim in the frame, has that claim **removed** rather than
rewritten when the refit deletes rows; the native-log line survives, because it states nothing about
which rows are inlined.

The departing Agent's work state is a segment of that same total, rendered by the seed builder as a
`Work state:` block ahead of `Recent transcript:` — one escaped line per item carrying only kind,
status and title. It is bounded to a quarter of the cap so it cannot starve the tail, drops whole
lines with a marked omission when it does not fit, and lives in the frame, so the dispatch-time fit
keeps it while transcript lines give way. `Work state:` is a reserved scaffold marker: frame-rendered
untrusted content that contains it is defanged like `Recent transcript:` and `Summary:`.

The seed retires on provider **acceptance**, not composition, so a rejected or cancelled first
dispatch does not lose the context.

Acceptance and retirement are two writes, and only the first is durable at the moment it happens.
The provider's acceptance settles the Pending row through the incumbent durable delivery path;
retiring `replaySeedV1` is a separate metadata write that can fail, and the hold that retries it is
runtime-local. So the seed records **which Pending row it was composed into** —
`replaySeedV1.dispatchedToLocalId`, written before dispatch — and the next admission asks the
Pending owner whether that exact row reached provider-accepted resolution. Accepted completes the
lost retirement; rejected, blocked or still-owed leaves the seed live for the next dispatch; an
unreadable durable status withholds the seed for that one input rather than guessing either way.
This is not a second acceptance fact: the association records only where the seed went, and
`readDurableProviderInputAcceptanceV1` reads the exact transcript message's explicit
`provider_accepted` delivery resolution and the server's Pending projection. Host admission
already publishes the user row; that row's presence or a `manual_handled` resolution does
not establish native acceptance. An input that is accepted after the dispatch-time refit dropped the
seed releases the association first, so that acceptance cannot retire a seed it never carried.

While a retirement keeps failing, no further provider input is admitted. The park wakes on queue
growth, on the incumbent Session metadata/reconnect wake, or on shutdown, and each wake grants
exactly one retry. The metadata wake is what makes an already-queued follow-up recoverable: queue
growth alone required yet another prompt to arrive before the blocked one could dispatch.

## Feature gate

`sessions.agentSwitching`, server-represented, `defaultFailMode: 'fail_closed'`, depends on
`sessions`. Catalog: `packages/protocol/src/features/catalog.ts`.

The server producer is `resolveSessionAgentSwitchingFeature`
(`apps/server/sources/app/features/sessionAgentSwitchingFeature.ts`), registered in
`serverFeatureRegistry.ts`, reading
`parseBooleanEnv(env[FEATURE_ENV_KEYS.sessionsAgentSwitchingEnabled], true)` —
**enabled by default**, with `HAPPIER_FEATURE_SESSIONS_AGENT_SWITCHING__ENABLED` as an operator
opt-out. The registry is resolved at process start, so a change needs a server restart.

Default-on and fail-closed are orthogonal and both correct here: a server that answers advertises
`true`; a missing or malformed bit resolves to the disabled default on the client
(`DEFAULT_GATE_DISABLED`). `sessions.folders` has the same combination.

**Authority is the server's.** The bit travels by the ordinary server-feature propagation every
other server-represented feature uses, so an operator who disables it on a server disables the
feature for the clients and Accounts of that server. There is no user toggle by design
(`settingsToggle: undefined` in the UI feature registry) and no per-Account switch.

**Enforcement reach.** The gate is enforced at the server boundary, not only at the client call
site. `registerSessionAgentTransitionRoute` carries
`createServerFeatureGatePreHandler('sessions.agentSwitching')` — the same shared gate every other
server-represented route uses — so a server whose owner sets the opt-out answers the cutover with
`404 { error: 'not_found' }` and the lifecycle mutation never runs. The cutover route is the only
place the switch becomes durable, so that one gate is sufficient to refuse the operation; the UI
still hides the surface from the same propagated bit, and a direct non-UI caller is refused rather
than served.

The daemon should still evaluate the feature decision **before it stops the source Agent**, so a
disabled server produces a clean refusal instead of a stopped source and a refused cutover. That is
a caller-side preflight over the same server bit, not a second decision-maker: the route remains the
authority.

This gate previously had **no producer at all**, so `readServerEnabledBit(...)` returned `false` in
every deployment, permanently, and the in-session rail never rendered. Registering an id in the
catalog is not enough — a server-represented gate needs a resolver in the server registry.

## Device-local native return

Returning to an Agent used earlier in the same Session resumes that Agent's own native session
instead of starting fresh, and the replay it is handed carries only what happened while it was away.

`AgentNativeResumeIdentityV1` is `{ v: 1, vendorResumeId }` — the Agent's own conversation id, in its
catalog's terms, and nothing else. There is deliberately **no continuity proof and no pre-check on
the recorded id** (`AM-24`): a dead id fails LOUDLY at the first turn — Claude raises
`ClaudeAgentSdkResumeIdentityMismatchError` and Codex's `thread/resume` throws with no fresh-start
fallback — so there was never a silent-zero-context path for a gate to prevent, and the gate was a
second decision-maker for a question the ordinary resume path already answers. It was never general
either: 15 Agents declare vendor resume and exactly one declared a proof field, so the canonical
Codex→Claude→Codex round trip had no gate at all. Whether a recorded id may be resumed **at all** is
still delegated to `evaluateVendorResumeEligibility` against the same projected target view the
cutover commits — that owner carries the launch-mode and account-enablement rules, which are not
proof. It is consulted on the RETURN only: those rules are transient and reversible, so they may
decide what this machine will launch now and must never decide what the departing Agent left behind.
The local record can keep Codex's backend mode. Eligibility and the committed target view use the
same selection so Codex can resume the conversation with the backend that created it. Older
records remain readable without the mode.

Separately and still live: the Agent's own **session-log path**. It is catalog-declared (Claude's
`resume` config names `claudeTranscriptPath`) and published into Session metadata by the Agent's
runtime alongside the id whose conversation it names. It is a POINTER the handoff brief offers the
successor Agent so it can read what the predecessor wrote — existence-checked before it is printed,
because Agents prune and rotate logs — and it gates nothing. The declaration's key name is
predecessor vocabulary awaiting a generated-projection rename; see `AgentResumeConfig`.

Two dedupe owners for one concept caused the id/path pair to be dead on arrival once:
`agentSessionTurnInvariant` deduped `provider-session-id` on the **id alone** and dropped Claude's
same-id republish carrying the path before the pair-aware subscriber ran. Both owners now dedupe on
the pair. It is proven for the SDK launch mode only and has no live evidence.

### Connected-account continuity

Once you arm another Agent, the composer account picker chooses the destination
login. The engine picker uses that choice for model and configuration discovery.
The daemon admits an explicit connected login through the usual credential owner
before stopping the source. A definite refusal leaves the composer and chosen
login editable.

A departure records the effective connected profile and local materialization
identity alongside the conversation. On return, the native-return owner uses the
same conversation and home only when the resolved destination bindings name
those profiles. A different profile, a pool whose member is unresolved, or an
older record without connected-account evidence uses a fresh conversation with
the full bounded replay. The stored reader accepts the bundled service keys
written by 0.2 and normalizes them to their qualified 0.3 keys.

### The delta boundary

The record also carries `departureSeqInclusive`: the transcript head the Agent had already seen when
it left (`AM-26`). On a native return the coordinator hands that bound to the brief, which threads it
to `hydrateReplayDialogFromForkChain` as owner-local `afterSeqExclusive`. The hydrator must page
backward with `beforeSeq`; the server route rejects `beforeSeq` and `afterSeq` together. It therefore
filters returned rows at or below the lower bound and terminates its cursor there rather than adding
a second range API. Reaching the bound is natural termination: `reachedSourceStart` stays `true`,
because a seed that reported it as a truncation would tell the returning Agent that history is
missing when nothing is.

The head is captured **before** the source stop, not after. The two numbers differ, and the asymmetry
decides which one is safe: a row that lands between the pre-stop instant and the confirmed stop may
never have reached the departing Agent, so an over-estimated boundary skips it PERMANENTLY, while an
under-estimate costs one re-replayed turn. The divider's `sourceCutoffSeqInclusive` is the post-stop
head and is deliberately a different number.

Starving a FRESH target is structurally impossible rather than merely avoided: the bound can only
come from that Agent's own departure record, and a target that never ran in this Session has none.

**The boundary advances only after strict native-identity acceptance (`REQ-STATE-03`).** The capture
is still taken before the stop, but its cutoff advances only when the provider accepts the requested
resumed identity — including an activation with no replay seed. Prompt transport and seed retirement
are related lifecycle facts, not proof that the requested native identity was accepted. A failed
strict return leaves the earlier cutoff unchanged and invalidates that identity so it cannot be
recaptured as valid for this Session and Agent.

No proof file, liveness probe, read-back, TTL, generation, or second native-session registry is
added. Covered by `QA-T-20`.

**Launch policy is a RETURN decision.** The capture records a structurally valid identity regardless
of Account settings; whether this machine may resume it is decided on the way back, by the same
`evaluateVendorResumeEligibility` owner the ordinary inactive-resume path consults. Evaluating it at
capture wrote `identity: null` for an Agent the user had temporarily disabled — deleting the only
copy of that continuity, which re-enabling the Agent could not recover.

`../0.2` carries the same record and the same delta boundary, written byte-identically so one
machine's `~/.happier` round-trips between the two CLIs.

### The machine-local record

Store: `apps/cli/src/session/handoff/metadata/localSessionHandoffMetadataStore.ts`.

- Path `<activeServerDir>/session-handoff/agent-native-resume/<sha256(domain\0sessionId\0agentId)>.json`,
  domain-separated with `happier.local-agent-native-resume.v1`. Filenames carry no Session or Agent
  id; the plaintext keys inside are re-verified against the request.
- Written through `writeProtectedLocalStateFileAtomic` — directories `0700`, files `0600`, forbidden
  bits `0077`, tmp+rename, corrupt → `null` (fresh start, never a silent replace). The write reports
  nothing back: every read `safeParse`s, so a partial file already reads as absent, and both callers
  of the previous boolean discarded it (`AM-24`).
- Never uploaded, never Account material, not portable to another device — a vendor session belongs
  to the machine that ran it, so an id recorded here cannot be resumed anywhere else. That is scope,
  not secrecy (`REQ-PRIVACY-01`, narrowed by `AM-25`).
- The record requires `v`, `happierSessionId`, `agentId`, `vendorResumeId` and
  `departureSeqInclusive`. It can also carry `auth` and Codex's `codexBackendMode`.
  A record without a departure sequence uses a fresh target and the full replay.
- NOT discarded after the target starts (`AM-24`): a discard was not observable, and it was not GC
  either since nothing sweeps the directory. What makes that safe is that the id and the bound are
  written by the SAME departure, so a failed capture leaves both halves stale together and the replay
  bound is stale-LOW — a stale record OVER-covers and can never skip history.

## Armed composer settings and input permission

The in-session picker owns the armed continuation selection. `SessionView` projects its canonical
Agent target into `AgentInput` and the connected-services auth hook; the source runtime remains the
owner of the current-Agent rail, status, recovery and quota. Permission choices use the armed Agent's
presentation, while their writer remains the Session-global permission owner. The source runtime's
standalone model, mode, config and MCP editors are omitted while armed; target selection is edited in
the existing Agent detail. The canonical destination decision precedes source busy-send preflight;
an eligible armed destination bypasses that source-runtime choice. Other routes retain their existing
preflight and refusal policies.

The picker's `resolveSessionAgentContinuationEligibility` preserves checking and indeterminate
inspection states separately from a positive refusal. Failed reads and an unavailable inspection
operation keep candidate Agents visible and disabled across closing and reopening; their reason
is supplied on the row as well as in its detail data. Only an established refusal can settle a
target as unavailable. Later feature/catalog readiness can reveal alternatives in an already-open
picker. These presentation states never authorize a transition; only an eligible target can arm one.

Online Machine presence and `METHOD_NOT_AVAILABLE` do not establish a CLI version mismatch:
RPC discovery can fail independently. The shared Protocol presentation owner reports an
inconclusive check rather than recommending an update. Closing the picker releases inconclusive
inspection answers, so reopening explicitly retries them; settled positive answers and refusals
are retained. The selected Agent's routing hint also distinguishes a failed read from an answered
unavailable order and explains its existing close/reopen retry. Neither path polls.

Target auth is a read-only preview of the configured Account purpose defaults, resolved through
`resolveAgentConnectedAccountPurposeDefaults` and projected with the existing binding owner. Requested
profile, group and Team resource identity is preserved when unavailable. Team preview readiness uses
`buildConnectedAccountPurposeTargetChoices`, including current resource witnesses, privacy and
purpose eligibility; an eligible future Session resource is distinct from an operation probe. Model
and config probes carry the same exact requested binding and cache identity. Sessionless Team probes
refuse at the CLI connected-services preflight owner because Team authority requires an admitted
Session; they must not silently probe Native or a personal Account instead.

The first submitted input retains its canonical provider-neutral `input.meta.permissionMode` in the
existing draft submission snapshot. Before retaining a first submission or dispatching, a changed
draft-only permission intent requires the machine's live `tool.sessionAgentTransition` capability to
return `data.supportsInputPermissionIntent === true`. Released unknown-capability responses refuse
locally without stopping, submitting or clearing the arm and draft. Malformed responses and transport
errors are indeterminate, rather than evidence that an upgrade is required. Canonically equivalent
aliases need no transfer capability: a compatible older daemon may apply the latest committed
Session-global policy, including an immediate permission edit made while stopping. The retained first
wire input remains frozen on retries; this does not promise frozen effective permission on that older
admission path. The released `cli-v0.2.14` contract and the coordinator's post-stop metadata-sealing
test establish this compatibility boundary.

A definitive transition refusal with `sourceEffect: 'none'` releases the matching issued submission.
The person can edit the draft and the armed choice and try again. An uncertain outcome retains the
issued snapshot for reconciliation.

Supporting CLI admission honors the explicit canonical input intent after cutover. Once canonical
input custody is observed, `Sync.publishNextPromptPermissionModeAfterAdmission` applies the existing
`next_prompt` publication policy shared with ordinary sends. It publishes the admitted frozen intent
only while the Account/server lifetime and the same local permission selection remain current. A
newer different local selection stays pending. The existing metadata writer rechecks that guard while
acquiring and publishing the owner tuple; best-effort publication does not delay arm cleanup or turn
an already admitted message into a rejection.

### Existing-Session field application

In unreleased 0.3, Protocol owns the field-application map in
`existingSessionFieldApplication.ts`. It describes whether a field travels
with the message, through a settings Action or through a same-Session
transition, and identifies fields available only for new Sessions. Workflow
reuse applies its own policy to the shared map and input builders.

`planExistingSessionChanges` turns pending edits into ordered stages grouped
by Action and operands. Bulk Compose keeps other pending fields when the Agent
choice changes. The Skills/MCP preview uses each recipient's effective Agent,
including a staged Agent switch. Capability edits run after the transition stage,
carry one Skill or MCP server item per Action and preserve other overrides. Bulk Compose applies staged permission
through its settings Action even when the draft is empty. An Agent switch
carries the staged model in the transition selection. A target that keeps its
Agent gets the staged model through the model Action. Message delivery runs
after the settings stages. A target that fails a stage or has a non-accepted
transition is filtered out of later stages. The planner returns intent and
skipped targets. Retry plans the submitted intent again for only the failed
addresses, using current target facts so a completed Agent switch is recognized.
The [Action executor](actions.md) owns admission and effects. Bulk Compose
submits through its own-UI confirmed path. Send supplies confirmation, and any
required UI confirmation stays inline without creating an approval Artifact.

## Compatibility

**Current 0.3 client.** Switching requires the admitted Account Action transport. A known Action
refusal is presented with the Action owner's reason rather than flattened into an unknown cutover.
Lost acknowledgement follows `isActionOutcomeUnknownErrorCodeV1`; it does not promise an untouched
source. The older raw mutation transport is not retried. Read-only inspection still maps
`RPC_ERROR_CODES.METHOD_NOT_AVAILABLE` to `operation_unavailable`, with Machine presence supplying
the existing update/reconnect presentation.

**Old client against a new daemon/server.** Unchanged: the divider rides the shipped passthrough
event arm, and no existing fork/spawn/message vector changed shape.

**No intermediate-shape compatibility.** Transition registration shipped in `cli-v0.2.14`.
Its released wire contracts remain compatibility obligations; shapes written only by an
unreleased intermediate development build are not obligations.
The divider's `sourceCutoffSeqInclusive` is therefore required rather than optional, and there is no
"this divider recorded no bound" reader state. Do not reintroduce one.

**`sourceContext` uses the existing release-floor path, not a new negotiation surface** (`AM-22`).
`../0.2` declares it at its machine-RPC creation ingress and resolves the recipe before any child
exists. `dev` deliberately does **not** carry it on the private
`SpawnDaemonSessionRequestCompatSchema`: that schema is strict, while the Action-receiving daemon
accepts the strict `SessionSpawnNewInputV2` and resolves the recipe before canonical creation.
Immutable `cli-v0.2.0` (`526aa0d`) and `cli-v0.2.1` (`b1d15a8`) had a permissive private spawn schema
that could silently strip an unknown `sourceContext`; they are a real released floor. The existing
Action/release-floor behavior therefore rejects or reports the operation unavailable, keeps the
draft/chip, and never retries as an ordinary unseeded child. No second capability negotiation or
private-carrier extension is justified.

**`../0.2` → `dev` frontier.** The predecessor ships the same product, not a reduced one: same
Session, bounded context, shared Agent picker, unified fork flow, and the same device-local native
return. Its protocol lives in
flat files (`packages/protocol/src/sessionAgentTransition*.ts`) against `dev`'s
`sessions/agentTransition*`; the transition modules differ only in import paths, and the G0 ledger
records the shared wire vectors as byte-identical. A `dev` reader must accept a `../0.2`-written
Session: one flat resume key. The native record and its delta boundary are now present in both trees
and written byte-identically, so the same `~/.happier` round-trips between the two CLIs. Neither
direction has a live mixed-version gate.

## Deliberately absent

Do not reintroduce these. Each was removed or rejected against evidence, and the reasoning is in
`PLAN.md` §1.6 and §12.2.

| Absent | Why |
|---|---|
| `createReplaySeededSession` | Duplicate creator; one canonical creator per tree. |
| Transition slots, held Pending carrier, writer fences | Replaced by the effect-stage ledger and post-cutover custody. |
| `reconciliation_required` wire code | Split into two definite partial depths plus `outcome_unknown` (`AM-3`). |
| `departureBoundaryContext`, `isTrustedAgentTransitionDepartureBoundaryV1` | Zero production consumers; producer hardcoded `false`. §9.1 says the bound *may* be applied and broader context is always safe (`AM-18`). |
| `sourceContextSpawn`, `nativeForkIntent`, `SessionAgentTransitionReviewReasonV1` | Zero readers, proven by two independent search paths (`AM-20`). |
| A native-resume continuity proof: `AgentNativeContinuityProofV1`, `hasObservedVendorResumeContinuityProof`, the `vendor_resume_continuity_proof_missing` reason code, the decision-time `stat()`, and the Claude-only divergence guard in `chooseVendorResumeId` | A dead vendor id fails LOUDLY in both Agents that support native resume, so there is no silent-zero-context path for a pre-check to prevent, and the gate was a second decision-maker for a question resuming already answers. It was never general either — 15 Agents declare vendor resume and exactly one declared a proof field (`AM-24`). |
| `nativeReturn` on `session.continuation.inspect`; the record write's read-back boolean; `discardAgentNativeResumeRecord`; `updatedAtMs` on the record | Zero readers each, and the first cost a protected-file read plus a `stat()` per offered target on every picker open (`AM-24`). |
| An Apply/confirm step in the picker | Selection *is* the arming; every other model picker in the product commits on selection. |
| *Check status* / *Resume source* / *Resume target* recovery controls, a recovery panel, a status RPC, polling, a second start path | Rejected as overengineered (`AM-23`). Automatic reconciliation plus the existing composer banner. |
| A transition-local archive disposition parameter | Archive-on-stop is fixed at the termination-archive owner (`AM-1`). |

## Recovery presentation

`apps/ui/sources/sync/domains/session/input/continueSessionWithArmedAgent.ts` is the **single**
client decision-maker. It maps both the daemon arm and the reconciled arm onto one internal
effect-depth, so no wire code is ever fabricated client-side, and a definite daemon arm is never
weakened by a later client view.

Presentation reuses the existing `WarningActionBanner` in `ComposerAuxiliaryFrame` with the existing
composer badge and collapse provider — no new primitive, no modal. `accepted` shows nothing;
`rejected`, refusals and `source_stopped` show a warning with **no action**, because the ordinary
send *is* the retry and reuses the same `localId`; `current_view_committed` offers `Resume session`
only once canonical facts show no live runtime, delegating to the same resume owner every other
inactive-Session affordance uses; `outcome_unknown` shows a neutral notice and blocks sending for one
reconciliation pass.

When `target_start_failed` reaches that committed-target state, exact input custody already succeeded:
the message is queued and will be delivered when the Session resumes. The banner must never tell the
reader to send it again.

The send block is enforced at the destination owner
`resolveSessionComposerSendDestination` (refusal `unreconciledTransitionOutcome`), not inline in the
screen and not on the send button. Reconciliation reuses
`ensureSessionVisibleForMessageRoute(..., { forceRefresh: true })` + `refreshSessionMessages`, and
custody reuses `hasCanonicalOutboundHandoffForLocalId`.

**Accepted residual:** the preflight reconcile cannot distinguish "this cutover committed and its
divider append failed" from "another client already switched", because every per-request marker that
could separate them was deliberately removed. The arm guarantee still holds; the remaining obligation
is honest copy, not a new mechanism.

## Implementation references

- `packages/protocol/src/sessions/agentTransition.ts`, `agentTransitionDivider.ts`,
  `agentTransitionEffectStage.ts`, `forkPoint.ts`, `creation/sessionSpawnSourceContextV1.ts`
- `packages/protocol/src/sessions/messages/transcriptRawRecordV1.ts` (`agentEventAttentionImpact`)
- `packages/protocol/src/features/catalog.ts`
- `apps/cli/src/session/agentTransition/**`
- `apps/cli/src/session/handoff/metadata/localSessionHandoffMetadataStore.ts`
- `apps/server/sources/app/session/agentTransition/**`
- `apps/server/sources/app/features/sessionAgentSwitchingFeature.ts`
- `apps/ui/sources/components/sessions/agentPicker/**`,
  `apps/ui/sources/components/sessions/transcript/attribution/**`,
  `apps/ui/sources/sync/domains/session/input/**`, `apps/ui/sources/sync/ops/sessionAgentTransition.ts`
