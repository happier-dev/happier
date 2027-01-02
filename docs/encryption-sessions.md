# Session and Transcript Encryption

[Encryption rules](encryption.md)

## SessionMessage content bytes (0.3 development)

New direct SessionMessage writes encode serialized JSON as a one-byte content
marker followed by UTF-8 JSON (`0`) or gzip-compressed JSON (`1`). Writers choose
gzip only when its complete representation is smaller. Compression happens
before the existing domain cipher; it does not change keys, Account mode,
authorization, or the explicit plain/encrypted wire envelope.

AES-GCM message bundles use version `1` with the existing nonce and tag layout;
version `0` continues to carry historical unframed JSON. Legacy secretbox keeps
its nonce and authenticated-box layout and seals the marked content bytes.
Readers authenticate before decoding content and continue accepting historical
unframed JSON. Generic non-message writers keep their existing formats.

Protocol owns the content frame without a compression dependency. Node uses
`node:zlib`, browser and desktop adapters use platform compression streams, and
native AES and gzip run in the existing iOS/Android crypto worker. The iOS
notification extension consumes the same native reader. New native messages do
not route byte payloads through a string AES bridge or JavaScript AES.

Inflation uses the existing HTTP request-body ceiling from
`SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1`, exposed by the content codec as
`CONTENT_VALUE_MAX_DECODED_BYTES`. Every platform stops inflation at that
boundary and returns `invalid_payload` for oversized authenticated content.
This prevents a co-editor from amplifying a small encrypted message into an
unbounded allocation in another member's reader.

Pending content already encrypted before transcript admission remains readable
in its original format when copied into SessionMessage. The App uses the
Session message codec for new encrypted pending messages. This describes
unreleased 0.3 development; 0.2-created data remains readable in 0.3, while old
binaries reading newly written version-1 data are not a supported coexistence
or rollback direction.

## Durable transcript appends (0.3 development)

A streamed segment's durable commit may carry an `append`: the text added since the
publisher's last Home-acknowledged commit of that row. Home stores the full `content` as
before and relays the append to the app's live consumer as `message-updated`
`delivery: 'delta'`. The append is sealed through the same session content choke point as the
full body (`buildOutboundSessionMessagePayload`, session data key), so Home never opens it.

Home picks the base it relays against (`base.updatedAt`/`base.length` are clear routing facts),
so ciphertext authentication alone would let it splice or replay an authentic fragment onto
another message or base. The publisher therefore seals a binding inside the encrypted record's
meta, `happierStreamAppendV1 { localId, baseLength, length }`, beside the segment meta and its
rewrite `textGeneration`. The receiver (session-core `transcriptStreamSegmentAssembly`) rebuilds
only when the binding names the row's localId, the held base length and the rebuilt length, and
the record's generation equals the held base's; otherwise it applies nothing, leaves the row's
revision watermark unchanged (so the changes-feed revision skip cannot hide it) and reads the
full message. Home also relays an append only in the stored row's envelope mode (`encrypted`
vs `plain`). This describes current 0.3 development source.

## Detached Session tool output (0.3 development)

The detached-output format keeps the tool result shell and optional output part on
the same `SessionMessage` row. E2EE uses the existing Session key with a separate
nonce purpose for the part. The shell's `happierToolOutputV1` digest binds the exact
sealed part to the Session and local message ID. Plain writes verify the binding
before storing either value. The keyed exact opener verifies the authenticated shell
and binding before opening an encrypted part.

Ordinary message pages carry availability and, on expiry, the applied retention days.
An authorized exact read can return the available part within the same Session and
publication boundary as the shell. The sweep clears the part and records the applied
days in the row revision. A content correction changes the shell and part together.
An exact replay preserves terminal expiry.

Expanded tool details request the exact result row under the current Home and
Account. The opened part lives only in the expanded view. A row correction or
reconnect retires the displayed bytes and checks the same row again. A known
expired result displays its applied days directly.

A command's transcript row doesn't request the part. If the row was open while the
command ran, it keeps showing the live text it had already received until the row
closes or the App reloads; the details still open the complete output. Keeping that
text loads and stores nothing. A row opened after the command ended shows only the
command.

A supported historical import may submit a comparison digest of the original normalized
inline envelope through its authorized write transaction. Plain envelopes use canonical
JSON and ciphertext uses the original encoded string. A matching existing inline
row keeps its prior content and sequence. The digest is used only for the comparison.
This describes the development format under review. Deployment activation and the
loaded reconnect journey have separate gates.

## Session metadata + agent state
- E2EE Sessions are encrypted by the client.
- Layout-0 plain Sessions use explicit plain content.
- In 0.3 development, an `update-session` that omits `metadataLayoutVersion`
  leaves the retained layout unchanged. The canonical Session tuple currentness
  classifier still rejects an explicit layout 0 after layout 1 and admits the
  authoritative 0→1 privacy contraction even when tuple versions reset. Bodyless
  owner metadata hints carry the asserted layout or the current Session layout
  from the same authorization snapshot used for delivery.
- Layout-1 owner metadata uses one strict Session-specific stored-content envelope:
  `{ t:'plain', v:<strict owner metadata> }` for a genuinely keyless/plain Account or
  `{ t:'encrypted', c:<account-scoped ciphertext> }` for E2EE ownership. The plain
  branch requires no Account key; the encrypted branch requires real compatible
  material. The Session writer takes the scoped write policy admitted from
  its Account Home currentness. The Home adapter treats an omitted stamp on
  a released pre-stamp response as the predecessor phase. An active stamp
  selects the current-root cipher for both private metadata and owner display. Their
  readers dispatch on the stored kind and format. Pre-switch Account-scoped
  ciphertext remains readable with its admitted predecessor material. A terminal
  paired after rotation can read and write current private leaves with C2 alone.
- In 0.3 development, persisted layout-1 reads require that explicit envelope.
  Bare ciphertext is not promoted to owner metadata. The canonical Account
  ciphertext kind owner distinguishes private Session drafts from Session owner
  metadata; a draft ciphertext stored in an owner column remains invalid there.
- In 0.3 development, structural envelope admission runs once at the external
  read or mutation boundary. Internal readers carry that parsed envelope while
  checking its discriminator against the current persisted Account mode.
  HTTP response admission retains the canonical outer-record rules and consumes
  the already-admitted owner leaf; serialization does not rescan its ciphertext.
  No ciphertext proof cache or private parser hook supplies Account authority.
- In 0.3 development, a layout-1 metadata-only mutation retains the exact stored
  Agent-state bytes, and the server leaves `agentStateVersion` unchanged when
  those bytes did not change. Both expected tuple versions remain CAS checks.
  This prevents unrelated publisher metadata from invalidating an in-flight
  question original. Real Agent-state changes still advance their version;
  layout-0 owner migration retains its separate transition contract.
- In 0.3 development, the shared client tuple owner first migrates retained
  layout-0 metadata and Agent state without changing their values, then applies
  an ordinary edit through a layout-1 CAS at the next revision. The server's
  plain-migration validator verifies the original private/shared projection.
  The released CLI's `nativeAgentEnvironmentV1` directory overrides remain
  inside the Account-owner runtime projection. The three released directory
  keys are never projected into recipient metadata or shared display.
  Interruption between the writes leaves the Session migrated with its original
  values; a later edit uses the ordinary layout-1 path.
- In 0.3 development, the shared tuple owner reapplies semantic mutations to
  authoritative conflict snapshots within the containing operation's lifetime.
  CLI and UI adapters add no attempt ceiling or contention timer. Existing
  cancellation, supersession and Account-material checks still stop further
  preparation or writes; reviewed-revision refusals remain typed at adapters.
- In 0.3 development, the runner retains its own committed tuple and admitted
  Account encryption context while its credentials and applied tuple versions
  match. Ordinary writes carry those versions to the server CAS; equal mutations
  send no request. A conflict refreshes the Session and Account currentness once
  through the canonical retry owner, including the accepted Team binding. The
  current-publisher proof is reused only on its admitted socket contract; the
  server checks that fence on the write. Reconnect or changed credentials needs
  a new admission. No Account mode is inferred from key presence.
- An admitted protected Session host can publish `sessionTurnProgressV1` in
  the shared metadata tuple using its Session data key. The durable outbox can
  therefore deliver the following Turn begin and settle Pending input against
  that exact Turn. Optional private model and mode startup observations require
  Account-owner write authority.
- In 0.3 development, released layout-0 HTTP and socket writes share the
  server's legacy tuple CAS. Equal metadata or Agent-state refreshes retain
  their versions and publish nothing; a changed request summary still reaches
  the viewer. The current-view publisher preserves legacy partial payloads and
  sender exclusion, and sends flat private content only to the owner.
  Shared-editor, Team selection and Activity requests admit permission once;
  their bounded writes retain exact tuple, encryption and publisher checks.
  A later request applies current access policy again.
- In 0.3 development, scoped bulk Session reads can share the exact batch's
  `createOperationAccountCurrentnessSource` through
  `readSessionSnapshotForAuthority`. Each Session still validates its stored
  envelope and encryption material. The source observes the canonical Home's
  semantic encryption invalidations before and after acquisition and at reader
  effect fences. A focus/runtime cache reset or a different Home's refresh does
  not retire an exact-Home observation; same-Home semantic invalidations and
  conservative invalidations with no known target still do. Credential/lifetime
  fences remain independent. A metadata mutation owns its source through tuple
  crypto and CAS, not just its initial fetch; disposal refuses further use. A new
  batch obtains a fresh observation.
  This is finite read sharing, with no cross-batch TTL or mode cache.
- Ordinary Session snapshots, demanded Session detail, filtered queries and
  listed-row refreshes use the admitted socket encryption identity for owner
  metadata and recipient readiness. Their server read paths enforce persisted
  Account mode before returning Session content, and a tuple write carries its
  expected mode and content-key fingerprint into the server's write CAS, so a
  stale identity refuses instead of writing in the wrong mode. Repeated read
  passes therefore need no extra currentness GET while the observation remains
  settled; the local Account-mode admission still runs on each borrow. An
  unsettled or withdrawn observation re-admits over the operation's own HTTP
  request. An identity carries no Account/Settings cursor and is not returned as
  an exact witness. Automation witnesses, Settings-history rewrites, remote alert
  preparation, conversion, Forget, terminal pairing and final local sealing
  or disclosure phases keep fresh exact admission. Semantic invalidation,
  retirement and failed reads remain refusals; no timer, TTL or polling replaces
  those boundaries.
- Development typed batch reads retain their originating HTTP authority. Truly
  active reads capture the installed socket configuration and retain the HTTP
  owner's existing bounded stored-credential recovery for read-only batch POSTs.
  Explicitly captured Account authorities retain their fixed credentials; an
  equal bearer does not promote them to the active socket. Sharing parsed
  transport observations never shares mutation admission or adds mutation replay.
- Current 0.3 development stored owner/shared readers discard unknown extensions
  recursively while validating known fields; creation and mutation remain strict.
  The reversible Bot marker and optional cosmetic face are recipient-safe shared
  metadata. Its birth fact, memory choice and tool-call view override remain
  inside the Account-scoped owner envelope.
- The UI may name a layout-1 Session from its successfully opened Account-owner
  envelope before opening the separate Session DEK. Its existing deferred-row
  projection retains only the explicit owner name and system visibility fact,
  not workspace paths, runtime settings or shared content. A successfully opened
  empty owner view uses the ordinary untitled name. Wrong Account material or
  recipient access does not produce that owner projection and retains the
  existing unavailable/locked naming; title readability never marks shared
  content readable or admits an operation.
- Fresh layout-1 creation and owner-driven layout-0 migration activate only after the
  complete compatibility-declared Session/CPX writer, reader, tuple-CAS, and recipient
  projection vertical is green. Schema presence alone does not activate it.
- In current development source, `app/session/create` owns ordinary tag-based
  creation/rejoin and fresh creation at a reserved identity. Creation rechecks the
  active Account inside the transaction; Layout-1 also checks current encryption
  under the owner-metadata fence. The Session and its durable AccountChange commit
  together through `publishSessionCreationInTx`; socket wakes run only after commit.
  Rejoining an existing Session does not publish a second creation.
  Fresh private creation, including a same-Account Workflow step birth, uses that
  fence at Read Committed isolation so unrelated Account cursor publications do
  not invalidate admission. Rejoins and delegated, Team, access or relationship
  admission retain the existing serializable transaction owner.
- Used in:
  - `POST /v1/sessions` (create/load)
  - WebSocket `update-metadata` / `update-state`
  - `update-session` events

### Non-content query hints and Artifact kinds (development)

The approved disclosure permits the server to see non-content type/kind,
lifecycle/state, ids and relationships, timestamps and counters needed for
queries, including on E2EE Accounts. It does not permit content, titles, names,
prompts, paths, user text or secrets. These are server-visible hints, not public
unauthenticated reads, and never replace access, Account-mode, custody or private
content admission.

The development Session row's optional nullable `projectKey` is one such
relationship: an opaque Home-local accepted Project anchor. It carries no
Project name, checkout path, label, branch or repository content. The owning
CLI publishes it after accepted-workspace registration through the strict
`mode:'owner'` metadata patch, alongside the existing encrypted/plain metadata
tuple. The server stores it separately from those content envelopes and includes
it in authorized owner and recipient row projections. Shared editors and
owner-migration patches cannot publish it. Omission preserves the prior value.
An owner patch with `projectKey: null` publishes the classification "this
Session is in no Project": the CLI sends it once, when the canonical resolver
(`resolveSessionProjectKeyV1`) returns `none` for an unkeyed Session (a
Session-private managed folder, or a placement no accepted Workspace covers).
When that Machine's accepted checkouts change, its daemon reclassifies its own
Sessions through the same owner (see the filtered-listing Project selector in
`docs/compatibility.md`): a new checkout publishes the key over "no Project",
and a forgotten checkout returns the Sessions stamped with it to "no Project".
The server stores that as `projectKeyNone` and row projections carry
`projectKeyNone: true`; it is equally contentless. Null without that flag, or
absence on reads, means not yet classified (every 0.2-created row stays so until
its owner republishes). Private Project display and checkout facts retain their
existing Account-mode envelopes.

The Artifact list/query owner is implementing the first consumed extraction:
`{ kind: <existing coarse family>, kindHint: <exact header.kind or null> }`.
The family still comes from Protocol's existing classifier, including the skill
bundle discriminator. The exact hint carries the type and any canonical
non-content associations indexed for that type. Notice selectors use
`account_notice.v1` and `usage_notice.v1`; Role and prompt/skill readers consume
the same owner.

New deployment notices publish the domain-separated digests of their existing
Environment association and, when present, their deployment receipt association.
The Environment lookup selects that Environment's notice headers. Receipt
recovery selects that receipt's notice headers. Both read within the admitted
Account and check the opened private header before presentation. Opening or
acting on a notice still uses its admitted body. Existing notice rows stay in the
Inbox and are not rewritten to add the association hint.

This reuses nullable `Artifact.kind` and its existing Account/kind index. The
canonical stored form is `v1:<coarse family>:<exact kind>`, with an empty final
component for a classified row without an exact kind. Null and the old coarse
values mean unclassified, not absence. There is no second kind enum, metadata
table, index family or schema migration. The wire's coarse projection stays
coarse; exact selection is an additive `kinds` set at the same list owner and
occurs before pagination. A hint is only a candidate selector: opened headers
and bodies still establish the actual domain type and current facts.
The same endpoint's `browserListed=true` selector excludes only the canonical
policy's non-listed indexed types. Unknown and indexed-null-kind ordinary
documents, legacy rows and ambiguous annotated hints remain candidates; private
header policy decides what is actually listed. This selector discloses no new
content or approval state, adds no index/schema, and retains the existing grant,
Account-mode and key-custody admission. It returns the same typed classification
witness; because its stream already includes legacy candidates, the shared
reader needs no second legacy pass. Browser subset completion never certifies
full Account membership or private Inbox membership.
The existing column's 191-codepoint boundary limits only this optional hint,
not the private header's type string. Shared extraction omits an unrepresentable
hint without rejecting or truncating valid private content; a legacy row then
remains unclassified. Explicit malformed wire hints are still refused.

Approval queue selection additionally uses nullable `Artifact.approvalState`
and `approvalSessionId` in current 0.3 development source. The shared approval
header extractor supplies only lifecycle state and the Session id relationship.
Creation and header transitions commit those hints with the private header's
revision; opaque header writes without hints invalidate them, while body-only
writes retain them. Plain writes derive the hints from the opened header.
Neither hint authorizes a decision: the strict private header/body reader and
revision-fenced approval transition remain authoritative. Titles, reviewed
inputs, previews and execution results stay inside their existing envelopes.

In unreleased 0.3, built-in and target-action approval header producers also
write private `workflowRunId`: the Workflow caller or publication-return Run,
or explicit null for unrelated requests. This is distinct from the existing
Automation `runId`. The Artifact store projects these private header facts by
Run before a viewed Run demands bodies; the private approval list owner uses
the same relation before hydration. Header/body admission rejects contradictory
relations. Older stored headers may omit this field: the Artifact owner discovers
their relationship from the admitted body once. The open Artifact header preserves
additive metadata, so omission remains readable and older readers can ignore the
new hint. No server-visible selector, database field, envelope or authority changes.

The same Artifact list owner applies `approvalStates` and `approvalSessionIds`
before paging. State selection affects approval families only, so an Inbox
selection can still include its notice kinds. Inbox acquires open approvals;
selected Session history discovers its receipt headers through the relationship
selector and hydrates bodies by exact id. Settled approval Artifacts remain
durable receipts. A known approval kind with missing state is unclassified:
readers resolve its private header through the legacy pass, and the existing
native daemon bootstrap backfills both hints through the header-version CAS.
Until that pass succeeds, legacy discovery can still read settled headers.
Reads never repair metadata. The nullable columns and query indexes require the
current additive provider migrations; this source change alone does not certify
a loaded Home or a completed PostgreSQL validation run.

Absence from a state-selected queue means no longer matching that state, not
Artifact deletion. Before reconciling previously matching pending rows away,
the UI inventory owner refreshes their exact headers through the existing batch
read and normal content admission. Only exact not-found proves deletion; receipt
bodies remain demand-driven. This preserves concurrent Session receipt discovery
without scanning settled history or weakening the existing deletion-race guard.

UI and CLI writers share the Protocol extraction. Their existing metadata-only
update checks the observed header version and changes neither header/body bytes,
their content versions, nor Artifact recency/row sequence. Labelling a
previously unclassified row publishes no Account change: kind-selected readers
already reach unclassified rows, so the label changes no reader's result (one
change per labelled row made every connected client re-read headers, Discussion
attention and Run windows per row).
Repeated equal hints are no-ops. Needed labels use the same writer through
`POST /v1/artifacts/query-hints/batch`, with ordered per-id results and no private
payloads. HTTP-byte framing reuses the existing request budget. Duplicate IDs
return HTTP 400 with `duplicate_artifact_id` before any write. The batch shares one
transaction and each item keeps the canonical update's authorization and header
CAS. A retryable storage failure rolls back the batch and returns HTTP 503.
Classified Artifacts that change keep distinct Account cursors. The transaction
allocates their cursors in sets grouped by identical kind transitions.

A typed UI selection publishes its readable inventory before repairing owned
legacy hints from the selector's header walk. The repair uses the Account scope
captured by the read. This lets a client with the owner's keys repair hints even
when no daemon holds those keys. Ordinary unfiltered inventory reads are read-only.

The native daemon also runs one header-only pass per Account bootstrap to label
openable owned legacy Artifacts across all type families. Explicit paging through
`unclassified=true&ownerAccountId=<actor>` covers owned null and old coarse
values beyond the first page. The optional owner selector intersects existing
authorization; it never grants access. Without it, discovery includes all
currently authorized owner and shared rows.
Only metadata write items survive header processing; they share the existing
HTTP-byte batch budget across read pages. New writes carry hints at create.
The daemon first requires the canonical `artifacts.queryHints` server enabled
bit; absent or malformed support is typed `unsupported`, not permission to send
new hints to a retained strict server.

Completion is derived, never persisted. An exact list counts unclassified rows
in its currently authorized inventory and returns either complete with count0,
or partial with the count and reason `unclassified_legacy_rows`. An explicitly
classified row without an exact kind is not legacy unknown. Owner discovery
counts only owner rows; unavailable shared rows cannot silently disappear from
the broader exact-query coverage. Even an empty exact-kind set reports the
actual scoped count, not fabricated completeness. Unopenable, unrepresentable
or refused rows stay unclassified.
While coverage is partial, the same canonical reader may resolve legacy headers
through its existing coarse/unclassified path, fetching bodies only for selected
matching ids. That transition path stops running when the count reaches0.
Keyholding adapters expose this index state as `kindCoverage`, separately from
their existing content/read `coverage`. Successfully resolving the legacy path
can provide a complete readable answer while classification remains partial;
unreadable headers or required bodies still make the answer incomplete. Index
backfill progress alone must not turn a resolved Role source into a refusal.

The daemon bootstrap retains one typed terminal result, including partial,
unavailable, unsupported or retirement. Its next attempt runs at the next
daemon bootstrap.
Implementation and loaded-runtime verification remain tracked in the performance
program; this is a development contract, not a released availability claim.

Later state/id/time selectors use the same allowlisted extraction and mutation
authority principle at their actual resource owner; this kind-only vertical does
not add dormant generic metadata storage or indexes for speculative consumers.

### Bot roster selector disclosure (development, pending implementation)

The approved non-content disclosure is the **current reversible Bot-kind fact**:
`metadata.bot.kind === 'bot'`, read through the canonical Session Bot schema and
written through `display.bot`. It identifies current roster membership, not
execution intent. The immutable `createdAsBot` birth fact cannot answer that
question because Sessions may be promoted or demoted later. Titles, names,
prompts and other user-authored content are not part of this disclosure.

This selector is not yet persisted or indexed outside the encrypted metadata.
Its physical mapping consumes the same nullable string kind-hint representation
in a generic `Session.kind`, with the same Account/kind index pattern, not an
`isBot` column, Bot enum/index family or Artifact mirror. The current coarse
family is `other`: an opened current Bot is `v1:other:bot`, an authenticated
non-Bot is explicitly `v1:other:`, and missing/unopenable metadata stays unknown.
The tagged codec remains one Protocol implementation; Artifact family derivation
and Session Bot-schema projection retain their own domain authorities. The
Session metadata owner supplies creation, promotion, demotion and undo hints
alongside the existing metadata CAS. Its producer must preserve metadata mutation
authority and CAS, update promotion/demotion/undo coherently, and automatically
classify retained rows on the authorized client. Unavailable encrypted metadata
is unknown, not proof of an ordinary Session. The completed transition must query
the disclosed selector before pagination, without a permanent full-inventory
scan. SRVQ owns the additional generic Session-column/index migration and the
retained development-database reconciliation required by Stack instructions;
PUB's Artifact column reuse does not claim that migration has happened. The
Session implementation and transition remain pending; current clients still
apply Bot membership after authorized metadata opening.

In unreleased 0.3 development, optional `botFace` is shared Session metadata,
separate from the server-readable roster selector. Its canonical `style`, `body`
and `palette` choices, concrete cosmetic `seed` and optional `shape` outline may be shown to authorized
Session recipients through `SessionSharedMetadataV1` and `SessionSharedDisplayV1`.
This identity is presentation, never a credential or an authorization fact.
Face edits store only those cosmetic choices: completion results, Habit labels
and provenance are not copied into them. The Session's persisted `encryptionMode`
still owns this shared content. An E2EE Session remains Session-encrypted when
viewed or edited by a Plain Account; no Account E2EE keys are fabricated and no
plaintext downgrade is inferred from the Account mode.

## Session System Records in the UI

Current development source opens System Records according to the persisted
Session `encryptionMode`. Plain Sessions require `{t:'plain',v}`; E2EE Sessions
require `{t:'encrypted',c}` and the incumbent Session encryption context. Key
presence never selects the mode. A mismatched envelope fails closed.

The sync client's `content/sessionStoredContent.ts` owns these mechanics for both
persisted-Session drafts and System Records. The record codec under
`sync/domains/sessionSystemRecords` separately validates the exact address and
domain payload. Missing Session keys produce `locked`; an available context
that cannot open the bytes produces `corrupt_or_unopenable`. Neither means the
record is absent, and neither justifies interpreting encrypted bytes as plain.

In 0.3 development, Usage's optional `readWorkFacts: true` Session-evidence read
uses host System Records with namespace `usage`, kind `work_facts.v1` and local
ids `work` and `coach`. The optional `workFactKinds` read scope defaults to work
only. A Coach consumer requests both records through the same batch reader;
ordinary Usage reads never acquire the Coach record. Work retains shared
compactions; Coach retains composition, model, MCP and compaction evidence with
its original coverage. The catalog scopes both records to the actor Account and requires visible Session access;
the batch reader reuses canonical transcript-read admission and the ordinary
viewer Session-key envelope. How-you-work and Coach facts, including their narrow
Session context such as paths, remain inside that Session-protected content
envelope. Account scoping does not make those fields server-readable accounting.
The server reads the small record and Session access/version scalars without full
metadata or transcripts, and returns the viewer role and effective access rather
than inferring owner privileges. Plain Sessions need no client key; E2EE content
stays opaque to the server. Missing records remain unknown private evidence;
malformed or mode-mismatched records return typed failures without reinterpreting
ciphertext. Default evidence requests retain their existing opening contract.

The existing Usage evidence projector creates the compact payload where the
client already holds opened Session evidence. Its sequence and content versions
identify the Session input it describes; active or changed Sessions remain
unconverted. Usage opens converted facts for every How-you-work range and Coach
without reading their transcripts. Missing facts remain a typed Not read count.
In 0.3 development, a presented Usage view saves the finished Sessions it
converts during ordinary evidence opening. The viewer seals their own records
and sends one batch after the view publishes. Home checks each Session's content
versions and the observed record revisions, then publishes one Account change
for the committed batch. Current facts are reused across clients. A Home that
omits the optional record-revision projection still serves the evidence view.
Wider windows open missing private evidence through `usage.history.read`. That
explicit Action supports every window, with Account-owned progress and local
cancellation. A headless invocation uses the same conversion
and carries the admitted requester’s Account custody to the existing Session
record route. The signed History purpose permits only Usage evidence reads and
upserts of the two derived Usage fact addresses. The query's transcript-output
flag leaves this opening policy and explicit reads in effect. The original query
identity is preserved. The Action seals the same projector output through the
Session owner, writing Coach before work. Both records use the same content-version
admission; a missing or stale Coach record cannot turn partial history into complete
Coach evidence. Retained inputs include read scope in their identity and invalidate
on changes to either record. These unshipped 0.3 records need no migration: the
former `how_you_work` address is not consumed and missing facts can be read again.
Neither startup nor mounting a wide window starts a bulk rebuild.

The same domain owns the Account-scoped runtime repository used by workflow
activity and Board Actions. It retains last-known records during failed refreshes,
marks them stale on scoped Session/share AccountChanges, and retires cached data
with the owning Account lifetime. Its predecessor workflow adapter is read-only
and uses the same content codec without manufacturing record revisions.

Managed Workflow accepted snapshots, checkpoints, invocation progress, and final
results follow the Run owner's persisted Account-mode authority. Current 0.3
development source uses one random per-run data key for E2EE content, with
Event-triggered Workflow admission retains only referenced scalar payload leaves
as `triggerEventValues` inside this same private accepted snapshot. The daemon
resolves these sealed facts without re-reading Event content; no payload leaf is
added to the server-visible structure or plaintext metadata in E2EE mode.

recipient envelopes in `WorkflowRunDataKeyEnvelope`. Caller Account material
opens only that caller's recipient envelope; the private binding retains the
owner Account, Run, purpose and, for progress, exact invocation identity.
Plain Runs need no client encryption material or recipient-key rows. A
Team-visible Run still requires both current access to its frozen Team
audience and an openable recipient envelope for encrypted content.

The Workflow content codec shares the plain/encrypted envelope shape with
Automations, but does not borrow Automation's per-field byte ceiling. Accepted
Runs freeze complete Action contracts, which can exceed that ceiling. Complete
Workflow storage requests remain bounded by the canonical HTTP request-body
owner; envelope modes, private bindings and cryptographic validation still apply.

The development durable Workflow fact owner treats a root invocation's reason
as its current orchestration failure. Admitted recovery clears that reason
before coordinator execution, and a new refusal replaces it. A successful Run
therefore carries no stale root failure; leaf and review observations retain
their existing history. Clearing uses the same sealed progress write and
acknowledgment reconciliation as other invocation facts.

Automation-origin Runs materialize that accepted snapshot once, before root
initialization. Later claims (including Continue after a human review hold)
carry the canonical Run snapshot into the same coordinator used by direct Runs;
they open the existing recipient envelope instead of generating a new per-run
key or re-reading the live definition. Signed claim receipts retain no private
accepted-snapshot copy: replay re-reads it from the transition-owned Run row.

When the admitted executor cannot open its Run key before initialization, the
existing signed worker failure endpoint may record `waiting_for_keys` without
a Run key. Home binds the write to the requester, admitted installation,
active claim attempt and current Account content identity. It settles only
metadata on an E2EE Run with no checkpoint, invocation or execution effect.

An authenticated invocation page with no rows has no private content to open.
The current-development content-list Action returns empty details before root
initialization without requiring a Run key. Pages containing invocation content
still use the same per-Run key and envelope checks.

The server-visible Workflow structure is the same in plain and E2EE mode:

- Invocation lifecycle `waiting_for_review` discloses a human-held step. Parent
  Run state `waiting_for_review` discloses that the Run is parked with only
  human-held work remaining and no worker claim; it is distinct from manual
  `pause_requested` / `paused`.
- Public invocation `contentRevision` advances on row content or lifecycle
  changes and is the row-scoped currentness token. It exposes that a row changed,
  including draft publication while its lifecycle stays the same, not the new
  value or an integrity guarantee for the public index. Parent revision still
  governs Run state and control transitions.
- Frozen nullable `sourceArtifactId` identifies the saved definition used for
  grant lineage. A reviewed inline draft can retain this binding while admitting
  its on-screen content, without saving or substituting the saved definition.
  It exposes source attribution, not definition content or an access grant.
- Frozen nullable `visibleTeamId` identifies the Team selected to see the Run.
  Access still requires that Team's live source-Artifact grant and the caller's
  effective membership; the id alone grants nothing.

Provisional results, result-source metadata, review instructions, human
authorship and decision values remain in the existing invocation content
envelope. These structural disclosures do not introduce plaintext copies of
that private content, a manual-intent column, or mutable-index tamper protection.

Person boundary Resume is a key-free Can-edit control write when unrestricted or
restricted only to a Machine. A project restriction requires opening the accepted
snapshot through the existing requester-content Action path to check the retained
Machine and project before the control write. Automation boundary
Resume opens the accepted snapshot through the existing requester-content Action
path and compares the actual admitted caller with the frozen Run authority before
the storage mutation. Its nullable
`workflowResumeRequestedRevision` is server-readable control metadata in both
plain and E2EE Accounts, written with the Run's state/revision CAS and consumed
by the successful worker claim. It discloses a Resume request revision, not
private content or new authority. The key-holding worker checks original-source
currentness once on that claim; it never reconstructs the controller from the
Run's own authority. Ordinary review wakes do not repeat either check.

The active development V4 Account-mode transition includes retained current Run
content, invocation content tokens and recipient envelopes in its Automation
inventory. Inventory GET and migration POST use the captured Home directly,
without a server-version admission preflight. An unsuccessful inventory read
fails the operation instead of fabricating an empty census. The existing Account
transaction owns the complete comparison,
re-sealing, key replacement and exact replay; dormant V5 remains inactive.

This is a development direct cut, not a released migration: the codec rejects
pre-cut Account-derived Workflow ciphertext and old private payloads. It does
not reseal historical rows or fall back to an Account-derived content key.
Missing run history and missing recipient material remain explicit unavailable
results, never permission to reinterpret encrypted content as plain.
Content that opens successfully but fails the current Workflow schema reports
`history_not_readable` in Run and definition reads, including library rows.
Missing or undecryptable key material remains `content_unavailable`.

The server validates each outer
stored-content envelope against the persisted Account mode and stores or projects
only opaque bytes plus public indexes; it never opens private workflow content to
infer recovery safety. An authorized daemon or client opens the envelope with the
exact Run/record binding, validates the strict domain payload, and fails closed on
a mode mismatch, unavailable key material, or invalid binding.

Restore-workspace availability therefore has two distinct layers: the server may
advertise only coarse public eligibility, while the client requires opened private
`workspace_unavailable` progress with the recorded creation intent and checkout
descriptor. Neither ciphertext presence nor a server-visible Run state authorizes
a filesystem effect by itself.

Development saved-workflow Run summaries use only the frozen public source id,
owner, timestamps, Run/custody states and indexed invocation lifecycle facts.
They neither open accepted definitions nor decrypt private progress/results.
The last successful Run id comes from the same authorized source history as
the recent strip and carries only the id.
The source id is attribution, not an access grant. Unfiltered Run lists remain
caller-owned; source-filtered history and summaries also include Runs whose
frozen Team has a live source-Artifact Team grant and whose caller is an effective
member of that Team. Exact reads, recipient census, key preparation and wake
audience use the same Run access owner. A personal grant or another Team's grant
does not preserve that Run visibility after its frozen Team grant is removed.
The source Artifact's effective grant level determines authority only after
those visibility prerequisites hold.
Lean Run cards receive the server's `attentionRequired` membership without
opening invocation content. This public boolean adds no result, prompt or
decision content and is refreshed independently of the parent control revision.
The `projection: 'membership'` list consumes the Run access owner's captured
owner-or-live-Team scope without acquiring recipient keys, key envelopes or
private sidecars. Missing or changed private key material does not remove public
membership. The finite read retains its admitted access; membership and source
grant revocation take effect on the next request. Private list/detail projections
continue to use the canonical Account-mode, recipient-key and exact-envelope
binding owners. The Events Activity projection can carry display content for
the admitted Runs that appear in the feed. It uses the same Account-mode,
recipient-key and envelope owners while keeping the other rows access-only.
The host opens the display sidecars, and the server does not decrypt them.
When an Automation settles as Skipped or Failed before execution and stores no
accepted snapshot or display summary, Home omits both content slots for the Run.
The host still projects the Run's outcome and caller access. When stored
content yields neither usable envelope, Home keeps the snapshot slot with a
null value so the private projection can report the read refusal.
Membership includes failed Runs, even when they have no Session or invocation,
and non-cancelled Runs with an indexed approval, review, needs-attention or
uncertain-outcome invocation. An interrupted state or pending
physical Stop custody alone does not request human attention; Stop custody
continues through the existing exact-Machine recovery index.

The development `workflow.run.list` Action host also projects `where` from the
accepted snapshot it already opens for private display metadata. The server
does not decrypt or persist a second workspace projection. `where: null` means
that exact snapshot could not be opened; omission means the operation did not
read Where. The shared client Run store preserves an opened Where across
control-only responses and clears it on an explicit unreadable list projection.

An attention-filtered list additionally returns the first `waiting_for_review`
invocation's opaque progress sidecar in sequence order. The authorized Action
host opens it through the same recipient, Account-mode and exact-record binding
checks, then resolves its authored step and lane names from the accepted snapshot
and frozen children. The optional private `heldStep` summary feeds the existing
Inbox item projection without per-row detail reads or a second store. A missing,
unreadable or unnamed hold yields `heldStep: null`; lists that did not read holds
and control-only responses omit it. This is development-only display data, not
server-readable naming or authority to complete the hold.
The public `heldCount` summary counts indexed `waiting_for_review` invocations
through the existing Run selector, including holds beyond that first sidecar.
Cancelled Runs report zero. It discloses only the number of current review holds;
private sidecar readability does not determine the count. Omission means that
the response did not read the count and preserves a prior client observation.

The development worker writes authored-step counts through `countWorkflowStepsV1`
into the existing sealed root invocation progress. A completed top-level container
contributes its authored leaf weight; an active loop separately reports completed
current items against its frozen total. Exact Run reads and lean pages return the
same opaque root sidecar. Their authorized Action host shares one opener with the
existing mode, recipient and binding checks; missing or unreadable root content
produces `stepProgress: null`. No public count fields are added to the invocation index.
`stepProgressCurrentness` carries the existing root record, attempt and content
revision because a child fact does not advance the parent control revision.
For-each item frames may also retain a private `source.displayLabel`, derived from
the selected item's scalar value, its scalar `title`, or its first scalar field.
Objects and arrays are never serialized into this label. It shares the existing
Automation display-label budget of 256 Unicode code points; longer names retain
a prefix and an ellipsis. This label stays inside the sealed invocation progress.
The occurrence projection displays it only when that frame's opened attempt and
content revision match its current index; otherwise the ordinary item number remains.
These are development projections, not a release-readiness claim. Admission
freezes `startedBy: user | agent | trigger` in the accepted snapshot, and the
same authorized list opener projects it. Host callers are users; Session agents
and Workflow callers are agents. Immutable Automation causes classify manual
starts as users and trigger or external-conversation occurrences as triggers.
An autonomous plugin start is a trigger and retains its plugin principal and
source custody. Nested plugin dispatch carries the original host-stamped caller
privately while preserving the immediate plugin's authorization; authors cannot
supply that provenance. Mounted present-user RPC admission supplies a host
caller; scoped Session MCP dispatch supplies its host-bound client's Session
caller, independently of the requested target. Generic daemon dispatch carries
only that bounded starter fact over authenticated host-control transport; it
does not claim Session authorization or change immediate plugin custody.
An explicit admitting caller or Automation cause takes precedence over a
transported starter descriptor.
Durable approval capture freezes only the bounded plugin `startedBy` fact
beside its existing caller identity and source custody;
replay carries it through the same private context, not a recursive authorization
chain. Missing or unreadable accepted content reports
`startedBy: null`, and control-only responses omit it. Attribution never derives
from the request surface, origin Session or work depth.

### Scoped pull-request triggers (0.3 development)

PR-comment and CI-failure selectors use the existing Automation trigger-definition
envelope, bound to Automation id, trigger id, revision and kind. Plain Accounts use
the explicit plain arm without client keys; E2EE Accounts seal the private
repository/PR selector. The Session↔PR link remains private Channel binding content,
opened only by the authorized host, rather than a separate public link index.

Conversation admission carries explicit typed host evidence beside private sender
content: the binding and scoped Session/trigger identity, observation principal,
and `repositoryWriteAccess: true | false | null`. The server checks the current
trigger correspondence and admits only `true` with matching principal identity.
It does not decrypt E2EE sender or selector content; the authorized Channels host
attests that correspondence. Unknown or denied access and identity mismatches are
typed, checkpoint-safe refusals. Ordinary non-scoped conversation admission retains
its existing path. This is development source behavior, not released availability
or loaded-runtime certification.

### Shared Board records (development)

The Board uses the existing Session System Record table and Session encryption
mode. Host-owned `surface/layout.v1/layout` and `surface/item.v1/<itemId>` records
belong to the Session owner's Account, including edits by collaborators. Record
identity uses namespace and local ID rather than kind, so the item-ID schema
reserves the exact value `layout` for the shared layout record.

`PUT /v2/sessions/:sessionId/board` composes the System Record owner's conditional
row operations in one transaction: creating an item includes its placement, and
removing an item includes its replacement layout. The transaction checks current
`editSessionRecords` capability and envelope/storage correspondence. Envelope
checks cover retained records as well as incoming writes; an inconsistent retained
envelope fails before mutation. Plain source
updates preserve their source class and installed-surface identity. The server
cannot inspect E2EE source semantics; authoring clients validate opened content
before sealing, and mounts must independently admit the current source.

Retries reuse the exact sealed request and expected revisions. Identical stored
envelopes can settle a retry; different ciphertext conflicts. A retried removal
settles only when its item is absent and its exact replacement layout remains
stored. A recreated item or a changed layout does not authorize the old removal.

The canonical `sessions.board` decision gates the mutation and exact surface
read/list paths. Generic record upsert/delete cannot mutate these typed-only
kinds; legacy host listings exclude them. Committed mutations publish only
`{v:1,sessionSurfaces:true}` through the existing Session recipient AccountChange
owner, with socket wakes after commit. This hint carries no Board content.

These are current development contracts. The composed Plain/E2EE client journeys
and provider validation remain release gates; source wiring alone does not prove
their availability in a deployed version.

Board organization is shared Session state, but presentation is not. The active
Board view and Companion selection, edge, density, and collapsed state remain
viewer/device-local; mounting or inspecting either surface does not create shared
records, Follow state, unread state, or attention. Board reads require the current
`readTranscript` capability. Every edit and editing affordance requires
`editSessionRecords`, including mutations requested through Actions; the Action
owner retains authentication, admission, confirmation, and approval policy.

Installed external and built-in plugins are equally trusted installed code. They
enter through the same public SDK and host-capability negotiation under equivalent
grants; built-in origin does not grant a second privileged Board path. A
caller-authored HTML document stored in a Board item is a different source class:
it has no plugin identity or ambient plugin authority and can request only the
bounded caller-hosted method ceiling (`context`, `watchContext`, `readResource`,
`watchResource`, `executeAction`, and `notify`). Each Resource and Action still
performs its ordinary authorization and approval checks. Current development UI
carries this caller-authored runtime through the shared frame implementation on
React Native web/Tauri, iOS, and Android. Per-realm loaded isolation and lifecycle
validation remains an activation requirement rather than a released support claim.
A client that cannot currently admit the renderer keeps the record visible with
truthful unsupported/recovery UI; unavailability never deletes or rewrites the
shared record.

### Home Discussions (development)

The in-progress first-class Discussion refactor retains the strict stored-content
outer envelope: Plain Discussions accept only `{t:'plain',v}` and E2EE Discussions
accept only `{t:'encrypted',c}`. Independently keyed Discussions own their
persisted mode, DEK and access, including those with a Session anchor. An
[internal Task comment thread](encryption-account.md#internal-task-comment-keys-03-development)
inherits its Task's mode and key delivery. Plain Accounts need no fabricated
encryption material. Inner title/message schemas remain under
`packages/protocol/src/discussions/**`, and codec adapters reuse the shared envelope
logic. Resource grants and recipient envelopes consume the same policy owner as
Artifacts, with Discussion-specific persistence.

The sealing host marks Canvas comments with write-only routing metadata alongside
the encrypted envelope. Discussion can deliver the comment to an admitted
answering agent as information while retaining its reply parent. An explicit
Session mention still requests an answer.

Discussion access is decided before recipient-envelope projection. Revocation
retains the opaque `(Discussion, recipient Account)` tuple but makes it inert: it
is not projected and never grants access. If that Account later regains access,
the tuple is projected again only when its recipient fingerprint still matches
the Account's current content-key binding; otherwise the ordinary recipient-key
preparation path must replace it. The UI and daemon adapters use that same path
after an explicit audience mutation. For exact detail reads, the server projects
the optional non-content `recipientKeyPreparationRequired` demand fact from the
current audience, recipient bindings and stored envelopes when the caller already
holds the current Discussion DEK. After actually opening that DEK, a client reads its own
[record of shared Discussions](encryption-sharing.md#the-owners-record-of-shared-items-03-development-contract)
only when the fact is true, and invokes the preparer only when that record has an entry for the
Discussion, so repeated fully prepared detail refreshes issue no recipient-census request. A
demanded repair reads the current admitted census and commits only missing or stale tuples of
people in the record. The readers of a commented Document or Design raise no demand: they open its threads
with the item's key ([rule](encryption-sharing.md#the-owners-record-of-shared-items-03-development-contract)).
List projection, rendering and timers never trigger wrapping, and a client that cannot open the DEK performs no
repair read. The server admits only the existing opaque census/commit phases and
never receives the plaintext DEK. A failed maintenance attempt leaves the holder's
readable open result intact and is retried on a later demanded open.
With protected writers enabled, the existing Account recipient check also guards
new encrypted Discussion owner keys and every new recipient wrap during a storage
conversion. Incomplete conversion leaves the old mode and stored content intact.

The development attachment arm composes the shared Session attachment payload:
files and folder trees retain their relative paths and explicit empty directories.
Names, MIME, plaintext sizes, hashes and tree metadata stay inside the Discussion
content envelope. Each physical leaf is a Home-private object bound to its committed
message, not a sender-Machine path, public URL or independently shared Artifact.
Encrypted leaves use the same Discussion DEK through the extracted binary codec;
Plain Accounts need no client encryption material. Artifact and Discussion byte
envelopes, framing, private storage and rejected-candidate custody share their
existing owners. Exact reads qualify Discussion, message and blob, and re-admit
current Discussion and quoted-source access, key, mode and locator after private IO.
History/list projections acquire metadata only.

Artifact and Discussion binary uploads pass the verified staging file, size and
digest from the transfer receiver into the existing private candidate writer.
Local and S3 writers consume the staged bytes as a stream. The writer preserves
opaque encrypted bytes and the existing Plain JSON or AES-GCM envelope. Account
custody captures the candidate before the write and settles it with the existing
mutation or conversion stage.

The development CLI Discussion adapter admits its local Account material against
live Account currentness using Protocol's existing fingerprint converter:
currentness uses `aemk1_…`, while resource recipient bindings use
`content-public-key-sha256:…`. These encode the same SHA-256 digest. Creation
passes the admitted resource fingerprint to both the resource-DEK helper and
the server's owner-recipient guard; missing material or a different digest still
fails closed for both legacy and data-key credentials.

Development Discussion append uses the existing per-attempt audience preparation
and ReadCommitted transaction boundary, shared by HTTP and trusted Session
publishers. Ordered Account admission precedes the captured Session and source
Artifact guards, then the Discussion parent serializes retry/sequence and current
grant/lifecycle decisions. Audience expansion replays the whole attempt through
`inTx`; it never extends that captured lock set after the parent. Ordinary Account
content admission remains compatible with unrelated cursor publications. The
prepared append writer consumes this fence once. PostgreSQL append opts into
locking reads at the existing authority readers after those resource parents:
SHARE on the Team/Group membership tuples used by Discussion access, and, for a
trusted Session publisher, SHARE on its Machine and exact AccessKey tuple. These
locks stabilize membership updates/deletes and Machine revoke/key deletion until
commit; a withdrawal that commits first is evaluated from current facts instead.
They do not lock Team/Group lifecycle parents or replace inherited Machine-access
policy. Creation
retains its Serializable identity-race boundary; append does not change resource
mode, grant, key or source-disclosure policy.

The development Account-mode migration includes every owned Discussion, including
archived conversations, in its existing signed atomic request. Its owner-only
inventory supplies title/message envelopes, the owner key and current recipient
census. The client opens the resource's own DEK and reseals content through the
shared stored-content codec; a new encrypted resource key is prepared for the
target owner and every currently key-ready reader. Keyless readers retain their
grants and truthful locked state. The server requires complete source/content
coverage and current recipient fingerprints before replacing content and wraps
in the Account transaction. Message identity, sequence, authorship, retry evidence,
grants and archive state stay intact. Exact replay matches the committed content
and envelopes without another write or invalidation. The final Account mutation
refuses resources left in the wrong mode.

Attachment-aware conversion inventories every retained physical leaf, including
archived Discussions. The client verifies opened bytes against the sealed descriptor
and stages resealed bytes privately. The existing signed Account transaction checks
the complete binding census, prepared source/target bytes and recipient fingerprints,
then changes message envelopes, DEKs, leaf locators and modes atomically. Old objects
retain rejected-cleanup custody until private deletion succeeds. Account erasure
captures committed leaf locators through the current Discussion owner as well as
pending upload custody; deleting a recipient does not delete another owner's files.
Empty directories have no fake byte object to convert or erase. These are development
source contracts, not a claim of completed database or loaded-runtime validation.

Development Doc passage threads use a plaintext reply target containing only
`{kind:'doc_passage',doc:{ref,revision}}`: the qualified Artifact reference and
full revision needed for admission. The UTF-16 range, quote and neighboring
context live inside the ordinary message content envelope in a
`doc_passage_comment` root; an edit proposal carries the same passage in its
`doc_edit_proposal` content. E2EE seals those payloads with the Discussion's
own key. Replies use the existing message target to that root and inherit its
Doc identity, rather than copying the passage into routing metadata.

Home profile labels are device-local, not portable identity authority. Doc Action
replay uses the existing Home resolver and the approval owner's verified origin
identity without rewriting sealed references or retry identifiers. Preparation
qualifies stored labels only from an exact, currently admitted Discussion row;
the server admits the actual Home-bound thread and Artifact, not label equality.

The canonical Discussion writer checks Artifact read/key availability and the
shared source-to-destination disclosure policy before saving or rejoining a
Doc post. Before atomic creation, the initial-grant owner includes the Doc's
current owner and accessible people, including Team and Group readers, from
the source audience already resolved by creation admission. These existing
readers need no new friendship with the commenter. For a new encrypted passage
or Design comment thread, the keyholder seals the thread key with the item's key for its readers, and in the
signed-in App prepares an envelope for the owner whom the item's encrypted header names. Home validates that envelope against the initial
Discussion grants and commits both with the first message. Later grants and
key repair use the Discussion's existing census and envelope owner.

A comment on a Doc or a Design belongs to that item. `Discussion.anchorArtifactId`
names it, and whoever can open the item reads all its comments, also those written
before they had access. `discussions/access.ts` takes these readers from the item's
present access, not from grants copied when the comment was written. Whoever loses
the item loses its comments too, including the person who started the thread; when
the item is deleted, its threads stay with the people who started them. People
invited to a Discussion by name keep it. A thread that a reader can't open, for example
after the item was converted, shows as an earlier comment that can't be read here. Exact and paged
message reads recheck source access, including roots outside the requested
page, so source revocation or unavailable material withholds the quoted
content. List/get summaries use the same source admission and omit the latest
content envelope on refusal; independently authorized Discussion metadata remains
visible. Addressed Agent intake carries the authored question and an authorized
compact Doc card (`docRef`, title, full revision, open-comment count and root
`threadRef`), not selected quotes or proposed before/after text. An unavailable
count or absent optional title is `null`; reading document text requires an explicit `doc.read`.
The count reuses the existing active Doc-filtered Discussion list and exact-root
source admission, then opens the first message with the same resource codec.
Known unavailable roots are excluded; malformed or failed evidence makes the
count unknown. The scoped list omits latest content, which might quote a different
Doc. List previews of proposals retain only the reason with the existing translated
label; full authorized human message reads still retain the complete proposal.
Proposal decision preparation uses the exact stored candidate and
current person, thread and Artifact authority. The canonical C3 codec derives a
write-only proposal-type marker before sealing; it contains no proposal text or
decision authority. The existing message row stores the strict open/accepted/
declined projection separately from immutable content and retry equality.
The admitted keyholding host opens the proposal and source, applies the complete
reviewed revision and passage checks, then seals the prepared body with the
existing Artifact codec. Home never opens encrypted Markdown. Its person-only
decision service rechecks current access and atomically commits the Artifact CAS
and same-row disposition through C3's supplied-transaction ports. A settled retry
returns the actual decision without rewriting the body or reopening the proposal.
These are unreleased development contracts; package and loaded-journey validation
are tracked in the coordination program, not a claim of released availability.

Pending passage comments reuse the encrypted Account draft document. Passage
and immutable submitted content are never put in the device-local supplement;
the latter retains only retry/routing metadata. Remount retries use the original
submitted payload, not subsequently edited composer fields. An authoritative
source refusal clears quote-bearing fields through the existing captured-field
mutation and flush lifecycle, preserving ordinary composer text and preventing
the same old remote draft from restoring a denied quote.

Client transport migration and package/live validation remain in progress. Earlier
Session-owned Discussion rows and drafts are undeployed 0.3 intermediates. Preserve
their bytes without a rekey or draft migration: plain rows convert, while encrypted
legacy rows without recipient envelopes remain unavailable through the existing
`keyReadiness: false` state. Old Session-addressed drafts remain stored and unread by
the new client; no Session-DEK fallback or legacy encryption mode is introduced.

For these development-only rows, colliding creator-scoped retry IDs normalize to
their existing Discussion IDs, including collisions caused by that normalization.
Unaffected retry IDs, authors, message/resource IDs, content and equality evidence
are preserved. Collective Session grants with history horizons cannot be copied
into resource grants without broadening access, so they remain on the source
Session only; Discussion owners keep access and can re-invite people. Neither
condition aborts conversion or deletes Discussion content.

An encrypted Discussion ownership transfer promotes only the successor’s
existing envelope for their exact current signed binding. The outgoing owner’s
device opens the Discussion key and seals a new ordinary recipient envelope
for its own current Account binding. The Home checks both bindings and the
opened owner slot in the transfer transaction, then writes the outgoing
envelope alongside the new owner and grant changes. An unavailable or stale
recipient binding refuses the transfer without changing ownership or grants.

The server can see discussion and message identifiers, sequence and archive state,
Account authorship, mention Account ids, timestamps, and Agent producer/run
provenance. It cannot read E2EE title or body content. Agent posts are admitted only
through the authenticated Session runtime carrier: public Account HTTP cannot forge
Agent provenance, and `requestedBy` is not authorship or access authority.

In r0.3f development, optional `Discussion.settingsV1` also exposes the
operational `coordination.autonomousCheckIn.afterTurns` override to the server.
It contains no content or encryption material and is read only with current
Discussion access; owner/admin authority admits replacement. Absent means
Account inheritance, explicit `null` means Never, and an unavailable read is not
an inherited value. The private composer's multi-recipient selection remains in
the existing Account-encrypted Discussion draft, not this operational column.

Per-Account read cursors are private server state. Unread and mention counts are
derived at read time from canonical rows; they are not copied into a materialized
inbox or counter. Discussion mutations publish content-free AccountChange wakes to
the Discussion's current resource audience. Follow and notification policy consumes
those facts elsewhere and is not decided by the discussion domain.
An attachment removal carries the affected message sequence in that same change.
A mounted reader uses the sequence to reopen the retained row through the existing
exact-message read, which still checks access. Coalescing preserves the affected
sequences for clients that missed earlier removals. The change carries no file
name, content, or key. On request, the exact read includes the viewer's
admitted key context from the same read snapshot. Clients can open that row in one
request and use the existing Discussion detail read with older Homes.

The `sessions.conversations` server feature is fail-closed and depends on
`sessions` and `sharing.session`. These are current development contracts, not a statement
that discussions are available in a released build.

## Session messages

```mermaid
sequenceDiagram
    participant Client
    participant Server
    participant DB as Postgres

    alt E2EE Session
        Client->>Client: Encrypt message
        Client->>Server: emit "message" { sid, message: { t: "encrypted", c: "<base64>" } }
        Server->>DB: Store encrypted envelope
    else Plain Session
        Client->>Server: emit "message" { sid, message: { t: "plain", v: ... } }
        Server->>DB: Store plain envelope
    end

    Note over Server: Later, sync to other clients

    Server->>Client: update "new-message"<br/>content: explicit stored-content envelope
    opt E2EE envelope
        Client->>Client: Decrypt message
    end
```

- The client emits an explicit `{ t: "encrypted", c }` or `{ t: "plain", v }`
  envelope. A legacy ciphertext string is normalized to the encrypted branch.
- The server enforces that the envelope kind matches the Session's persisted
  `encryptionMode` and emits the same canonical envelope in `new-message` updates.
  The storage owner `sources/storage/sessionMessageContent.ts` keeps canonical
  ciphertext in `SessionMessage.contentBytes` and JSON null in `content`; plain
  values and retained noncanonical ciphertext strings remain JSON envelopes.
  Reads reconstruct the logical envelope once before domain or wire projection.
  Historical JSON/plain/base64 rows require no rewrite.

### Private accepted-delivery and human-completion facts (0.3 development)

The existing user Message's `deliveryResolution` can retain
`{v:1,kind:'provider_accepted',content}`. Its content is an explicit Session-mode
envelope: `{t:'encrypted',c}` for E2EE or `{t:'plain',v}` for plain Sessions. The
opened value is `{v:1,acceptedAtMs,delivery:{kind,turnId}}`, with the actual witnessed
`newTurn`, `followUp`, or `steer` outcome, not the requested delivery intent.
`acceptedAtMs` comes from the host-observed acceptance event, never settlement
time or a historical inference.

The current publisher sends this optional envelope through the existing Pending
acceptance operation. Its canonical transaction commits or updates the same user
Message and removes Pending; it does not create an informational transcript row.
The writer rejects an envelope that disagrees with persisted Session mode before
mutation. The CLI uses the existing Session crypto owner and retains the first
envelope through retry/reconnect; plain Sessions require no fabricated E2EE key.
Existing mode-aware message readers expose only validated opened facts. Missing,
malformed, wrong-mode, or unopened detail remains unknown. Historical
`manual_handled` remains readable and is the only delivery resolution that denotes
terminal no-turn handling for transcript-publication policy; provider acceptance
does not replace terminal turn evidence.

A nonempty opened page containing only legacy/manual rows or unidentified
acceptance facts cannot establish zero accepted inputs. An actually empty retained
page is observed empty; a valid identified accepted subset remains partial history.

Permission and scoped Action confirmation completions retain their existing
private AgentState request/completion pairs. An authenticated request-scoped human
answer can additionally retain `answeringClientCategory` (`ios`, `android`, `web`,
or `desktop`) alongside its Account actor and exact turn identity. The category is
caller-reported context, not authorization, device identity, or presence; desktop
is reported only by an actual desktop host. Latency joins use the exact request
and turn identity plus witnessed request/completion timestamps. Older missing
identity/category stays unknown.

The request identities, tools, arguments, answers, actors and delivery details
remain private Session detail for opened-client projections. The timing-only
exception for Usage subject selection is described below; it does not make the
underlying records or human-loop results server-readable.
Usage's selected-Session reader and opened-snapshot projector honor the canonical
`access.capabilities.readTranscript` descriptor: an explicit denial prevents the
message read and excludes previously opened private work/permission/input facts,
without suppressing independently authorized Account accounting.
An opened snapshot or retained message page is partial evidence, not proof of
complete Session history. The existing [accounting disclosure contract](encryption-account.md#usage-accounting-03-development) is
unchanged.

### Server-visible Usage timing bounds (unreleased 0.3)

The owner decision of 2026-11-04 permits the decision and relationship timestamps
needed by How-you-work to be server-visible non-content metadata in both plain
and E2EE Accounts. `Session.usageTimingV1` records separate timing coverage for
the current metadata tuple and private AgentState; `SessionMessage.usageTimingV1`
records coverage for that message. Queued user inputs carry the same per-message
bounds on `SessionPendingMessage.usageTimingV1` until normal transcript materialization.
The existing mode/envelope writers project these values before encryption and
commit them with the corresponding content.
The persisted Account and Session modes still own envelope admission; timing
neither supplies a key nor permits opening an encrypted document on the server.

Each known component is a closed `{v:1,minMs,maxMs}` envelope. Two null endpoints
mean observed empty; a finite lower endpoint with a null upper endpoint covers
an open wait. Finite endpoints enclose all consumed instants and intervals,
including permission/confirmation requests and decisions, fork/replay/handoff
relations, and embedded message-event times. Gaps between the endpoints may
over-select Sessions. The field contains no request, tool, actor, relation or
target identity, prompt, arguments, answers, paths, or transcript text. It does
expose timing, whether a component is known empty, and open-ended timing coverage.

A missing field or null component is unknown. For the owner's Sessions, Usage
retains unknown components when the existing `updatedAt`/`lastActiveAt` activity
bound reaches the window start, alongside Turn, message, birth and untimed
relationship evidence. Message correction timestamps also preserve retained
rows whose old writer did not touch the parent. A writer cannot certify an old message history from a metadata
snapshot: each message has its own coverage. An older writer that changes a
covered component without supplying timing withdraws that component's coverage
in the same existing write transaction. Unchanged components retain coverage.
Later delivery receipts merge their timing into known message coverage; a receipt
alone cannot certify a message whose earlier coverage is unknown.
There is no startup backfill or read-triggered write. Normal writes lazily supply
coverage for their actual snapshots. Accepted legacy edge (owner ruling,
2026-11-05): an unknown encrypted Session silent since before the window can
hold an orphaned open wait without a live Turn; pruning may omit that derived
wait in the narrow range. Existing overlapping nonterminal Turns remain included,
and widening the range to the Session's activity recovers the historical evidence.
Known timing coverage retains its exact handling. A future activity timestamp
from client clock skew can over-include a Session until the window passes it;
it cannot exclude a recent Session or alter authoritative content.

The Usage query owner uses these bounds with existing clear Turn/message
timestamps to select subjects before fetching protected documents. For another
Account's shared Session, metadata and AgentState timing are treated as unknown
during selection, so returned membership cannot reveal those private bounds.
These Sessions remain conservatively included: finite transcript publication can
hide the live row's activity timestamps as well as the owner's private documents.
Timing is a writer-supplied selection hint, not an authorization or publication decision;
the existing access and envelope owners remain authoritative. This development
privacy change requires the requested independent security review before release.

`SessionUsageLimitWait` stores one row per Session waiting on a provider usage
limit: `armed` (whether an automatic resume is scheduled), `intentRevision` and
`dueAtMs` (when the resume is due). Like the timing bounds above, these are
non-content scheduling facts the server may see in plain and E2EE Accounts, so
the daemon can recover owned Session work without scanning Account content. They
carry no message, prompt or model text, supply no key and don't open any
encrypted document.

## Session storage modes

Sessions can store transcript content in encrypted-at-rest or plaintext-at-rest mode. This is a storage mode, not a transport-security or authentication mode.

Canonical concepts:

- **Server storage policy:** `required_e2ee | optional | plaintext_only`, surfaced through `/v1/features`.
- **Account encryption mode:** `e2ee | plain`, used as the default for new sessions.
- **Session encryption mode:** `e2ee | plain`, fixed at session creation so a transcript does not mix modes.
- **Client encryption requirement:** `follow_account | require_e2ee`, resolved strongest-wins from the synced Account preference, a UI device-local pin, and the daemon's `HAPPIER_ENCRYPTION_REQUIREMENT` override.
- **Content envelope:**
  - encrypted content: `{ t: 'encrypted', c: string }`
  - plaintext content: `{ t: 'plain', v: unknown }`

Write paths must enforce mode/content-kind compatibility:

- `e2ee` sessions accept encrypted content only.
- `plain` sessions accept plain content only.

Clients must parse the envelope and branch explicitly. Do not guess that content is encrypted.

`require_e2ee` is enforced at the Account-settings and Session-content choke points. A client must reject a plaintext Account envelope before publishing it, reject plaintext session creation or a create-or-load response, and avoid opening or authoring plaintext Session content. The UI device-local pin remains scoped with the existing server/account settings persistence; the synced preference reaches a daemon through the existing Account-settings snapshot and pre-spawn minimum-version hint. No relay API or separate UI-to-daemon policy field owns this decision.

In 0.3 development, `settings.set` at `account.requireE2ee` executes the whole
preference intent in the connected client, including its scoped local pin. Agent
and MCP callers reach that same owner; without an answering client the intent is
unavailable rather than applying only the synced half. Enabling checks the Account
mode and strengthens the local minimum before upload; disabling releases that
minimum only after the synced write succeeds. Action policy governs admission.

Missing client-requirement fields preserve the released behavior (`follow_account`). The daemon environment override can only strengthen the effective requirement; invalid non-empty values fail startup.

The Bot intake pause in 0.3 is a nullable, server-readable timestamp on the
Session. An owner updates it through `session.bot.set` in the same metadata
CAS as the Bot marker. The marker and related content retain their existing
envelopes. Workflow trigger admission records paused occurrences as skipped
with `bot_paused`. Channels and new child admission consume the Session
pause, and work already admitted continues. Resume clears the timestamp
and the skipped occurrences remain terminal.

Layout-1 Session owner metadata is a separate privacy contract approved by
`PLAINTEXT-ACCOUNTS-2026-07-30.6`. Current source carries one strict plain/encrypted
owner envelope through the canonical tuple and recipient projector. The server may
read the strict plain owner branch for a plaintext Account, but only the Session owner
may receive that branch. View, edit, admin, friend, and public recipients receive the
  strict shared projection and an authoritative Agent-state tombstone. Edit/admin is an
action authorization level, not owner-private data access. Current-format operations
require a current caller declaration. Release readiness remains gated by mixed-version
proof and the remaining integration/live checks, not by an operator activation mode or
legacy socket drainage.

In 0.3 development, the host writes each permission request with offered choices to
the Session transcript after admitting it, for every Agent: the tool, its input, the
request reference and the native choices, then its outcome and decision. An Edit
offered as a path and diff keeps only those two operands. The existing Session-mode
envelope protects that content, and every transcript reader can see it. Other private
Agent state stays with the owner. The decision still requires `approveRuntimePermissions`,
which the server checks when forwarding the response to the Session runtime.

In unreleased 0.3, authenticated Session detail can carry optional
`computerMachineBinding` (`homeId`, `machineId`) for a Session recipient or the
owner of an encrypted Workflow step who already has Use or Manage on that Machine.
The Home projects the accepted placement through the existing Machine permission
decision. The App and CLI can route a message to an encrypted step while its
owner metadata is still sealed to the Run. Public recipients and Session runtime
credentials do not receive the hint. The hint sits outside the encrypted documents.
Viewing the owner's real display still requires server-side Manage admission.

The canonical 0.3 compact list carries document descriptors rather than these full
documents. Its shared `agentStateDocument: 'redacted'` records the tombstone;
`'omitted'` means an owner document was not requested and never authorizes clearing
it. Neither case is encoded as a fake empty document. Full detail and read-batch
snapshots continue to apply the recipient projection above. See the compact-list
contract in [API](api.md#live-session-client-03-development-source).

The 0.3 development cold-display extension stores one nullable
`displayProjectionV1` beside the tuple. Protocol's single semantic projector
derives a recipient-safe shared leaf and an optional owner-private leaf, rather
than copying metadata or a UI row wholesale. Shared display uses the existing
Session content cipher; owner display uses the existing Account cipher with
the distinct `session_owner_display` purpose (kind 51). Account mode and Session
mode are checked independently. Both payloads declare their audience and
purpose. Owner display has the same binding semantics as existing owner
metadata: Account purpose separation, without Session-ID binding. Shared
display uses the Session content key that the client already generates before
create. Both leaves can therefore be prepared before the existing atomic
create, without reserving an ID or changing its interface. This claims the
existing owner-metadata privacy contract, not stronger Session binding.
The outer sidecar links to the metadata layout/revision;
it has no independent counter. Tuple updates commit it in the same CAS. A
shared editor cannot submit an owner leaf; the Server can retain the existing
owner ciphertext only when the prior display and captured owner tuple still
prove it unchanged. Revision is deliberately not encrypted into each leaf, so
this retention does not require shared editors to open owner content.

Only the existing owner-recipient decision may return owner display.
Collaborator, public-link and Session-runtime projections omit that leaf
structurally. Existing full-metadata socket updates need no duplicate sidecar
delivery: readers derive the same semantic display from admitted full content.
The shared leaf can carry `sessionTurnProgressV1` from shared metadata so a
Session list can show a retry before opening the full Session. Awareness uses
the current runtime status to decide whether to show the retry. Existing
display leaves without the optional field remain readable. Use matching 0.3
development writers and readers for the updated closed display shape.
The owner leaf's optional `systemSessionKind: 'voice_custody'` is derived only
from a hidden `systemSessionV1` with the current, legacy or retired Voice key.
It keeps hidden actionable Voice sessions in Activity custody without carrying
the private system key or making the display a reusable Voice-session authority.
The sealed owner leaf can carry `isBot: true` so the App can open the inline
Session display with locally available keys. Bot membership still comes from
the shared Bot record. Shared recipients can also open an inline Session
display with locally available keys. Plain Account owner leaves omit the hint,
including for E2EE Sessions.
A Bot appears once its row is shown or opened if the Account switches to E2EE
without access to the retained Bot record, or if a shared row lacks an inline
display or a locally available key. A write that projects the owner leaf from
the Bot record populates the display hint.
Both openers of the compact display leave out fields they don't know, so a
title written by a newer App stays readable. Known fields, the envelope kind,
audience and purpose stay exact, as do writes, the Home's admission and the
inventory for an encryption change. A new value of a known field still makes an
older reader refuse the leaf: add a new field instead, but never one that
restricts something, such as hiding a title, because an older reader drops it
silently.
The App can show an opened compact owner display while full owner metadata is
locked if the Home, Account, audience, key and source metadata revision match.
The in-memory evidence cannot establish a current display for a newer observed
revision. Display opening never establishes full-document readiness or
authorizes a mutation, role, request or Agent target. Missing or invalid display falls back
to the existing scoped full reader when a visible row, open Session or explicit
query/inventory needs it. A missing sidecar alone never starts a body read during
ordinary list bootstrap; the first demanded full read persists its repair.
Voice conversation History uses that same Session-list reader with a client-only
selection over opened owner summaries. Both the mounted History and its list
Action advance existing active/archive cursors past unrelated summaries until a
Voice page fills or the corpus ends. The selector is never sent to the Server;
no server-readable Voice facet or separate History index is created. An
unreadable summary keeps coverage incomplete even when those cursors end, and
discovery does not request transcript messages.
Fresh Server admission rechecks an owner
display's mode against the already-read current Account mode, withdrawing an
incompatible owner leaf without rereading documents or replacing captured
shared display. UI owner-content opening also matches the actual credential
material snapshot to the current Account key fingerprint, using the same
credentials-material owner as Account storage and metadata writes. A fresh
fingerprint alone cannot prove that old material opened current content.
Fresh-create adapters and tuple updates use that same semantic projector.
An ordinary tuple mutation withdraws the display sidecar with a warning if its
projection or sealing fails. An explicit `ensureDisplayProjection` still fails
when it cannot produce the required leaves.
CLI create likewise logs a default-on, content-free warning and submits a null
display sidecar when display projection or sealing fails. Full shared/owner
metadata validation and sealing remain outside this fallback and still fail
the create rather than publishing an incomplete authoritative tuple.
Missing or unopenable display after an authorized owner full read is repaired
through the existing tuple writer's explicit `ensureDisplayProjection` intent,
never a row mount or separate summary writer. The writer preserves unchanged
full ciphertext, refreshes a conflict from the winner and does not treat an
ordinary semantic no-op as proof that a missing display exists. Unavailable
owner material or a refused write leaves the full read usable and maintenance
deferred. Read-only, shared and Session-key-scoped readers do not gain Account
write authority.

Ordinary UI full reads return after publication and run display maintenance
asynchronously through that same tuple writer. Maintenance holds its own scoped
Home authority until the operation settles; failure is logged and leaves the
readable full Session intact. Explicit gathered-list maintenance still awaits its
CAS within the existing operation concurrency budget. CLI owner status retains
its explicit awaited maintenance.

Ordinary owner sync retains the existing privacy-upgrade discovery lifecycle,
including archived/offscreen rows. It gathers full snapshots through read-batch
after publishing list readiness, reuses operation-local fetched parts and keeps
the existing maintenance concurrency budget. Failure remains pending for the
next ordinary sync rather than starting a hot retry loop. Recipient-envelope
rewrap with the same Session key preserves display ciphertext; Account-content
mode transitions carry the target owner leaf through their existing atomic
transition. These describe development source; source/composed validation and
the combined managed-runtime live gate are separate from released availability.

Secondary-Home background lists do not open Session keys merely to complete a
display. Account-owned names and hidden-system visibility remain available
independently; visible rows, open Sessions and explicit inventory/query readers
drive shared-display opening through the existing demand owners. An owner-only
projection carries no shared-document readiness witness. A missing sidecar may
require the existing exact read for its owner envelope, but that read alone does
not demand the Session cipher or full-tuple display maintenance.

Current development role snapshots remain owner-private throughout this path.
The metadata writer accepts the canonical `work.sessionRolesV1` produced by the
role owner, seals it inside the Account-owned work category, and restores that
same nested field in the local domain view. Clearing the selected role preserves
the snapshot and notes. Context documents belong to the independent Session
Context stack, not to a new role-memory pointer; the retained-shape migration
is described in [Actions](actions.md#memory-documents-03-development).
Existing work-state and
headline fields keep their flat domain shape; role snapshots gain no flat alias
and never enter the recipient-safe shared projection.

Role source documents and published launch profiles use the existing Artifact
encryption and grant owners. Sharing a role does not disclose its referenced
profile or Saved Secrets. The launch-profile publisher rejects inline non-empty
environment values (including values not marked secret), publishes the value-free
definition, then updates the private profile record with the Artifact reference.
Private secret bindings remain on that record. Send a copy is an explicit client
file-export effect, not an access grant or a separately synchronized document.

#### Crews (0.3 development)

A Crew is a `crew.v1` Artifact and uses the Artifact envelope of its owner's
mode. An E2EE Account's header and body are sealed; the server doesn't see
names, rows or instructions. A Plain Account's Crew is readable by its Home.

Sharing a Crew with a person, group or Team gives them the whole document:

- its name, description, icon, row labels, jobs and row instructions
- each row's custom setup, including the Agent, model, permission modes, tool
  permissions and a fixed folder; a scoped tool permission can contain a path or
  part of a command
- ids of the Roles, Presets and Crews its rows use, with the saved Preset and
  Crew names
- ids of Team credentials and personal connected accounts chosen in a setup

It doesn't give them the referenced Roles, Presets or Crews. A recipient opens
those with their own access, and a start uses the recipient's own sign-ins. A
setup has no field for a secret value.

A portable copy (Store, plugin or a copy to another place) is a separate
document made by `projectPortableCrewV1`. It includes the Roles and Presets the
author could open. It leaves out account choices, configured Agents,
Provider connections and their models, fixed folders, Approval Profiles, scoped
tool permissions, environment values and references to Saved Secrets. A document
that still carries one of these is refused on publication and on opening.

A Session started from a Crew keeps its roster in owner-only Session metadata,
so sharing the Session doesn't show the roster to its readers.

Development Project authoring drafts retain their admitted original page,
selected dashboard (including its qualified Home when attached), Code location, file or commit, and built-in or qualified plugin companion in the
existing device-local draft supplement. The closed origin contains qualified
destination facts, never a raw return href or private plugin launch input. Plugin selection retains
its contribution and instance identity; the current registry admits the reopened surface. Ordinary New session origins are
distinguished from setup authoring, including when opened from Scripts. Explicit Send carries
that destination into `work.authoringOriginV1`. When the selected daemon
advertises the birth-origin capability, the existing private spawn request
carries the admitted origin into the runner's initial owner metadata at
`initializeBackendRunSession` → `getOrCreateSession`. The existing envelope
builder seals it with Account-scoped material for E2EE Accounts and uses the
explicit plain owner envelope for genuinely keyless Accounts. It never enters
the recipient-safe shared metadata or server-visible Session creation hints.
An exact owner read confirms birth persistence before recording the id-only
checkout relationship; no browser origin PATCH competes with startup publishers.
Older daemons retain the existing owner metadata tuple checkpoint. A negotiated
birth handoff with unavailable or unequal origin fails with the typed
`authoring_origin` phase instead of acquiring another writer.
Editing the launch Machine or folder preserves the original qualified Account,
Home and workspace destination. The existing device-local spawn-attempt custody
retains the writer choice for deferred/recovered ordinary creation; it contains
no new copy of the origin. Cross-Home creation and recovery bind Session and
operation custody to the admitted destination Account while retaining draft
and checkout ownership on the originating Account. Cold materialized Temporary computer recovery uses
the explicit legacy checkpoint before retiring draft and creator custody; a
failed publication keeps that recovery retryable. The field remains
owner-private in both Account encryption modes and does not establish Project
setup readiness.

Sharing rules:

- Plain sessions can share without `encryptedDataKey` because access is server-managed.
- Decrypting an E2EE Session or public share requires a valid encrypted data-key
  envelope; a direct grant may remain pending while its recipient completes
  Account encryption setup.

Once protected sharing is active, a rotated recipient's old classical key is
ineligible for both initial and later Session grants. Grant admission checks
the current recipient under the existing Account fence.

Direct Account sharing keeps key authority inside trusted clients. The public
`session.access.grant.set` Action and New Session access draft describe only the
desired recipient and access level. Before the physical grant or create request,
the UI or CLI/daemon host reads the exact Session DEK, verifies the recipient's
current Account content-key binding, and seals that DEK for the recipient. The
server then admits the grant and opaque envelope in one transaction. Plain
Sessions and recipients whose authoritative readiness is unavailable remain key-free;
an `encryption_inconsistent` recipient retains its repair-required locked state.
When preparing a new envelope, malformed readiness or an invalid advertised-ready
binding fails before the grant request; clients never reinterpret those failures as
unavailable readiness. A host unable to open the Session DEK can instead submit the
key-free logical grant for the server to recheck recipient readiness and any retained
tuple. Agents, plugins, and SDK callers never supply recipient-envelope fields
themselves.

Public-link creation follows the same custody boundary without reusing the
recipient-envelope format. The 0.3 development stored-content contract has one
publication owner for Session and ordinary Artifact subjects. A trusted key-holding
host generates two independent random values: an HTTP-visible lookup capability
and a fragment-only wrapping secret. The usable link is
`<viewer origin>/s/<lookupId>#k=<secret>`; the fragment secret never enters the
publication request, server response, access log, or content request. The server
stores only the lookup hash and, for E2EE content, the opaque DEK envelope wrapped
using the fragment secret. Plain Sessions and plaintext Accounts require no client
encryption key and send no wrapped key. Artifact mode comes from persisted
`Account.encryptionMode`, while Session mode comes from the Session.
Both public Session message adapters parse retained envelopes through the
canonical Protocol codec and reject a content-kind/mode mismatch before disclosure,
publication-use admission, or visit logging. A viewer's later decryption failure
is not a server-side confidentiality guard.

In 0.3 development, Artifact and Session public-link creation uses the Action
placement owner with captured caller provenance. Session-agent and Workflow
callers create links in the answering app, which delivers the complete capability
once through the existing private link-issued callback and Share sheet. Successful
private delivery omits the entire `url` field from the Action result, including
when approval is waived; transcript projection is not the live-result boundary.
A person creating a link directly from the CLI uses Account placement and receives
the complete link in their terminal without an answering app. These paths share
the existing keyholding creation owners and introduce no second link store.

Signed-in Artifact links in 0.3 development use the same keyholding and fragment
wrapping owners. `artifact.public_link.create/list/revoke` select them with
`audience: 'signed_in'`; omitted audience retains anonymous-link behavior. Their
URL preserves the Home UI base path and uses
`<Home UI base>/share/artifact/<lookupId>?server=<Home API URL>#k=<secret>` when
the host supplies its shareable Home selector. The authenticated
`artifact.public_link.join` Action receives only `lookupId`; its host consumes the
fragment through a transient callback. After opening the current content and
admitting it through the Artifact kind policy, the host binds the recipient
Account id and content public key to its current local Account encryption owner,
then uses the existing verified content-key binding to seal the DEK for itself.
The join transaction
creates only a fixed `view` grant and its recipient envelope. Revoking the link
stops future joins; grants already issued remain ordinary grants.

An E2EE Artifact opened by a Plain Account cannot create that envelope or a
durable grant. The host returns `recipient_key_unavailable` with reason
`plain_account` without delivering opened content to the recipient surface.
It creates no Account key, follow pointer, or stored fragment. Released Bot templates permit signed-in links
through their existing kind policy; drafts and anonymous template links remain
disallowed. A reviewed template release can include named principals and the
signed-in-link child under the same parent review. Its complete URL is delivered
only to the host's transient link-issued callback, outside the release result.
The release child ensures a link is enabled, preserving the existing lookup hash
and wrapped key under the publication lock. Later releases keep that bearer;
explicit link replacement or revocation stops new joins. Preserving a link emits
no new URL or secret callback, since the server cannot recover its fragment.
Selecting a signed-in link places the reviewed release on the answering client
that owns this callback; an ordinary release retains Account placement. A
terminal execution host without a private delivery callback reports the operation
unavailable before publication or grants. Read-only preparation can run on the
initiating CLI host before the answering client supplies delivery.
The authenticated client-dispatch carrier retains only the sending host's closed
child plan and admitted policies, bound to the exact parent Action and input
digest. The receiving executor reconstructs its existing reviewed-child port;
it does not prepare or approve the parent again. Callbacks, credentials and link
fragments are absent from these child facts.

In 0.3 development source, public Session visuals are read through the admitted
transcript message, not through a general Session-record capability. The existing
authenticated transcript writer can publish a small, server-validated collection
alongside its unchanged native message, including multiple tool results in one
row. The existing `surfaceItemReference` JSON column carries
`{v:1,references:[...]}`; no additional record store or message writer is involved.
Each current member retains the acknowledgement's exact original source address,
item id and revision for correspondence; these fields do not grant a parent Session
read. Older messages without an association do not acquire one from viewer prose
or caller-supplied item ids. The lazy public endpoint rechecks the same share,
Session, message cutoff and consent, then selects an admitted member by its
nonnegative `referenceIndex` and reads that exact current host surface item through
the canonical record owner. Each member is independently admitted: an unavailable item does not remove
its valid siblings or the message. Its record identity must still match
the acknowledged revision; deletion and recreation are not a continuation.
An explicit unsettled-fork import retry can enrich the same ciphertext row with
newly admitted members through the existing Message CAS. The retry preserves
content, local identity and sequence, and omission does not clear older members.

For an approved Ask visual, the existing Artifact additionally retains only the
native message binding and admitted item/revision correspondence in nullable
`transcriptVisualPublication` metadata. The key-holding writer derives the
candidate from the validated executed approval body; an approval index hint
alone cannot publish it. Native binding consumes the exact already-admitted
message body, and settlement uses the same transcript Item admission owner.
The association carries the existing receipt Artifact id so public and fork
readers can match that receipt without opening its private Artifact. These ids
confer no Artifact or parent-Session read authority. No private Action input,
decrypted E2EE body, content digest or key is added to this metadata, and neither
Account mode nor the native message's ciphertext and sequence changes.
If a fork cannot copy that settled item, its existing per-row origin retains
only the receipt Artifact id and source item/revision for an exact not-copied
notice. This source-only lineage is not an admitted association and grants no
parent or visual read. An unavailable derived visual never vetoes persisting
the successful approval outcome.

Visual records keep their explicit `{t:'plain',v}` or `{t:'encrypted',c}` envelope.
The browser opens an encrypted item using the same fragment-unwrapped Session
DEK as its admitted messages and validates the addressed item before rendering.
The fragment secret remains local during lazy reads as well as paging. Forked
messages use their child's published association and independently readable copy;
an original-address hint never authorizes a public parent read. A copied child
item can appear in the transcript even when its immutable original acknowledgement
has Board intent; the opened child's own destination must be `transcript` or
`both`. Ordinary same-Session acknowledgements must match the stored association's
exact item and acknowledged revision. A validated imported origin plus an exact
completed visual acknowledgement without a child association produces a
not-copied placeholder only; it cannot trigger a visual or parent read. Visible
visual bodies are disposed offscreen, with measured space retained and withdrawn
reads prevented from mounting a late body. A share-level
`networkOff` choice is publication policy, not a content/key rewrite. HTML stays
inside the existing opaque, network-closed bundle sandbox until its shared owner
admits a saved network policy. This describes development implementation, not a
completed managed-stack or browser security certification.

Artifact kinds use the single Protocol policy in `artifactSharingV1.ts` for browser
listing, public-link admission and people/Team/group sharing. Approval kinds and
the Home layout are excluded from all three; widget-area layouts are excluded
from the browser and public links while retaining people sharing. Unknown and
untyped ordinary documents retain generic document behavior. Both keyholding
Action hosts reject disallowed public-link creation with
`artifact_kind_not_shareable`, independently of UI visibility. The server also
checks this policy for Plain Accounts after opening their stored header (including
server at-rest sealing). E2EE headers remain opaque to the server; client enforcement
does not add a server-readable kind field. Existing links and people grants remain
listable and revocable through their access-authorized owners after a kind-policy change.

In 0.3 development source, approval request deduplication uses a structural
Home/Account/requester/request-id/Action/destination identity to derive its exact
Artifact id. The destination is the receipt's full explicit target (including
Project scope), otherwise its execution Machine or Session placement; display
metadata and the requesting Session do not substitute for execution placement.
Retained child Actions may share their root request id without sharing consent.
Action operands and the original-input digest stay inside the private approval
body: E2EE Accounts seal them, and Plain Accounts use their explicit plain
envelope without client keys. A rejoin opens the stored header and body and
checks the original Action, caller and input binding before returning the pending
request. Neither a deterministic id nor a server response grants replay or
decision authority. New deterministic ids occupy UUID8/variant-a and carry a
create-only scope proof containing just the old public structural id. Artifact
admission recomputes that namespace using the authenticated Account, including
for ordinary or opaque kinds, so a foreign Account cannot preclaim the new id.
No client secret is required for Plain Accounts. A retained owner receipt is
looked up by its original id before creating; foreign granted rows are excluded
before key opening, while ordinary access-authorized reads remain unchanged.
No content digest is placed in clear lookup metadata.

In 0.3 development source, a requester-bound approval has one host-internal
recipient exception: its creator prepares an Account View grant and the existing
recipient key envelopes for the exact recorded requester. The producer validates
the original closed approval subject, header/body agreement, requester, Bot and
execution Account, and operand digest before adding that recipient. It also asks
the existing manager-only Session grant inspector for that requester's current
transcript-disclosure and input-invocation access. Unknown, revoked, View-only or
unqualified access leaves the preview unshared; the Bot owner's authentication
cannot qualify a restricted Team grant for the requester. This lets
the requester open the sealed preview without enabling general approval sharing.
View access supplies no deciding-person proof and never changes the credentials
used by the original executor.
The signed confirmation subject routes the decision to the admitting Bot Session;
the original cause persona remains attribution and does not select that route.

The decision must come from the exact authenticated requester with current
entitlement and match the retained Action/input digest and original execution
binding. The requester supplies consent, while the Bot's original credentials
perform the effect. Settings Require/Waive changes confirmation policy only;
it never makes an Agent a person or grants Doc-proposal acceptance authority.

Protocol owns the V0 SecretBox framing and its current serialized-JSON payload.
The `fragment_v1` derivation marker distinguishes new links from
`legacy_token_v1` publications, whose wrapping key came from the released
server-visible path token. New Session publication and rotation use the same
fragment-only persistence owner as Artifacts and require an admitted viewer origin
and the public rate-limit dependency. Both Session POST routes accept the current
material without old-component negotiation; the Session-specific route rejects the former
`token` input. Retained legacy links remain readable, listable, revocable and
settings-editable without replacing their token or resetting usage. Rotating one
upgrades it to `fragment_v1` and requires the current viewer-origin admission;
replacing only a legacy E2EE wrapped key is refused, while replaying the identical
envelope remains valid.
Readers retain the released plain-JSON payload and
legacy Session route; they never substitute a lookup id for a missing or corrupt
fragment secret. This retains old link keys and routes without claiming their
confidentiality has improved. Released 0.2 Sessions also use flat layout-0 metadata;
the current recipient-privacy owner refuses that shape with
`metadata_privacy_upgrade_required`. Retaining the token/envelope is therefore not
proof that an unupgraded 0.2-created link can reopen. The owner's ordinary initial
0.3 sync discovers pending shared layout-0 Sessions, including archived/offscreen
Sessions, and delegates their exact-source upgrade to the existing metadata tuple
writer. On web, background discovery and display repair wait until the first
destination is usable. Account replay and Session list publication can finish
before the repair. A successful upgrade persists layout 1, which removes the
Session from legacy discovery on subsequent opens. Discovery is Account-scoped
demand: initial acquisition, recovery,
explicit refresh and real sharing/access changes request it; unrelated list
refreshes, agent-state updates and known message-only changes do not. Unknown
legacy change hints remain conservative. Concurrent demand joins one operation,
and a sharing change arriving during it retains a follow-up. Membership changes
that introduce a reader also wake a pending legacy Session's owner through the
existing share-change publication. Until the upgrade succeeds, the viewer shows
that the link is being updated by its owner. Public readers never bypass the
privacy projection to restore whole-metadata disclosure. This upgrade path is development source, not a claim
that a retained deployment or composed live journey has been validated.

In **development-only, unreleased 0.3**, `storedContentPublicShareOrigin.ts` owns
public stored-content delivery admission for Sessions and Artifacts. An isolated
origin is preferred whenever configured. With no isolated origin, the non-secret
Home setting `HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH` permits the configured HTTPS
public server origin. It defaults to false, applies live, and requires the Home
owner's `manageHomeSettings` capability to change; admins retain view access.
An explicit deployment env value takes precedence over the saved Home setting.
Each operation consumes one effective Home-settings snapshot for origin selection,
hostname admission, limiter configuration and its response. The request Host is
not a public-link authority. The strict response field is renamed in place from
`isolatedOrigin` to `viewerOrigin`, with all current consumers moving together;
there are no dual fields or compatibility aliases for the unreleased field.

The existing fixed-window public rate limiter remains mandatory for publication
and public reads. Enabling the hostname option does not bypass it or supply a
default traffic budget. Turning the option off stops main-origin admission
without revoking or deleting retained publications or resetting their usage.
Turning it back on restores eligible fragment links under the unchanged consent,
expiry, use-limit and revocation checks. Configured isolated links remain usable.
Legacy token URLs and their reader path remain unchanged; this option neither
converts those links into same-origin HTML nor bypasses metadata-privacy upgrades.
Local-service public exposures and private local-service web previews retain
their isolated-origin requirements; their origin owner does not consume this
permission. Private HTML Artifacts render an authorized local bundle in an
opaque sandboxed frame and do not require an isolated-origin shell.

Public Actions describe only the subject and publication settings. After approval,
the key-holding UI or CLI host returns the complete fragment URL in the create
Action result, without requiring a mounted share sheet or publication callback.
The existing E2EE Session transcript encrypts that result; diagnostic observations
redact the capability URL. Get/list results retain only safe publication settings
and cannot recover the wrapping secret. The server cannot assemble a usable new
fragment link. The unauthenticated viewer sends no Account credentials,
opens E2EE bytes in the browser, and renders ordinary text documents as text.
Binary Artifact references use the same authorized response, Account-mode
admission and browser decryption, then verify the opened size and SHA-256 before
creating a local object URL. Inert raster images use a native image preview and
PDFs use the browser's native PDF viewer with a download alternative on isolated
origins. On the main origin, PDFs are download-only with an octet-stream MIME
type; the HTML sandbox does not establish native inline PDF safety. Other
formats, including SVG and HTML without an admitted HTML Artifact header, are
download-only with an octet-stream MIME type. Replacing the content or changing
the link releases its object URL; no uploaded-file URL or authenticated request
is introduced. [HTML Artifacts](encryption-sharing.md#html-artifacts-03-development) use their opaque sandbox;
neither view has authenticated-app or host-bridge authority. This development contract
is not a claim of released availability or completed live validation.

Authenticated in-app Artifact previews in 0.3 development source use the same
preview-bytes owner as workspace files. Image, SVG and PDF bytes are admitted by
the canonical file classifier, then materialized as a local Blob URL on web or
a private cache file on native. That owner releases temporary URIs, including a
load retired before it completes. Artifact previews also obey the existing web
whole-file buffering budget (50 MB); Download remains available when a preview
cannot fit. The shared pdf.js and validated native SVG bodies are still under
integration. The current Artifact PDF mount retains the legacy browser frame;
it must migrate before the no-PDF-frame contract can be claimed. The replacement
bodies render PDF through host-owned pdf.js and SVG as an image, with native
validation rejecting active content. This authenticated-app path does not change the
isolated-origin or main-origin public-share policy described above.

The existing owner-only publication access log is also exposed through
`artifact.public_link.audit` in 0.3 development source. It remains a read Action
with the catalog's egress approval floor: the keyholding host verifies the
Artifact owner and the publication subject before requesting the existing audit
endpoint. The sharing UI consumes that Action rather than bypassing it with a
separate audit reader.

### Plaintext Personal Home search

Plaintext Personal Homes can maintain `derived/search.sqlite`, a Home-local
FTS projection rebuilt from canonical plain Session messages. It is derived,
replaceable state: startup reconciliation, live transcript mutations, restore,
explicit repair, and recognized SQLite corruption rebuild it through the Home
search lifecycle. The projection does not become a second transcript authority
and does not copy Account ACL or sharing state.

`POST /v1/home/search` is the one source-specific Home search endpoint. It is
feature-gated by `search`, authenticates a present user, resolves that user's
currently visible Session ids through the canonical authorization owner, and
passes those ids into the Home database query. Authorization therefore remains
query-time even though the plaintext-derived index can contain rows for other
users' Sessions. The endpoint is not a Universal Search aggregation service.

Home results are message-granular. The shared memory-search `summary` field
contains a match-centered snippet rendered from pristine message text, falling
back to the whole text only when it fits; callers must not describe it as a
guaranteed full verbatim message.

E2EE Session content is never admitted to this Home index. A non-plaintext Home
does not construct the lifecycle, advertise Home-search readiness, or expose a
usable Home search route. `capabilities.homeSearch` reports readiness only; it
does not authorize search and does not weaken the [Account](encryption.md#account-mode-invariant) or [Session](#session-storage-modes)
envelope rules.

## External Sessions secure refresh and publication

The daemon keeps a local list of followed Session IDs scoped to its Account and
Machine. On upgrade, the existing client-side identity backfill also discovers
legacy opt-ins by opening stored Session metadata. Once that local bootstrap
completes, passive restore reads only the candidate IDs and checks the current
link, Machine and opt-in from the client-opened metadata. The same flow uses
stored Plain metadata for Plain Accounts. Follow opt-in for encrypted Sessions
stays inside the encrypted metadata.

The 0.3 migration carries the Account checkpoint version returned by each
successful page commit into the next page. It retains completion in the
Account-and-Machine Follow inventory after the Home identity marker and local
Follow bootstrap both settle. Subsequent daemon starts can restore Follow
from the local candidates without reopening migration. A Machine without
local completion can still resume from the Account checkpoint and its
protected candidate pages.

In 0.3 development, historical import preparation uses the existing Session
message encryption idempotency key, scoped to the destination Session and
stable historical local id. Repeated source records with identical content
therefore retain identical ciphertext across page windows. The canonical keyed
synthetic nonce also binds the actual framed plaintext bytes; changed content
or destination produces different ciphertext. The stable writer continues to
reject changed content for an existing historical identity. No encryption
algorithm, Account-mode authority or server disclosure policy changes.

External Sessions keeps live Agent-source content opaque to the server. Its canonical live-refresh path is:

1. the daemon emits `external-session-transcript-invalidated`, a content-free event bound to the current machine, session, link, qualified Agent/source identity, contribution generation, and a non-reversible cursor identity;
2. the client requests one bounded authoritative `readAfterTranscript` through the existing machine-encrypted RPC path; and
3. only an exact-current `advanced` result may release items to the canonical transcript convergence owner.

The invalidation contains no transcript content, title, preview, `linkData`, raw Agent cursor, or source path. The encrypted RPC response protects the complete read-after payload; External Sessions does not define per-item encryption envelopes. `already_current` applies nothing. Stale or mismatched bindings, gaps or expired cursors, source replacement, source unavailability, and read failure all apply zero items. A gap requests one bounded authoritative resync; replacement, unavailability, and failure retain the last accepted authority and surface recovery instead of accepting a truncated transcript.

The default invalidation-to-`readAfterTranscript` path has a release-like p95 budget of less than one second and must preserve dedupe, gaps, anchors, and scroll continuity with at most one bounded read per coalesced invalidation. A ciphertext fast path is not an unconditional second protocol. It may be added only after a recorded failure of that latency budget or a mandatory continuity property, and then only inside an existing encrypted socket/RPC owner with the same canonical payload and cursor semantics, server opacity, and authoritative read-after fallback on gaps.

External transcript authority is separate from the session's `e2ee | plain` content-storage mode:

| `currentStorageState` | Read authority and publication ceiling | Sharing |
| --- | --- | --- |
| `machine_only` | The linked Agent source is authoritative while reachable; server transcript readers expose no rows. Accepted input is delivered from its Pending entry, whose content is then emptied; the entry keeps only its identity, receipt and request-equality evidence (for a plain Account an unkeyed hash of the request, which can confirm a guess of a short message). The runner stores no output row and reads this state once, when it starts, so it may only change while the Session is stopped. To its owner the Session shows its live facts (active, waiting messages, turn, open questions) like a `hosted` one; the three states below never do. | Not shareable; persisted import is required. |
| `server_partial` | The linked Agent source remains authoritative while reachable. An offline incomplete initial import is fenced at `acceptedThroughServerSeq`, and the UI may select that subset only while the matching public operation projection proves the same initial-partial fence. | Not shareable. |
| `snapshot_complete` | The Agent source remains live authority while reachable. Offline server reads are capped at `publishedThroughServerSeq` and require a complete publication tuple. | Shareable as a complete published snapshot. |
| `hosted` | The hosted transcript is authoritative; no External Sessions publication ceiling applies. | Shareable under the normal hosted-session rules. |
| `legacy_external_unknown` | Only inside the upgrade from 0.2, see below. A reader that meets it fails closed at sequence zero. | Not shareable. |

`legacy_external_unknown` exists only while a 0.2 database is upgraded. The merged 0.3 migration marks every predecessor `direct:v1:*` Session with it, and `20261224180000_settle_legacy_external_sessions` settles each one by the message table: with stored messages it becomes `hosted`, without any `machine_only`. That is what 0.2 showed and did, and it changes nobody's access. A `hosted` one holds what 0.2 stored, which can be less than the Agent's whole conversation. The same step restores the owner's read position from 0.2. No Session keeps the state after the upgrade.

The owner can also delete the Home's copy of such a conversation (`session.retention.copy.delete`, `DELETE /v2/sessions/:sessionId/retention/copy`). It runs the same transaction as the `remove_cloud_copy` retention mode: rows, waiting-input state, usage reports (0.2's only usage record, so Usage totals drop), grants, public links and Session-scoped Automations go, the Session and its link stay, and the row becomes `machine_only`. A running Session, or one with a waiting message, is refused. The App offers it only for a linked `hosted` Session with rows, and only after the linked reader found the Agent's own conversation on its computer, holding everything the person wrote in the Home's rows, in the same order (`/clear` and `/resume` in 0.2 relinked a Session to another conversation while the Home kept both). The App opens and compares both sides itself; no text or result goes to the Home. It asks again right before each deletion. The Home can't check any of this, so the route refuses every sign-in except a present person's App sign-in.

The server applies the publication ceiling before ordinary pagination and derived projections, including counts, list previews, latest-turn/attention state, exports, notifications, and friend/public/share readers. A failed or cancelled catch-up leaves the prior complete publication visible; only canonical publication advances the public ceiling.

The originating daemon stages transcript pages privately under the operation's
Account. Capture reads newest first, then historical import replays oldest first
and keeps the same job and acknowledged checkpoint across Resume. Source pages and
historical socket batches use their respective transport bounds. The daemon
keeps staging on the originating Machine until the operation's cleanup runs.

Server-readable publication metadata is limited to an opaque publication id, source observation time, and published server sequence. Raw Agent-source cursors and paths remain local or E2EE-owned, and content-derived watermark digests are not publication identities.

In current 0.3 development, materialization Start and import-bearing Resume/Retry acknowledge the committed, published operation revision before capture and historical import finish. The originating daemon continues the operation; clients follow its canonical progress and status rather than holding an RPC open until completion. Cancel records durable cancellation intent and stops before the next capture or import effect once the current effect settles. Accepted historical records and the prior complete publication remain governed by the existing publication fence. Empty linked sessions keep the transcript footer visible, and the durable operation presentation keeps its progress and controls visible after linked metadata is converted. Shared Activity projects that durable owner through the [External Session activity contract](actions.md#external-session-activity-03-development); queued publication validates credential and snapshot Accounts against the pinned machine connection before encryption.

Canonical owners:

- secure refresh schema and application decision: `packages/protocol/src/sessions/external/secureRefreshV1.ts`
- storage/publication state: `packages/protocol/src/sessions/external/operationV1.ts`
- server publication and sharing fence: `apps/server/sources/app/session/sessionTranscriptPublicationPolicy.ts`
- owner-machine predecessor reconciliation: `apps/server/sources/app/session/externalLinkedSessionStorageInitialization.ts`
- client read-authority selection: `apps/ui/sources/sync/runtime/external/externalSessionTranscriptAuthority.ts`
