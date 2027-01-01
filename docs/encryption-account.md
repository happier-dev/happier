# Account Encryption and Private Data

[Encryption rules](encryption.md)

## Home Cloud Sessions (0.3 development)

With the Account owner's consent, a Home Cloud Session is the exception that
lets an encrypted Account start a plain Session with plain owner metadata on a
Home whose policy allows it. The App checks consent for the selected Connected
Account before sending the draft to Home. When the Broker holds the vendor
credential, the grant covers the readable draft and transcript and the
credential stays at the Broker. For credentials copied to Home, withdrawing
consent, replacing the Connected Account credential or its held Saved Secret,
disconnecting the Connected Account, or turning off Account encryption erases
the Home's copy and blocks new key acquisitions.

## Restore receipt identity (unreleased 0.3)

`Deployment.restoreBackupId` retains the opaque backup selector supplied at
rollback admission as server-visible non-content metadata beside receipt lineage.
Receipt reads project the same optional id. Backup configuration, credentials and
backup payloads remain in their existing private content and storage paths.

## Applied telemetry settings (unreleased 0.3)

The existing private Own-server Machine result can carry per-service telemetry
facts in `machineResults[].telemetrySampling`. The normal Plain or Account-sealed
Receipt content carries the service key, optional `authored` or `managed`
sampler provenance, and optional `collectorOrigin: 'appOwned'`. The Home
transition and Receipt header carry none of these facts. The record carries no
endpoint, token, sampler value or ratio. Earlier Receipts omit collector origin.
Matching development readers open the closed private content shape.

## UI material-opening ownership (0.3 development)

`apps/ui/sources/sync/encryption/scopedAccountEncryption.ts` retains one current
`Encryption` owner per Home for focused, concurrent and explicitly scoped Account
readers. Equal credentials recaptured from storage reuse that owner and its
existing successful envelope openings. The original captured credential and the
new credential must both match the full material snapshot. The owner's identity
also includes the persisted Account encryption identity, read through the canonical
identity reader. E2EE material must pass `resolveCurrentAccountScopedCryptoMaterialSnapshot`,
including public/private consistency and the persisted content-key binding. That
owner derives the key pair once per credential key bytes and drops every derived
pair when any Home's Account leaves (`homeAccountChange` `accountLeft`). It
retains a pair only when the caller names the Home and that Home still holds
those exact credentials at insertion (`isHomeCredentialCurrent`), so a read in
flight across a sign-out or re-key derives for itself and retains nothing. The
content-key binding is still checked on every call, and different key bytes never
reach another Account's pair. Plugin Data, hosted artifacts, Automation run detail
and Workflow Actions read material only through it; Plugin Data, hosted artifacts
and Workflow Actions name their Home, the other readers derive without retention. A bearer,
material, Account or captured-endpoint change replaces the owner. A change in the
persisted mode or key identity retires material through the same path as credential
withdrawal. Signals use the shared full-identity comparison; equal-identity
invalidations and observation withdrawal preserve the owner,
including through connect, disconnect and resume. An invalidation without an
admitted mode requests canonical re-admission on the next resolve, rather than
retiring material by itself. Concurrent snapshots and realtime consumers validate
current credentials and reacquire through this owner rather than treating a retained
cipher as lifetime authority. A focused Home applies a changed material owner through
its existing runtime replacement, including the socket's cipher.
Readers still require their current Home, Account identity and row/access
admission; retained material does not grant authority while an observation is
unavailable. A transient mode-read failure rejects only that resolve with a typed
retryable error; it does not retire an already current material owner. A later
demand can retry without discarding successful key openings. Retirement cancels pending
key openings and withdraws retained results. Plain Accounts have no `Encryption`
instance, even if historical credentials remain unchanged during conversion;
returning to E2EE obtains a fresh owner from genuine available material. When this
device kept its keys (`custody: 'historical'`), the same owner also holds a
read-only Session reader. `resolveSessionContentReader` lends it to Session readers
only, so encrypted Sessions the Home still delivers a key envelope for stay
readable as history. It cannot seal, and it never decides Account mode. Keyless
credentials remain keyless. Authentication/provisioning and transient domain-local
inventory/settings/action or sealing operations can still construct standalone
encryption instances. Those instances do not supply the installed Home or scoped
Machine-RPC material owner.

Settings writeback and exact legacy Settings retirement share final material
admission through `accountSettingsWriteMaterial.ts`. They validate the current
persisted identity before sealing, and writeback re-admits after awaited baseline
or intent preparation. A mismatched binding or retired cipher returns
`account_settings_encryption_material_unavailable` before sealing or posting;
retained raw private-key bytes cannot authorize a write. Plain Settings remain
keyless and use the explicit plain envelope.

Account change-feed hints for names, usernames, linked identity providers,
Connected Services and settings versions preserve that material lifetime when
every hint field is a known non-encryption change. Unknown, malformed or mixed
encryption hints request mode re-admission. Same-Home reconnection resets the outgoing
runtime before acquiring replacement material, so the reset cannot retire the
new owner.

Within that owner's existing Home/Account generation, exact encrypted-key bytes
identify its pending openings and successful result. Concurrent readers join within
the existing demand class; an interactive request can open the same key ahead of a
held bulk opening. Both classes reuse a completed success. Cancelling a reader withdraws only
its result; scope retirement cancels physical work. Newly demanded interactive
keys retain the existing interactive Worker queue. Failed openings are not retained,
and generation or recipient-material changes discard prior openings. Each result
uses independent key bytes and rechecks its borrower's currentness.

The generation moves only when the owner's Account/server scope changes; material
withdrawal retires the owner as a whole. Installing, replacing, rebinding or removing a
Session key changes no Account material, so it does not move the generation: it retires
only that Session's previous reader (its `SessionEncryption` currentness and its
encryptor's native work) and advances that Session's reader generation. A capture that
names one Session (`sessionId`: a by-id Session read, Session data-key envelope preparation)
ends on that Session's re-key; Account-scope captures and pending openings keep running.

An opening has three distinct outcomes. A key; `null`, which means only a completed
cryptographic refusal (this recipient cannot open the envelope); or a rejection. A stopped
opening (the borrower's signal or currentness, a generation, recipient or Account-material
change) rejects with `DataKeyOpeningCancelledError`; any other rejection is a runtime
failure. Readers publish a locked row only for a refusal. A cancelled read publishes no new
state, so last-good rows stay until a current read completes.

An opened key is pure crypto work, not an access grant. Machine acquisition still
reads and admits the current row, access, envelope and version before reusing that
work. Account currentness and Session tuple read/CAS checks also remain required.

An owner Session host can reuse the tuple it has applied when a fresh by-ID
reply still carries the same authorized owner role, key envelope, revisions and
metadata and AgentState bytes under the same Account encryption identity. Other
Session facts still follow the fresh reply. A write checks its normal CAS
preconditions even when the host still holds an opened tuple.

The web crypto adapter separates explicitly interactive Machine-RPC openings from
bulk hydration in the existing queue and stateless Worker transport. Each demand
class lazily reuses its own Worker; recipient keys travel per request and are
wiped by the canonical Worker handler. Cancellation or a transport fault retires
only its own class. No queue timeout or retry is introduced. Opt-in
`sync.crypto.worker.web` telemetry records queue wait, elapsed transport service
and queue/in-flight counts without key material. Elapsed service includes Worker
startup and renderer delivery; it is not a Worker CPU measurement.

## Public-profile disclosure boundary (development integration)

The [public-profile development contract](../apps/docs/content/docs/accounts/public-profiles.mdx)
requires explicit plaintext disclosure for both Account modes. The development
publication row and domain actions store only the admitted disclosure without
changing Account mode or key columns. The development server advertises
`account.publicProfiles`, enabled by default and configurable by the Home operator.
That advertised capability does not establish released availability or completed
integration validation of the publication, media and rendering paths. Private Usage, settings and draft
Artifact reads retain the [Account-mode and envelope admission](encryption.md#account-mode-admission-downgrade-pin). Locked or
inconsistent E2EE source material cannot become an empty synchronized profile.

Publish and explicit Apply must carry only consented generated facts and, when
selected, the exact normalized public image/settings copy. The first Publish
reviews that disclosure and includes daily facts refresh; later Apply and Undo
use the ordinary Action policy without another profile review sheet. That image is a
separate server-readable disclosure, including text already baked into its
pixels; masking generated fields cannot redact it. Private selection/preview
must upload no image. Facts refresh may retain the applied copy but cannot read
new local images, draft layouts or plugin definitions. Publication must neither
change Account mode nor create, require or upload Account key material for a
plain Account. The private physical file backend is a custody boundary, not
proof that these deliberately disclosed bytes are client E2EE.

## Raw Account-KV cipher (0.3 development)

`packages/protocol/src/crypto/accountKvCipher.ts` owns raw Account-KV cipher
selection for the app, CLI and daemon. Persisted Account mode
selects the representation: plain Accounts keep explicit `{ t: 'plain', v }`
envelopes without creating or requiring any Account key. Before the Account
write switch, E2EE writers use the Account content private key with the existing
AES-GCM V0 frame. After the switch, they seal current Account KV with the admitted
content root. The app and CLI admit rotated custody only when its content root
matches the Home's current rotated Account fingerprint. Current-only custody can
open and replace current KV rows using their observed versions.

After a recovery rotation, the 0.3 development app first tries the current
key. If it cannot authenticate a retained KV row, the app can retry with
recovery history scoped to the admitted Account and Home. History is
read-only. A later write uses fresh Home authority and current key material.

Recovery-secret readers accept both released raw secretbox rows and data-key
rows. Data-key-only readers accept data-key rows and fail closed on historical
secretbox rows: the derived key cannot recover the recovery secret. Explicit
plain/encrypted envelopes are parsed and checked against Account mode; failed
opening never becomes plaintext or empty/default content.

An ordinary raw JSON KV read returns the authenticated value with the observed
row revision. Reads leave the Home's ciphertext and revision intact. This
applies to Todos and internal Tasks, workspace tabs and handoff, Coach finding
suppressions, and SCM reviewed marks. Explicit Account mode conversion uses its
own atomic migration with the original bytes and revisions.

## Account pet library (unreleased 0.3)

Custom pets follow persisted `Account.encryptionMode`. A Plain Account sends the
released plaintext create package; the Home validates it with
`validateAccountPetCreateRequestV1` (`packages/protocol/src/pets/accountPetCreateValidation.ts`,
decoded with sharp) and reuses an identical plaintext package digest.

An E2EE Account's writing client runs the same protocol validator, which checks
atlas header dimensions before invoking the platform decoder (canvas on web,
Skia on native, sharp in the daemon). The writing client seals with
`sealAccountPetPackageV1` (`packages/protocol/src/pets/accountPetEncryptionV1.ts`).
The captured Home's admitted Account policy selects the format for both
Account-scoped domains. `account_pet_metadata` (kind byte 53) holds the
manifest, origin, spritesheet media type, plaintext digests, opaque bounds and the
neutral look cell. `account_pet_spritesheet` (kind byte 54) holds the sheet's padded
base64. The create body is `{ content: { t: 'encrypted', c }, spritesheet }`, where
the spritesheet carries the packed ciphertext frame in padded base64, its byte
length and its SHA-256. The Home admits both Account envelope versions for these
two purposes, applies ciphertext bounds derived from
the configured pet manifest and spritesheet limits, and measures count and byte
quotas on ciphertext. Route admission uses the same configured limits. It stores `contentMode: 'encrypted'` on the
package and asset rows, the envelope in the manifest column, an empty origin and an
`application/octet-stream` asset. Server-visible fields are ids, ciphertext sizes
and digests, version and timestamps. The UI uses `findMatchingAccountPetV1` against
the opened library for registry-origin reuse and for package-digest reuse when
copying a bundled pet. A match returns the existing pet without spending quota
or offering a delete Undo.

`createAccountPetLibraryReaderV1` is the client read boundary. A Plain Account
reads only plaintext entries and an E2EE Account only sealed ones. Retained
ciphertext of the expected purpose can open with the Home's authenticated
predecessor history. Opening the spritesheet binds the decrypted bytes to the
opened entry's digest and media type. A mismatch, a failed open or unavailable
material omits that entry, so faces keep their seeded fallback. A plaintext create for an E2EE
Account, a sealed create for a Plain Account and an inconsistent E2EE binding are
refused with `account_encryption_mode_mismatch` before any bytes are written, and
the persistence transaction re-decides mode against the persisted Account. The
Account-mode transition still requires an empty pet library. Before the
password prompt, the app reads the Home’s blocker summary and opens the linked
Doc headers locally to display their names. The commit owners still decide
whether the transaction may proceed.

## Shared internal Tasks (0.3 development integration)

Tasks retain their owner's single `UserKVStore` `todo.<id>` content row. Explicit
Account, Team and Group grants use the shared resource-access evaluator; a Team
grant follows live membership. Plain-owner sharing adds grants without rewriting
content or requiring Account keys. An E2EE owner instead promotes the row with a
client-generated task data key: client reseal, owner/recipient key envelopes,
version CAS and the grant commit together. The server never receives that key
or task plaintext. A keyless Plain recipient cannot open an E2EE owner's task.
A member who joins after the share gets their envelope from the owner's app on
the Team-change wake and reconnect that also repair Team labels. That pass asks
the owner-only owed census (`GET /v1/tasks/recipients/owed`) once. The server runs
the ordinary census for each owned Task that has a grant and returns only those
that owe an envelope, by the shared `isResourceRecipientEnvelopeOwedV1` predicate
the client seal step also uses. The app then seals and fence-commits just those,
so outsiders and removed members get nothing new and nothing owed costs one
request. Until the owner's app is online, the member sees the Task as
`recipient_key_pending`. `tasks.internal.prepare` remains the explicit repair.

The existing Account-KV classifier recognizes `{ t: 'encrypted', k: 'task', c }`
as `current_resource_encrypted`. Ordinary raw KV reads and writes refuse it;
authorized task-resource operations consume that same classifier with the
resource usage. Old clients retain the existing typed KV `426 update required`,
not a filtered task list. Missing and inaccessible tasks have the same refusal;
authorization precedes conflict disclosure. Removing the last effective grant
denies the next read or write, without pretending to retract previously read bytes.

The existing Account encryption transition inventories original task bytes and
revisions and converts shared tasks with their recipient envelopes in its atomic
mode change. It does not copy tasks into another store. Sharing discloses the
whole stored task, including notes, links and linked Session titles, but grants
no access to those Sessions or to referenced tasks. Share-sheet composition and
loaded-client certification remain integration work, not released availability.

Task attempt, assignee, report and branch fields live inside the same content
envelope. An owner can delete a Task through the resource endpoint. The delete
transaction removes the content, access grants and recipient envelopes, with a
revision retained on the KV tombstone to fence stale writes.

### Internal Task comment keys (0.3 development)

An internal Task's first comment creates its single thread. Exact lookup first
admits the Task reference through the existing Task access owner, including
restricted-Team sign-in, then resolves the Discussion ID from the admitted Task
row ID. Task grants supply the thread audience. The thread has zero
`DiscussionGrant` and `DiscussionKeyEnvelope` rows.

The thread uses the Task's encryption mode. In E2EE, the client wraps a separate
Discussion data key under the Task data key. Task Discussion creation and
Account-mode conversion both require canonical padded base64 that decodes to
more bytes than the raw data key. The first comment and any required promotion
of a private Task to its own data key commit together. Readers open
their existing Task recipient envelope, then use the Task key to unwrap the
Discussion key. New Team members receive the Task envelope through the existing
owed-key delivery. The thread adds no startup owed-key read.

After recovery-key replacement, an Account that still has access to a shared
item receives its stored recipient envelope. A client with active encrypted
custody can use its Account recovery history to keep editing or posting when
the grant permits it, even while the owner is offline. The recipient still
needs an updated copy, and any newly sealed copy uses the recipient's current
key. The Inbox uses the same read rules for unread comments and reports
incomplete results if a required envelope is missing.

Account-mode conversion inventories a Task-linked Discussion against its owning
Task, including unshared Plain Tasks with comments. The client uses the Task
conversion's keys to open the source Discussion key or wrap a new one under the
target Task key. The existing signed Account transaction commits the Task,
Discussion content, and staged attachments together.

Deleting an internal Task removes its Discussion, messages and attachment
rows in the same transaction as the Task's grants and key envelopes. Before
those rows are removed, the attachment service records the exact private file
paths under the Task owner's existing upload custody. It deletes the files
after commit. If storage is unavailable, the deletion still succeeds, the
server logs the cleanup failure, and Account erasure can remove the retained
files.

## Shared Collection items (0.3 development integration)

Collection sharing retains the owner's single `PluginCollectionRow`. Explicit
Account, Team and Group grants use the existing resource-access evaluator.
Persisted `Account.encryptionMode` decides the content layout. Plain sharing adds
grants without acquiring or fabricating Account keys. On first share of an E2EE
row, its host opens the existing Account payload and re-seals it with a generated
per-row data key. The row revision assertion, `{ t: 'encrypted', k: 'collection', c }`
content, owner and recipient key envelopes, and grant commit together. The server
receives neither the data key nor private logical fields.

The shared Collection codec requires the opened row key for marked content; it
never falls back to Account material. Authorized reads can open an older wrap
with the admitted Account's recovery history. That key is available to decode
the row for the read. Edits to shared rows, additional grants, and recipient-key
repair require the current recipient wrap. The existing
Account encryption transition carries recipient wraps when converting shared rows
to E2EE and removes them when converting to Plain. Recipient key readiness uses
the same signed Account content-key binding as other shared resources. An E2EE
item remains unavailable to a keyless Plain recipient. In 0.3 development, the
existing Team change wakes the owner's App to ask Home which of their rows owe
a recipient key.
When an owed row's sealed share record names the recipient or their qualifying
Team or Group, the App opens the row to verify the current key and uses
`commit-keys` to deliver the recipient's copy. A row that cannot be repaired
stays owed for the next wake or owner read. Only the owner hands out keys. See
[the owner's record of shared items](encryption-sharing.md#the-owners-record-of-shared-items-03-development-contract).
The sharing client can also deliver on an owner's addressed `get`, which reads
the row's census, or `sharedWithMe`, which includes owed censuses only for the
reader's own rows on that page.

Grantees receive the complete logical item, including its declared server-readable
projection. Those declared fields were already plaintext and indexable to the
server; sharing adds no projection fields. Authorization precedes content and
revision disclosure, and a revoked grant refuses the next read or write. Content
already read cannot be retracted. Editors can preserve existing Collection and
host relations while changing content, but changing relation fields returns
`collection_relation_unavailable` without resolving the owner's private targets
or uniqueness collisions. Only the owner can change those fields.
Logical deletion removes the item's grants and
recipient key wraps in the same transaction; recreating its row id starts with
no audience and cannot re-expose new content to former recipients. Physical
forget retains its existing cascade. This is unreleased integration work pending
Coordination's encryption review and loaded-runtime replay.

## Items encrypted before a recovery-key replacement (0.3 development)

An owner's own copy of an item's key stays sealed to the key they had when it
was written. After a replacement the owner reads the item through their recovery
history. Reading changes nothing.

**Artifacts, Workflow definitions and Discussions.** The CLI's first edit or
share reseals the owner's copy to their current key, then continues. The item's
content key stays the same, so everyone else's copy keeps working. An Artifact's
content key and private revision metadata key are replaced together. The App
edits and shares with the key it already opened.

`refreshOwnResourceKeyCopyV1` writes an OTHER recipient envelope. That envelope
carries no author proof. The helper uses the device's verified current
recipient and requires the key to open the item's stored content. The Home
accepts the copy from the owner while the stored copy still matches the one
they opened. A concurrent change returns `artifact_data_key_changed` or
`discussion_data_key_changed`. The item keeps its last-changed time.

Discussion requests signed for an Agent or API token keep their existing
refusal.

**Tasks.** An owner's next edit can refresh their copy when the Task was
created before replacement. The App can also refresh it through its resource
envelope repair pass. The refresh keeps the existing Task key, so recipients
can still open the Task after an edit.

## Team-owned Artifacts (0.3 development)

A Team can own an Artifact. The row then has a Team and no owner Account.
Creating one requires the Team's settings-management capability. The item takes
the creating admin's persisted `Account.encryptionMode` and keeps it in
`Artifact.teamEncryptionMode`. Later changes to that person's Account mode never
rewrite Team content.

**Who holds keys.** An encrypted item has one content key, sealed separately for
each Account that may read it. Active Team members read through membership; other
people need a grant. A new encrypted item can start with only its creator's key.
Private revision metadata has a second key that only people who manage the item's
sharing receive. A member with an edit grant can save content but cannot write
that metadata; Home refuses it, and the App and CLI leave it out
(`canWriteArtifactRevisionProvenanceV1`).

**Late joiners and repair.** Home cannot create a missing key. Someone who
manages the item and already holds its key prepares one for each reader who is
owed it, using the same recipient census and envelope commit as other shared
resources. Home gives the full recipient list only to people who manage sharing.
Until a key arrives, Home lists the item for that reader with `availability`
`locked` and reason `encryption_material_unavailable`, without its title or
content. Opening it answers 409 `artifact_content_unavailable`. Someone without
access gets 404 and no list row. When a reader replaces their recovery key, Home
keeps their existing copy for ordinary reads so the client can open it with
verified recovery history. A manager can also use their retained copy to hand
over an item. The recipient census still owes each reader a copy sealed to
their current key.

**Last managing keyholder.** `readTeamArtifactCustodyLossInTx` decides whether a
change would leave an encrypted item with no active Team manager who holds a
usable key. Replacing a recovery key preserves the manager's copy, even when
they are the only holder. Leaving, removal, suspension within the Team,
demotion, Account erasure, and a mode change are refused with
`artifact_key_handoff_required` in that case. The person first opens the item
while another manager is in the Team, so that manager receives a key, or deletes
the item, and then tries again. The refusal names the affected items.
When a recovery key is lost, the person can reset it after proving their identity
with a linked provider. The reset confirmation names how many encrypted Team items
will lose their last managing keyholder. Resetting leaves those items in the Team,
where they appear locked to people without a usable key.
Erasing an Account does not wait for a Team that has no other active person: nobody
is left to receive a key. That Team's items stay stored; only somebody who already has
their own key can still open them (a suspended member who is restored, a direct share).
Suspending an Account from Home administration and removing a directory source
are not refused. The App, the CLI and an agent's approval request first show the
items that will have no managing keyholder (`readTeamArtifactCustodyReview`).
Those items stay locked for anyone without a key until that person returns.

Someone who may delete an item can delete it while it is locked, in the App, on the command line, with an API
token or by approving an Agent's request. The caller reads the kind that Home stores with the item and applies the
same role and kind rules as for an open one; Home still decides the role and the revision, and that kind only
opens a delete Home already allows. Kinds that nobody may delete directly, dashboards and items without a stored
kind stay refused.

Keys already received cannot be taken back. Removing someone ends their access on
Home; it does not re-encrypt content they could already read.

## Native exception issues (0.3 development)

The Triage exception scan orders each Account or shared issue group by the
server's existing Collection row write time and physical row ID. The server
pages authorized rows before the keyholding client opens their bodies. The
issue's logical `updatedAtMs` remains private in E2EE mode. A metadata write
that advances the server row clock can move an issue earlier in a later scan.
Own and shared recency pages carry the authenticated reader's existing
AccountChange cursor from the same snapshot as the rows. If continuity
changes or is unavailable during the scan, the source reports incomplete
coverage and Triage preserves retained issues.

Raw telemetry stays on the Environment's collector Machine. That includes each
exception occurrence and its stack, in the collector's daemon database (P5
retention). The shared secret redactor runs once at OTLP ingest, before storage,
grouping or any read. The Account-native issue record (D30) is one row in the
`happier.telemetry` `exception-issues` Account Collection. It holds the title,
fingerprint, status, counts, first/last seen, last release and resolution. Optional
`applicationOrigin: 'browser'` is private issue content, derived only from the
OTLP instrumentation scope `app.browser.errors`. The collector retains it on
occurrences and groups; a mixed group retains proven browser provenance even
when its newest occurrence is from a backend. Older retained occurrences have
unknown origin and are never relabeled from stack or message text. The native
source carries the marker into the investigation projection so browser
investigations can seed Ask through the Session authoring owner (D30).
On an E2EE Account its logical fields are private Collection content. Only
`environmentId` (already server-known) and the row id are server-readable. The
row id is the Collection's Account-mode identity tag over Environment and
fingerprint, so app error text never becomes plaintext metadata.
If the initial Team grant is refused, its typed code and target Team are
private fields on the issue row. The issue owner can retry with the Collection
Grant Action. Explicit collector refresh acknowledges a settled grant and clears
the diagnostic. Deliberate revocation follows the Collection's existing path.

Exactly one writer exists: the collector daemon's telemetry plugin, under its
signed-in Account. Exporter identity never selects the Account or supplies keys. A Plain Account
uses the Collection's existing Plain content envelope. Opening the issue
summary uses Account Collection access. Reading an occurrence uses the
Environment's collector admission.
Without Account storage, raw occurrences are retained and the writer reports a
typed unavailable state. An explicit refresh then replays the retained groups;
there is no plaintext fallback. For Team-owned Environments (D34), the same
writer arms a Team `view` grant through the existing Collection sharing owner
(per-row key, recipient envelopes) as it creates each record. Grants are armed
only then. When a Project moves to another Team, or to a person, the previous
Team keeps `view` on the records that already exist. Those records keep updating
until the owner revokes the grants with the existing sharing Actions; this is an
accepted, visible glitch. New records follow the current owner.

Home admits each Resolve, Reopen, and Ignore request for Environment members
and anyone allowed to deploy that Environment. Guests of the shared running app
can only read its issues. The collector executes admitted
requests and writes the issue record. The Action results show its status,
count and last-seen. A Collection grant gives the recipient read access to the
record. Revoking that grant withdraws record access.
The collector looks up an opened exception stack and source excerpt by
Environment, issue fingerprint, and occurrence ID. If the occurrence has
expired, the stack and excerpt are unavailable even while the issue remains.

## Usage accounting (0.3 development)

Usage numbers, models, Agents and times remain server-queryable for both plain
and E2EE Accounts, like Happier-session usage. This is deliberately not an E2EE
numeric payload. Native source consent discloses this before capture. Prompts,
replies, file paths and file contents are not accounting fields. Source-root,
native-session and project identifiers use scoped opaque keys; an opaque key is
not a path label. Native-only human labels use the optional `label` on the
existing Project Account organization row: encrypted for E2EE Accounts, plain
for plain Accounts, and opened by authorized clients. Exact existing Workspace
references may supply their accepted Project identity, but capture does not
create a Workspace reference merely to label native usage, because that row
would also carry a root path. The collector retains its local project witness
in sealed pending custody while Account Project admission is unavailable.

Measured finite Run receipts are credited to the admitted requester's Account.
They use the Run's Session when that Account owns it. Detached Runs and guest
Runs on another Account's Session appear in the requester's Account Usage.
The Home deduplicates Account receipts by observation identity. Account-only
receipts carry measured deltas, since cumulative snapshots need a counter stream
identity. If the Agent omits measurements or an older Home rejects the receipt,
that Run contributes no total.

The compact Usage filter inventory includes opaque Project-to-Machine
associations from the same authorized accounting read. The page filter and
the Usage Action share the Project title projection. An E2EE Account's daemon
can save a native checkout path with its label in the same encrypted Project
organization row. Authorized clients open the path to tell same-named
checkouts apart. Organization Action receipts omit the path, and the row
cipher drops it when sealing a plain row.

Runtime usage keys are scoped to the device and native Session independently
of the capture root. When device custody is unavailable, cumulative snapshots
and observations the producer can present again wait for the next presentation.
Codex's cumulative snapshots include its earlier exact response usage.
A live delta without producer-declared replay uses the Happier Session without
native identifiers. A subsequent native capture can count that live delta again.

Owner Session usage publication uses that same Project resolver when launch
metadata has no Project identity. Its witness is the Session's exact execution
root on its own Machine, including an explicit agent-to-machine path mapping;
it does not choose a containing directory or match a branch or timestamp.
An accepted checkout supplies its Project and workspace identifiers. Otherwise,
the existing opaque Project key and mode-protected organization label identify
that execution root without uploading a path in accounting. Restricted Session
runners receive no Account lookup authority, and unavailable Project admission
leaves the accounting unattributed. Existing rows are not rewritten.

The Machine collector uses device-local secret storage to seal pending
accounting, source cursors, consent, and native Session links, including for a
keyless plain Account. The key stays on the Machine. One protected SQLite
transaction records each cursor advance with its pending rows. Source,
inference, and link indexes use scoped opaque identities. On first open, the
collector imports the older sealed snapshot in pages within one transaction.
After committing the rows, it reopens SQLite and verifies the sealed custody
authority before replacing the snapshot with a sealed version marker. An
interruption before replacement leaves the snapshot authoritative. If marker
publication removes the file after the SQLite commit, a matching sealed database
recovers its marker on the next open. An unreadable database stops recovery.
Once the marker is published, the collector requires a 0.3 development build that
supports the new store.

On later opens the collector reads source metadata and pending counts. SQLite holds
the pending events and their Session-link claims. Publication reads one page and
its links at a time, saves admitted Project and Session-link attribution before
sending, and retires acknowledged events and their unreferenced links.
A legacy Session report does not acknowledge a native subject, and the Home
must support native subject admission.
See [actions.md](actions.md#native-usage-sources-development) for source controls.

The development Plans value projection sums only API-equivalent costs repriced
by the canonical usage price owner and bound to the exact qualified connected
account. Reported, estimated and paid amounts are not substituted. Unknown
account attribution or unpriced contributions remain excluded with partial
coverage, not distributed across accounts. A price multiple compares that
observed query subset with the existing entered/paid/list subscription fact only
when the query lies within its witnessed current period and both amounts are
USD; stale or absent prices, other currencies, zero prices and cross-period
queries cannot supply a multiple. This is not paid savings, a full-period
forecast or a cross-plan replay.

## Provider Account Usage history (0.3 development)

Provider quota and subscription/capacity snapshots are a separate domain from
the server-queryable accounting above. Their accepted history keeps B's existing
plain/sealed Account-mode representation; an authorized client opens sealed
content, and mode/content disagreement fails closed. Retention metadata does
not make the quota or capacity numbers SQL-queryable for E2EE Accounts.

Writers seal new Usage snapshots, compacted day summaries and exact page
projections using the captured Home's admitted Account write policy. A rotated
client seals with the admitted content root once the Account's scoped write
policy activates. Readers try the current material first. For a retained frame
of the expected purpose, ordinary authenticated clients can consult the Home's
selected recovery history and open it with an authorized predecessor key.

An entitled Team recipient may read the shared source's comparable quota windows.
Home reads accepted Plain custodian observations from the existing usage owner.
For an E2EE custodian, Home returns a signed quota-only Iroh grant with source
references sealed to the custodian Machine's existing installation key. The
custodian daemon opens the accepted observations and sends one aggregate per
custodian through Iroh. A custodian needs one eligible broker for its admitted
sources. The recipient daemon aggregates the contributions without writing them
to Home. An E2EE App uses its existing encrypted Machine RPC to receive the
result. A Plain App needs the existing verified loopback peer route on that
Machine. Plain Home Socket RPC returns a typed confidentiality refusal.

The Happier Vault recovery phrase uses the same confidential path
(`daemon.deployments.vaultRecovery`). It opens the restic password that
`vaultRepositoryPassword.ts` seals on the backup Machine, answers only that
Machine's own Account, and is not an Action, so no agent can call it. `status`
says whether a key exists and whether its person saved the phrase; `show` returns
the phrase, but only after that key opened the Account's real Vault, as the
terminal's `vault-recovery export` does; `saved` records that they kept it.
On encrypted Machine RPC, `show` and `saved` require the existing Account
key proof bound to the request and its destination Machine. Older Apps can
still read `status` and receive the existing unavailable response for
`show` and `saved`. Apps sending proof need a daemon that accepts the proof
field. Plain Accounts continue to use verified loopback or the local CLI.
The first backup makes the key and
never waits for the export. None of the three makes a key, so a new Machine whose
Vault already holds backups still refuses to back up until the phrase is imported.

An import replaces any other key on that Machine, saved or not, once its phrase
opened the real Vault: a key whose first backup failed never blocks it.

Qualified usage-source admission belongs to the server's existing ownership
decider in `usageRepository.ts`. A refused link retains only
`ownership_unproven` and its latest refusal time in
`QualifiedConnectedAccountUsageRefusal`, keyed by the owning Account, qualified
identity digest and credential. It stores no refused snapshot, provider
identity, subject or scope. Account and credential deletion cascade to the
marker; an accepted link clears it in the same transaction.

Readers first seek an accepted source within the requested selector. A refused
new observation does not displace a still-valid accepted source. If no accepted
source exists, either a revalidated ownership refusal or its durable marker
produces the closed `409 { error: 'ownership_unproven' }` response from V4 quota,
refresh and source-resolution reads. Retained legacy quota routes map the same
refusal to their existing unavailable response and do not fall back to an older
quota snapshot. A refused group source does not withdraw a
valid account or sibling source. Plans, pool selection, Actions and CLI readers
keep the connected account listed and expose the refusal as unknown usage,
never measured zero or `no_usage_observed`. The separate `binding_unavailable`
write outcome is transient and has no durable refusal marker.

Within the retained detail window, the authorized client can drain exact encrypted history. Current capacity is published before history, entered-price and Pending work settle;
each accepted page then updates the same Resource. The ordinary progressive
history adapter keeps the first and last actual observations of an unchanged
material run. An addressable quota record can carry an unread status or a first-read
failure before any provider observation exists. Neither state adds a history entry.
Current hosts preserve the provider's observation time when supplied. For a measured
reading without one, they use the acquisition clock captured before publication work.
Plans' page projection retains every accepted observation,
including interior samples whose only change is the observation time. This
keeps curves, sample counts, ended windows and reset evidence tied to the same
history. Ordinary paged reads and exact immutable reset-witness reads return
their requested accepted records.

The development B page-projection format interns snapshot bases, meter definitions,
meter readings and subscription material separately. Consecutive equal material
shares one run; every sample keeps its immutable id and exact clock deltas,
including irregular intervals and subscription observation times. Run length and
first/last clocks alone cannot recover those facts and are not substituted for
the samples. It uses the Account-mode envelope: plain content
for a plain Account, or the domain-separated
`provider_account_usage_page_projection` ciphertext for E2EE. Only a client with
the Account material produces or opens encrypted projection facts; the server
does not decrypt quota history to build them.

Page-history dictionaries omit per-fetch diagnostics, which Plans and Coach do
not consume. Current readings and exact history retain those diagnostics; every
accepted observation id, clock, meter and subscription fact is preserved in the
page projection.

The protected body's closed `meter_readings_runs_v1` encoding marker identifies
the current development materialization. New writes also carry that marker in
metadata, but a missing metadata hint does not retire a current protected body.
The server can classify plain bodies; only the authorized client can classify
encrypted bodies after authenticated opening. A missing projection can be
backfilled from exact accepted history. An authenticated malformed or unsupported
body is refused by the current schema; it is not classified as a superseded body
or silently rebuilt. Authentication and mode failures also remain errors. No
legacy projection decoder is retained. The page projection does not rewrite
exact history; the separate retention owner can remove summarized detail as
described below.

PostgreSQL, SQLite and MySQL keep the page projection in its own nullable
column on the provider usage record. The additive migration copies existing
projections. Reads prefer the dedicated column and fall back to the legacy
metadata key. The next accepted write moves any remaining legacy projection
out of observation metadata, and detail compaction clears both locations.

An accepted observation at a new time appends an exact history point even
when the allowance is unchanged. At the same observation time, the accepted
write deduplicates unchanged material. Material equality ignores HTTP
observation clocks and headers, while retaining failure status, code, retry
facts and reset-boundary phases. Sealed writes compare the opaque base and
separate facets, so a changed subscription or recovery-credit facet is
observable even when the base quota fingerprint matches. The server keeps the
envelope sealed. A newly retained point wakes the affected history and day
summary readers.

The qualified quota scheduler publishes each successful scheduled observation
at the configured freshness cadence. An unchanged allowance with a new
observation time keeps usage pace current. A failed background poll preserves
the last known observation and its original time, so readers can show when it
becomes stale. Explicit Refresh publishes its acknowledgement.

The key-holding B reader derives page-consumed `pageFacts` before publishing to
the Usage Resource. It retains every earlier-curve point/exclusion, ended-window
result and witnessed reset, plus the latest reset witness. The Resource does not
carry the packed observation dictionaries. This changes neither the protected
persisted document nor the exact paged-history/witness readers, and adds no
server-readable E2EE facts.

The existing qualified history route admits projection reads and writes at the
same record/source authority. A missing projection reports `complete: false`;
the key-holding producer backfills exact pages on demand. The server checks the
accepted count and frontier before storing the derived document in current-record
metadata. A new tail makes the read incomplete; a changed prefix requires a fresh
backfill. The document is preserved across latest updates, never copied into
accepted observations, and is deleted with its parent record. Retained exact history and
immutable Pending witnesses remain authoritative for exact observation reads. This is development source,
not a claim of completed loaded-runtime or performance acceptance.

### Daily summaries and detail retention (unreleased 0.3)

The CLI's key-holding usage persistence owner,
`daemon/connectedServices/accountUsage/persistence.ts`, creates daily summaries
while it holds the Account material. Days use UTC boundaries from each accepted
observation's `fetchedAt` clock. The Protocol owner
`connect/providerAccountUsageDaySummary.ts` defines the summary and its explicit
plain/encrypted envelope, with the separate `provider_account_usage_day_summary`
cipher purpose for E2EE. The server stores sealed summaries and their
non-content coverage facts without opening quota values.

Each day retains the last accepted snapshot and, for each meter and provider
window, the last accepted snapshot, peak used value, first and last observation
times, and all witnessed resets with their time and usage before reset. Reset
count is derived from that reset list. Plans and Limits consume these summaries
for older curves at day granularity while retaining resets within a day. Quota
and capacity readings are nonadditive: this is not a token/cost ledger and does
not promise conserved consumption totals.

Current development writers encode these same facts as `snapshot_table_v1`
inside the existing plain/encrypted summary envelope. Window tuples reference
distinct snapshots, whose meter definitions/readings reuse the existing quota
projection codec. Diagnostics are interned separately because that projection
normally omits them. Opening restores the complete original summary, including
every exact reset clock, snapshot, diagnostic and reset witness. Reset clocks that
round to the same second share the canonical window identity used by pace and
summary grouping, while raw reset timestamps remain exact in the stored history,
Details operands and representative snapshots. Material second-level changes
remain separate; this encoding introduces no rounding or history cap.
Readers also open retained full-body summaries. The outer `encoding` hint lets
normal maintenance select an old encoding once with `requireCompact:true`.
For a selected day without pending observations, the server marks `rewriteOnly`;
the key-holding writer reuses its opened summary when clock bounds are proven
and publishes without rereading raw history. Pending days and unproven clock
bounds keep the complete-day path. When replacing a day, the writer sends a
digest of the retained envelope and encoding metadata it opened. Home compares
that digest and the current exact coverage under the existing record lock.
Pruning can restore an earlier count and frontier, so the digest prevents a
delayed write from erasing newer retained observations. A conflict uses the
existing readback to recover the winning summary. Matching development Protocol,
server and daemon sources deploy together.

The existing server retention registry owns `providerAccountUsageHistory` and
the `HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__MODE` / `__DAYS`
keys. The default mode is `keep_forever`. To prune detail, the operator enables
automatic deletion and selects `delete_older_than` with an explicit duration. The existing
sweeper deletes expired detail only for days whose summaries match accepted
coverage. Unsummarized detail stays available, and the next ordinary key-holding
usage write backfills
every missing day it can open, opening and summarizing only those missing days.
The server's `daySummaryPendingStorage` owner tracks pending UTC days in the
server-only `ProviderAccountUsageRecord.metadata.daySummaryPendingDays` leaf.
Accepted material writes add their day, and a summary write clears its day only
when coverage matches. An explicit empty list means no pending work. Records
without this leaf discover missing days from retained detail. The next accepted
current-record update initializes the leaf in the same write. An exact
same-clock replay leaves it untouched. The leaf is preserved across
current-record updates and excluded from retained history payloads. Normal initialized discovery transfers only pending days and
their required predecessor summaries.
The day-summary reader can request `includeCoverage: true` to receive all
selected envelopes together with the pending days and their accepted count/frontier
from one admitted read snapshot. Pending days explicitly mark missing or stale
summary coverage, including a useful retained prefix. This does not open sealed
content or initiate a foreground raw-history backfill. The daemon's separate
`includeMissingDays: true` demand still fetches only missing bodies and predecessors.
With `includeCoverage: true`, omitting `range` selects all admitted stored days
and pending coverage without a timestamp filter. There is no client-chosen
upper date or full-history foreground read.
The UI quota reader retains opened history for each qualified record within the
Account read scope. A fresh selection reuses recent intervals when their opened
summary and accepted count and frontier agree. A paired observation publication
advances its accepted suffix. A changed day without suffix evidence reopens its
affected interval. Exact history reuse also checks accepted day coverage because
detail retention can prune rows without an Account feed update.
Daily summaries optionally retain `observedAtRange: { startAtMs, endAtMs }`,
a half-open range of provider observation clocks, inside the existing sealed body.
The key-holding daemon computes it from a complete read of the selected pending
day and the retained summary endpoints. An optional outer `clockBoundsVersion: 1`
marks this format without disclosing those clocks. The daemon requests
`requireClockBounds: true` to upgrade legacy days through the same writer.
The normal saved-account startup/due pass invokes this key-holding maintainer
even without a new observation; accepted observation publication also invokes it.
Provider credential reauthentication does not block maintenance of retained
history: the Happier Account's existing keys open and seal those summaries.
Provider acquisition remains gated by credential health.
Completed current-format days need no raw-history scan. Retention cannot recover
deleted observations: an upgraded compacted day proves only its retained operands.
The pace owner uses these bounds to include accepted days whose provider clocks
reach the current meter windows, including observations outside their own windows.
Missing or unproven bounds remain explicitly unavailable until producer backfill.
Summary endpoints do not establish exact ended-window sample counts or eligibility.
Consumers that render ended-window facts or earlier curves retain their explicit
exact-history demand; this does not add a second summary or pace store.
Daily summaries remain after detailed observations expire. Exact observation
and reset-witness reads cannot recover deleted detail; that loss beyond the
configured detail window is accepted. The operator-facing contract is
[Server retention policies](../apps/docs/content/docs/self-hosting/retention.mdx).

History also follows B's existing lifecycle. The explicit Account-mode
conversion owner, `migrateConnectedServicesAccountEncryptionInTx`, clears B's
source links and current records when changing modes, including when migrating
credentials. Accepted history is deleted with those parent records through its
composite cascading foreign key; it is not rewrapped or recoverable from a
later provider refresh. New observations start new history. This describes
unreleased development behavior, not continuity across mode conversion or
completed loaded-runtime validation.

The development signed reset-start Action carries fixed-size, domain-separated
canonical digests: Session, qualified source, B record, accepted witness, and the
full mutation purpose including Session/local input and meter. Read selectors
and raw mutation input are independently re-derived and compared with these
signed facts. This preserves accepted long meter identities without expanding
the global HTTP header limit or imposing new identity caps. For E2EE Accounts,
initial Session content remains inside the whole-Action ciphertext.
The Home signs this projection without decrypting B or the Action; the canonical
client opener rejects any projection that differs from its decrypted input.
Account-mode currentness and the exact source/record/witness reads remain scoped
to that root, and a mode change invalidates its existing signed authorization.

## Private Profile rows (0.3 development)

The development Profile row contract uses the reserved Account-row owner, not
Resource grants or arbitrary user KV. `profiles/profileRecordV1.ts` owns the
strict record: Profile identity and definition, enablement, private prompt stack,
and SavedSecret bindings. Stored readers project known fields recursively and
verify the addressed identity; canonical writes reject unknown fields.

The Account envelope is explicit: `{t:'plain',v:record}` needs no Account
encryption material, while `{t:'encrypted',c}` uses the
`account_profile_record` cipher purpose. Clients open E2EE records and verify the
inner Profile identity. A Profile's private stack and bindings are not implicitly
published with its launch-profile Artifact; Artifact access remains separately
owned.

Private binding overrides distinguish absence from an explicit `null`: absence
inherits the Artifact's string reference, while `null` suppresses that slot.
`readEffectiveProfileSecretBindingsV1` is the common addressed Artifact/reference-census
owner; it validates the selected Artifact's Profile identity before applying
`resolveEffectiveProfileSecretBindingsV1`. Masked slots are not SavedSecret references. Artifact defaults and retained
predecessor Settings bindings remain string-only. An explicit private mask must
not be projected back into either of those formats.

Profile mutations carry the selected Artifact's addressed header/body revision.
An opaque E2EE row must supply that capture or explicit `null` for a non-Artifact
definition; omission is not evidence of absence. The server rechecks current
Artifact access and revisions. It derives effective Plain bindings from the real
Artifact, while E2EE bindings remain opened and admitted by the captured client.
Inherited bindings participate in the same SavedSecret resource-revision check
as private overrides; merely displaying an unattached Artifact does not retain a
credential.

Creating actual BuiltIn private membership captures its prior no-entity
enablement and retires only that BuiltIn's Settings enablement key. The same
transaction always performs a captured Settings CAS, even when the key is absent,
before committing the row and reference guard. Favorites, defaults and unrelated
Settings remain unchanged.

`loadProfileCatalogV1` consumes paged rows, the Profile reference guard and the
transfer-control read under one captured Account scope. Its `ready`, `partial`,
`loading` and `unavailable` states are distinct from legacy-transfer authority.
Usable neighbors may be displayed from a partial inventory, but it is not a
complete runtime, conversion or destructive-reference census. The reference guard
contains only a versioned null-content tombstone, never a plaintext binding index.

A genuine predecessor transfer keeps its prepared/active proof in one
Account-mode envelope using the `account_profile_transfer` cipher purpose. Only
the authorized client opens encrypted phase and inventory; the server validates
captured identities, access and revisions without decrypting that proof. The
Plain destination census uses the same effective-binding owner after opening
current addressed Artifacts, so unmasked inherited SavedSecret defaults require
their own usable, current resource inventory. A private `null` mask does not.
Preparation refusal rolls back imported rows and the guard with its control;
activation refusal leaves the prepared proof unchanged. The
Account-mode conversion owner includes records and control, preserves tombstones
and guard revision, and rejects an incomplete census. These are development-source
contracts, not released availability or loaded-runtime certification.

Callers pass the complete captured catalog, including its paired opened records,
Artifact bodies and revisions, into Profile/SavedSecret transactions. They do not
reconstruct authority from a missing control or from a loose record array.
Source cleanup retains the original transfer-control revision through history
normalization; a later control winner leaves the inventoried history versions
cleanup-pending instead of authorizing a different rewrite.
Saved Secret sources and their retained history move together in the
[Settings upgrade](api.md#opening-a-02-account-in-03). Only the App can open
encrypted Settings versions, so it prepares the rewritten envelopes and the Home
applies them. Unrecognized historical credentials stay in their version.

The predecessor UI's `accountLegacySettingDefinitions` admits
`inferenceOpenAIKey` as a nullable bare Account string, not a SavedSecret object
or binding. The Settings upgrade preserves its exact opened value as an `apiKey`
resource under the canonical `legacy-inference-openai-key` source identity and
removes only that root. Unknown root shapes stay in Settings; no replacement inference consumer is introduced.
The retained alias reader is needed until this source and its retained history
have been transferred, not as a second credential writer.
In 0.3 development this grammar lives only at
`savedSecretMutationOwner.ts#readSavedSecretTransferSourceV1`; the key is absent
from the writable Settings catalog and effective preference projection. It is
deliberately not a globally retired raw root: preference mutation and restore
keep the latest untransferred carrier, and history normalization removes only a
characterized source with admitted destination proof. Failed authoring-memory
destination commits similarly leave their original Settings carrier intact;
source removal follows the existing destination acknowledgement, never precedes it.

## Notification endpoint catalog (0.3 development)

The endpoint-catalog cutover is in progress. Its small Account row preserves channel
identities, endpoint guards and SavedSecret Resource references; a webhook's signing
bytes do not belong in that row. Plain rows open without Account E2EE material, while
encrypted rows use the `account_notification_channels` cipher domain and reject mode
mismatches. Push-token custody, global attention/privacy preferences and remote-alert
policy remain with their existing owners.

Initial signing-resource creation and channel initialization share the incumbent
SavedSecret transaction. The captured source Settings version and complete prior row
reference inventory fence admission; destination-only initialization leaves Settings
unchanged. Existing-row edits may pair a finite preference change through the ordinary
Settings writer. That does not make row presence evidence of completed source cleanup.

Stored readers keep valid independent neighbors diagnosable, but an incomplete catalog
cannot authorize delivery or a complete credential census. Unknown actual SecretString
markers or reference carriers must not disappear through a tolerant projection. A
carrier outside an identifiable channel makes the catalog unavailable rather than
inventing a channel diagnostic.

Retained signing-source cleanup requires characterized source material and the exact
owned, usable Resource value. Historical snapshots re-admit that proof against each
snapshot's opened signing bytes; a current-source proof cannot certify rotated historical
material. Plain material is also compared at the server where openable. Opaque E2EE
material remains a keyholding-client responsibility. Unknown, unreadable or mismatched
material stays cleanup-pending. One Account runs one normalization pass at a time. A pass
that read every retained row, wrote nothing and met no transport failure is remembered in
process with its captured inputs and inventory, so later catalog triggers report the same
versions pending without rereading history until an input moves. That record holds no
snapshot content and never marks a version clean. These are development contracts, not a
claim that the UI cutover, source/history erasure or composed live validation is complete.

## Private labels and server-readable exceptions (0.3 development)

Account API-token and Account Home-directory labels, Team Group names/descriptions, Team
credential display names and audit subjects, and Pool names/descriptions use the
shared private-label content owner and Saved Secret Account recipient envelopes.
Existing String/JSON carriers contain tagged Plain content or ciphertext.
Encrypted labels include one wrapped data key per eligible E2EE Account. Plain
Team members keep their Team and credential grants and receive no private-label
key. An E2EE Team peer awaiting enrollment can receive the encrypted label after
enrollment through the existing repair flow. A fresh label still requires an
envelope for the author and every ready E2EE recipient. Inconsistent recipient
key material refuses the write. Account-owned reads and writes use
the captured persisted Account mode; Team resource reads retain the resource's
privacy arm rather than comparing it with the viewing Account's mode. Plain
Accounts do not fabricate Account encryption material.

Action callers author these labels as plain text. Team Group, Team credential,
Team external-key, Account API-token and Pool Actions prepare labels through the
captured Account host (`privateLabelPrepare`) before the strict Home write.
The host uses the persisted Account mode. Credential updates and external-key
creation resolve the label audience from the existing credential resource.
Account API-token create and update accept text from the existing CLI and UI
surfaces. A Pool label's owner is its audience: the
runtime Account for a personal Pool, the Team for a Team Pool; an update that omits
its audience reads and pins the retained one first. Without that host the Action
fails `client_required` rather than writing text.


Raw pre-envelope label rows remain readable until an ordinary save. Their read
projection carries explicit `legacyPlaintext: true` provenance, including when
the Account now uses E2EE. Current Plain envelopes still fail E2EE Account-mode
checks; malformed or truncated encrypted envelopes never become legacy text.
The marker is read-only and is rejected by the stored/new-write schema. Reads
do not rewrite rows. An explicit Account-mode change includes legacy personal
Pool names and descriptions in its complete label census.

Account-mode conversion reads that complete local Home census through
`GET /v1/account/encryption/migrate/private-labels/inventory`, using the same
source-row owner as the atomic label rewrite. A present-user Home credential
can read its own API-token, Home-directory and personal Pool labels; this does
not grant Account Directory authority. The persisted Account mode admits every
projection, and an inconsistent label refuses the inventory rather than being
omitted. The new inventory is an unreleased 0.3 contract; matching UI, Protocol
and Home server source load together, without a stored-format change.

Environment and Machine connector grants in 0.3 development authenticate the
issuing Home and Account alongside the exact installation subject. The Home
matches new grant metadata to the authenticated writer. A Team Environment
retains the issuing member's Account when another installation reads the grant.
The installed reader returns `client_required` for a subject-only seal. Normal
issuance from a trusted device replaces the seal without a bulk data change.
The stored Environment reader keeps bindings without an opaque reference intact.
The normal binding save assigns an opaque reference before re-sealing that
binding. `MachineSecretGrant` uses the subject digest as its primary key.

Session grants for Restricted Machines use a separate subject family on the
same table. A trusted non-Machine Account sign-in can issue grants to a current
Session placement when Home has a signed installation recipient. Each grant
names the exact installation and Saved Secret revision or qualified connected
service. Archive, Session deletion and Machine revoke retire the grants. Idle
and runtime exit preserve them for wake and resume. Restricted refresh writes
and the trusted Account importer remain pending.

Template reviews (including catalog Create and Machine Setup) and Adopt Apply
inputs carry authored variable bindings, so `grantRef` may be absent there.
The binding writer assigns or preserves that address on the normal save before
sealing; new persisted Environment content still requires a valid UUID reference.
Matching 0.3 development Protocol, daemon and UI peers reload together for this
authored-input correction; no stored-content migration is involved.

Deployment Environment access is a server-readable decision exception (owner
ruling 2026-11-11, decision arm; database workbench R15). On every Account mode
the Home stores `deployerMode`, `dataEditorMode`, `dataAgentAccess` and the chosen
principal rows (`DeploymentEnvironmentDeployer`: `purpose` deploy or dataEdit,
`principalKind`, `principalId`, `principalTeamId`) because the server alone admits
another person's deploy or database write (including activity cancellation) and
every agent's database access. Own-server PostgreSQL statistics setup uses
Machine Manage on the database Machine (with Agents still gated by
`dataAgentAccess`) rather than `dataEditorMode`.
These are ids and enums only. The Environment header projects them as
`PrincipalRefV1` ids with no display name; clients resolve names through the
existing private-label readers, and sealed Group labels stay sealed.

The executing Database Workbench daemon audits committed writes with the
requester, selected target, and available Session identity. It records
value-free statement shapes or relation and column identities with affected
row counts. SQL parameters, row values, and result bodies stay out of the
audit log.

In 0.3 development, a pending Database Workbench approval shows the SQL in
the Account's existing approval Artifact. E2EE Accounts seal that review
and Plain Accounts use the authenticated plaintext envelope. The review
masks bound parameters and staged cell values. Settlement removes the live
operands and earlier approval body revisions. Console history keeps SQL
on the answering device.

Group names and descriptions bind ciphertext to the immutable Group id with
`entity: 'team_group'` and their respective `field: 'name'` or `field: 'description'`.
Both use the human author's persisted Account mode and the same current Team
recipient audience. A missing description remains null; update omission leaves
it unchanged, while explicit null clears it. Clients promote readable legacy
Group metadata on its next normal metadata save; reads never rewrite it.

The `teams.groups.update` Action accepts authored text from UI, CLI and agent
callers, for example:

```json
{ "v": 1, "teamId": "team-id", "groupId": "group-id", "name": "Builders", "description": null }
```

The existing Action executor prepares that intent through the private-label
client bound to its captured Account. It validates the display values and seals
all changed labels against one Team recipient census before the HTTP effect.
The Home-facing update schema and stored records still contain private-label
envelopes. E2EE intent and approvals stay in encrypted Account content; no
plaintext label is sent in the Group HTTP mutation. Description omission leaves
the stored value unchanged, and null clears it without authoring a label.
Group creation accepts authored text for both fields and retains its
prepared-envelope input. Home binds its request key to the exact prepared body.
A replay with the retained body returns the existing Group. A new E2EE
invocation seals fresh ciphertext and conflicts if the same request key already
committed. The Group id can be used to look up the result.

In unreleased 0.3, `teams.credentials.create` also accepts a string `displayName`
from CLI and agent callers. The same captured Account private-label owner seals
it against the current Team recipient census, bound to the client-authored
resource id, before the HTTP create. Existing prepared labels from UI callers
remain accepted. The HTTP and stored schemas still require private-label
envelopes; E2EE preparation has no plaintext fallback and unavailable Account
material prevents the mutation. Native-delivery disclosure still follows the
existing Action approval owner for either input form.

Group sorting and search run over the client's opened loaded collection. The
server uses structural IDs for order and cursors; `nameKey` is removed. Credential
audit subjects retain the resource binding and are opened by the client. Label
writes prepare the current Team audience. In 0.3 development, current members'
clients also repair missing envelopes automatically on the existing Team-change
wake and reconnect, through one owner (`GET`/`PATCH /v2/teams/label-envelopes`,
`apps/server/sources/app/teams/labelEnvelopes.ts`). It covers every Team-audience
label: Group names/descriptions, credential display names, External API key
labels, and Team Pool names/descriptions (whose audience also keeps the owning
Account, as their writer does). Items are addressed by the label's immutable
binding. This wraps the existing data key for the current audience without
changing ciphertext or requiring a save. Only a current, authenticated member who
already holds a wrap of that label may submit envelopes; the submitted set must
equal the current recipient census, existing current wraps are kept, and the
write is a compare-and-swap so a concurrent ordinary save wins. The label's sealed
content names the Team its author chose, and a client shares the key only when the Home
names the same Team. A label saved before this names no Team and reaches later members
after its next save. A departed member receives no new seals, and Plain or legacy-plaintext labels are skipped. The Home
never opens labels. A keyholding client must be online; historical audit
snapshots are outside this repair.

An External API key has its own private label identity, not its parent
credential-resource binding. Creation supplies the immutable key id before
sealing; the same id binds its stored label, its create/revoke audit snapshot,
and the client opener. The existing audit `subjectDisplayName` carrier stores a
tagged opaque snapshot containing that key id and the stored label rather than
plaintext. Activity and external-key usage rows project only the viewer's
recipient envelope; the client opens it with the exact key binding. Deleting a
key therefore leaves a binding-correct historical snapshot without a new
database column or any server-readable label copy.

Credential-usage export sends the Home only the structural usage query and the
selected ranked-row scope. A keyholding UI, CLI, or Agent Action host uses its
already-captured Account key and admitted Home read to open opaque resource and
external-key label projections under their exact bindings, then builds the CSV
locally. Hosts without a local keyholder retain the encrypted connected-UI
fallback; no opened resource or key label is sent back to the Home.

External-directory Group names are a source exception: the Home retains the
provider's plaintext `TeamDirectoryGroup.externalDisplayName` projection for
directory reconciliation and receives it during initial binding and updates.
It seals that source before writing `TeamGroup.name` and never decrypts the prior
Group label. Sealing the Team Group carrier does not hide this upstream directory
projection from its Home. Initial human admission uses the author's persisted Account mode;
an actorless update preserves the prior strict resource privacy arm and refuses
unavailable E2EE recipients instead of falling back to Plain.

Team names remain server-readable because the Home renders invitation email
subjects/bodies and creates the named external WorkOS organization. Other Team
name projections do not independently justify plaintext. Pairing's requested
device label remains the owner-approved pre-key exception: its unpaired author
has no Account key; the server stores and returns it for approval/status. The
Home also stores device names shown in the Devices list for signed-in Apps.

Machine Secret Grant environment-variable names are opened by the daemon that
injects the variable. Home uses opaque grant references for admission and routing,
and does not reconstruct the environment binding from a plaintext name. Plain
Accounts use the existing Machine-installation grant envelope and need no Account
encryption key.

Automations shipped in 0.2. New writes seal display content inside their existing
Action-template, Workflow or Event envelopes. Old raw names/descriptions remain
readable until an ordinary save seals them; no migration rewrites old content.

## Machine preset content and setup references (0.3 development)

A preset's name, launch definition (including provider, image, location and size),
setup and optional controller display label belong to its private `content`.
Plain Account writes use `{t:'plain',v}` without Account encryption material;
E2EE writes use `{t:'encrypted',c}`. The persisted author's Account mode decides
the write arm. The Home requires an envelope on each preset and preset-backed
Machine snapshot and refuses a mode mismatch before mutation. An Action caller that cannot know the Account mode, such as an agent, may submit
a plaintext draft. The host's authoring preparation
(`prepareManagedMachinePresetAuthoringV1`) admits the Home's recipient census
against the host's Account mode. The UI collection writer uses the same decision.
If the modes differ, Save refuses `account_mode_mismatch` before sealing. For an
E2EE Account, the host seals the draft before Save review with a fresh key for a
new or formerly Plain row, or the incumbent-authenticating replacement for an
E2EE row. The Save request then carries only the sealed carrier. Team preset
saves can omit an unenrolled peer. Home still requires each ready recipient
and the required author, Account owner and controller custodian for the
applicable preset audience.

When you turn on encryption, a personal preset managed from another Account's
computer has its **Managed from** selection cleared.

In the 0.3 alpha, a launch that the Home manages by itself needs a Plain preset.
Hosted admission returns `hosted_launch_requires_plain_preset` for an E2EE
preset. An E2EE preset launches in one of these ways:

- **Happier-funded computer, started from the app.** The Home rents the computer.
  The app opens the preset, confirms the computer's key and, when the Session
  starts, seals the selected saved sign-in to that computer.
- **Prepared Workflow.** A Workflow the person prepared and approved can start a
  computer on schedule with their devices off, through a private Broker or a
  prepared copy of that exact preset revision. Through the private Broker, a
  signed SEP-3415 event can do the same. The Broker verifies the event itself and
  seals its content to its own key, so only the Broker and the started computer
  read it. The Home stores the sealed content, and the app's Run page says that it
  can't be shown there.
- **The person's own Machine.** It opens the preset as its keyholding controller.

An agent reads the E2EE presets its person can open in the UI, including Team
presets. For `machines.presets.get` and `machines.presets.list`, Home admits the
read and returns the sealed carrier. The keyholding CLI host selects the
requester's delivered Account envelope and adds an `opened` entry using the same
recipient custody opener as the UI. The host checks the persisted Account mode
and key currentness. If the call carries an external execution authorization,
its bearer must match the host's Account. Otherwise, the host's own token
identifies the requester. A saved Team preset awaiting the person's wrap returns
`unavailable` with `team_preset_key_pending`. Missing or stale Account key
material returns `unavailable` with `credential_unavailable`.

For an opaque `machines.managed.get` snapshot, Home selects the requester's
recipient envelope and the CLI host opens the retained configuration through
the same custody. The person opens the configuration captured for that
Machine, which can differ from the current saved preset. Saved Secret bindings
in both reads stay references.

With the PQC writer active, private overrides, preparation, Archive, and
controller reports open the exact recipient envelope with current Account
custody for the `machine-preset` purpose. These operations update the private
body with the same DEK and retain the existing recipient envelopes.

Session tools receive opened E2EE presets only when the originating Session's
admitted transcript mode is E2EE. Plain Sessions and Sessions with unknown
transcript custody receive the sealed Home result. Machine preset read
approvals retain that sealed result in their receipt and publish the same
projection on replay.

The existing JSON storage carries this content, its explicit author-mode binding
and Account recipient envelopes. Readers use that stored binding, including
opaque setup references, rather than inferring mode from a content tag or the
viewer's Account. Legacy raw rows are exposed as a transient Plain read projection
without rewriting storage; their next normal save uses the author’s persisted
Account mode. No plaintext launch, setup or name is copied into the server's review.

In Team Shared, Home returns the encrypted preset bodies for one page of the
selected kind. The client opens those bodies to display their names and requests
the next page on scroll. Listing uses the saved recipient envelopes. Exact
detail and rewrap can check the current recipient census.

The encrypted payload carries the preset id and, for a Team preset, the Team its
creator chose. Later writes copy that Team from the content they open. An edit is
refused with `content_unavailable` when that Team and the owner the Home shows
differ. An Action update never takes the Team from the Home, so it refuses to
encrypt a Plain Team preset (`invalid_request`); save it in the App first. When
the App first encrypts a Plain Team preset, it uses the Team from its latest
read of the preset; a form that is already open does not update its "Can use"
value. A Team
preset wraps its key for the Accounts in the Home's recipient census; a personal
preset wraps it for its own Account only, and a census that lists anybody else
refuses the save with `content_unavailable` (`invalid_request` when an Action
creates it). Development presets of a Team saved before
this field existed must be created again.

The preset author allocates a fresh data key for each private-content write and
wraps it for the author and eligible Team Accounts through the Saved Secret
recipient-envelope owner. The controller's custodian Account must be a recipient;
there is no Machine recipient. Its daemon already holds the custodian's Account
material and opens that Account's envelope.
The key-holding Team manager checks for owed preset envelopes at app startup
and when the Account feed delivers a Team change, including changes missed
while disconnected. Home checks the manager's current Team authority and
returns only presets with missing or stale wraps, together with their encrypted
content. The manager's app opens that content first, then uses the
existing recipient-only update at the returned preset revision. Opening a
preset as a key-holding manager can still repair current wraps after a
recipient's key becomes available or prune former members' wraps. A joining
member sees that their key is pending until a manager delivers it. Retained
per-Machine snapshots use their own key, including
after the source preset changes. When the custodian's native Inspect or another
operation reports, the daemon rewraps that retained key using the same current
recipient census. Home accepts the optional recipients only for the exact
current audience; the existing report carries the write. A member can retry the
read after that report. Without an available custodian keyholder, content stays
unavailable. Recipient-only repair retains the existing ciphertext and data
key. A newly sealed content revision uses a fresh key that
excludes former members; removing access cannot recall prior content.

The development preparation schema keeps the author's opt-in in
`content.preparation.enabled` and operational build state in `content.prepared`.
The latter binds the exact preset revision, authored configuration (including
selected Account/Team references) and actual CLI payload/release identity to qualified native
artifact/build references. It stays inside the same Plain/E2EE content envelope;
fresh author sealing and per-acquire name overrides cannot forge it. Operational
replacement retains the existing data key and compares the incumbent build's
operation id; persistence still requires the preset owner's revision CAS.
An authored edit authenticates the incumbent before retaining its preparation
state, then seals the new revision with a fresh data key and current recipients.
Saved Secret promotion uses that same fresh-key rule for source presets while
retained per-Machine snapshots keep their existing data key.
`bakedSetup` records only setup actually completed by the clean build, so a
CLI-only image does not imply that credential-dependent setup has run. These
schema fields alone do not establish an executable Prepare or cleanup path.

The same private per-Machine carrier can retain `preparationExecution`: the
selected physical launch, CLI binary path and remaining setup. It requires the
admission review and preserves the authored provider, schema version and
credential selections. Artifact-derived choices may differ from the source
preset. An omitted remaining setup means no setup remains. Author edits cannot
supply this execution selection; later reports cannot replace a reviewed one.
Operational resealing retains the admitted data key and recipients.

The Home retains structural ownership, Team and controller/pool routing, one
grant admission and revision/CAS. The server-readable operational policy fields
are `simultaneousLimit.maximum`, which the preset admission owner uses to count
active allocations, `retention`, which the managed lifecycle owner applies,
and `wakeOnAcceptedMessage`, which the wake owner uses to authorize and enumerate
accepted-input wakes. `controllerPoolId` selects the routing and admission owner.
These decisions do not require the private launch or setup definition.
Before encrypting an exact delegated Create, the initiating host resolves the
selected preset revision and controller through the acquire routing owner. The
response supplies only the authenticated installation custody needed to seal the
request. Pool acquisition supplies the same scoped custody through its existing
resolver. This read does not establish native readiness or grant Machine control;
the acquire admission and installed custodian retain those decisions.

When a preset acquire omits retention or wake policy, its native custodian opens
the exact revision and resolves effective policy through the existing native
policy owner before Home creates the allocation. The native admission carries that resolved policy beside
the unchanged original request envelope. Home binds the public compute input to
that envelope and its existing execution authorization; encrypted request content
remains ciphertext. The envelope is ephemeral proof, while the allocation keeps
non-null policy and the existing request digest. Admission and replay return the
retained per-Machine private snapshot; the host opens that snapshot instead of
reusing the source preset as runtime state.

An acquire override is optional. An absent override uses the saved content; a
supplied override still passes the strict sealed name/enrollment delta reader.
Stored Setup source copies that predate `contentEncryptionMode` have an explicit
legacy read branch. New copies require the captured preset mode, and reading an
old copy neither infers its mode from the viewer nor rewrites metadata.
The acquiring controller opens the stored
preset and decides declaration compatibility, launch choices, credential
availability and the Team member's fixed-shape constraint at use. Clients open
the same content for shelves, details, pickers and chips, and search names locally.
The former plaintext-only `controllerDisplayName` path is removed; the label is
part of the sealed definition.

Per-acquire name and enrollment-policy choices use the existing sealed content
override. The acquiring host opens and validates that exact override; an
administrator username is never copied into the preset admission's public input
or Home projection. Ordinary one-off acquisition retains its separate contract.

Admitted creations retain their exact sealed snapshot across retries. Native
results, control outcomes and observations that repeat private launch facts,
including provider resource payloads, resize choices and native diagnostic text,
belong to that snapshot.
Keyholders open it for execution and presentation; Home lifecycle projections
must not copy those facts back into plaintext rows or reports.

Opaque preset enrollment sends only the retained Home, creation, request,
revision and controller correlation to enrollment-context, installer responses,
pairing and registration. The shared outbound projection uses the original
structural Home row rather than its opened private snapshot. Native bootstrap
keeps the opened resource locally; opening it does not make that resource public. Home's enrollment
owner matches the retained opaque lifecycle and custody, while ordinary full
enrollment still requires its matching resource.

In 0.3 development, the private acquire review can carry
`preview.accountSignIn: 'requester_confirms'` for new Machine creation. The
field describes the reviewed sign-in effect and carries no Account identifier,
pairing material, or approval authority. Older reviews can omit it. The existing
reviewed Action operands still identify the recorded approval.

For finite wake, the Home forwards the signed Action root to the admitted
controller. A controller serving its own Account uses its installed custody.
A foreign controller receives its own purpose-bound wake envelope. The original
Action's requester envelope goes to the guest with the Action.

Signed enrollment children, finite wake and guest activity consume that same
bound lifecycle without requiring Home to retain the native resource. Home
still binds the active creation, revision, controller installation and exact
enrolled guest. A signed enrollment child also binds its retained root and
exact child envelope; this proves custody, not private policy consent. The
guest's ordinary Action approval owns consent when the sealed parent does not
declare that policy child. Unsigned enrollment-policy paths keep their readable
policy matching.

Revisioned Machine presets and admitted managed-creation setup snapshots retain
SavedSecret references, not resolved credential values. Those references are
inside private content. Personal-source promotion captures the readable preset
collection and active/archived managed rows in batches. The keyholding producer
opens them, rewrites matching references through the preset content owner, and
submits opaque replacements with the existing SavedSecret promotion. Source
preset writes use a fresh key and current recipients; retained admitted snapshots
use their existing content-replacement owner. The same transaction admits each
source write and CASes each captured revision or exact retained carrier before
removing the personal source. Missing material or authority refuses promotion
before cleanup. The server neither discovers private references nor parses them.
The shared UI and CLI delete reference classifier opens captured Presets and retained snapshots
through Account custody and reports only bindings to the secret being deleted.
Unrelated Presets do not prevent deletion; an unreadable captured body refuses
the capture. The census covers its captured readable rows; generic
deletion cannot promise a global census of sealed content. An unavailable
reference is refused by the daemon's secret-acquisition owner at use.

Canonical clients carry the genuine persisted personal-source identity in
`personalSecretPromotions`. Newly staged credentials are not persisted personal
sources and do not supply that mapping. The server cannot derive an omitted
mapping from opaque preset content or E2EE Settings; opening
credential material remains with its existing Account-mode and grant owner.
Resolved overlays reach only the setup process, not native tool installation.
See [the Machine setup owner](./cli-architecture.md#preset-machine-setup-03-development)
for execution and recovery.

## Private Remote host catalog (0.3 development)

`remoteHosts/remoteHostRecordV1.ts` owns the singleton reserved Account row
`@happier/account/remote-hosts/v1/catalog`. Plain content is keyless
`{t:'plain',v:{v:1,hosts}}`; E2EE content uses `account_remote_host_catalog`
(cipher domain byte 45). Host records contain SSH addresses and SavedSecret
references, not passwords or private-key material. Identity-file and SSH-config
paths remain device-local overrides.

The normal captured Account loader performs an in-place cutover of retained
development `remoteHostsV1` data, preserving host identities exactly. During
launch, an observing UI can display the admitted retained hosts with SSH
credential fields omitted. Cutover starts once the first destination is usable.
Host operations still resolve the active catalog before acting. There is no
released 0.2 source or transfer-control row for this domain. A present row or
versioned deletion is authoritative and never falls back to the retired Settings
root. Malformed host entries, duplicate identities, unrecognized reference
carriers and unrecognized marked private material in a host leave the inventory
incomplete; usable neighbors are display-only, not mutation, runtime or cleanup
authority. Credential-bearing extras at the catalog or envelope boundary refuse
the whole inventory instead of disappearing through a tolerant projection.

Initialization captures the source Settings version. Later host writes use the
catalog revision without unrelated Settings or Profile guards. New SSH
credential material belongs to the canonical
SavedSecret transaction owner together with its host-reference mutation, not an
independent resource POST. Resource packets capture the complete prior host
reference inventory at its catalog revision and Account mode; next references
cannot substitute for that old census. Resource creation retains SavedSecret's
present-user admission, without restricting metadata-only host writes.
Source cleanup uses the admitted destination revision;
that revision alone cannot authorize discarding historical SSH credentials.
An admitted complete destination remains usable for SSH tasks and current-row
edits while source/history cleanup is pending. Those operations recheck Account
mode, catalog revision and the referenced Resource material; they do not wait
for or authorize historical erasure.
Each historical slot needs its own characterized material and exact-value proof
against a usable, owned SavedSecret Resource at its captured revision. Unknown,
unopenable or different material stays cleanup-pending rather than authorizing
another source import. SSH consumers resolve references only within their
originating Account and host revision, borrow material through task acceptance,
and retain the native host-key trust flow.

An attached SSH workspace retains the saved `remoteHostId` in the managed
resource. The Project Account row stores the managed V2 workspace reference
(`ManagedWorkspaceRefV2WriteSchema`: explicit `v: 2`, `kind: 'managed'`,
`managedId`, and `controller: { machineId, installationId }`, forbidding
`machineId` while the Machine arm forbids `kind`) and guest root, using the
Project row's existing plaintext or E2EE envelope, so V1 stored readers cannot
misinterpret a managed guest root as a path on the controller Machine's disk.
The controller's managed invocation binds the resource to its custodian
Account. `remoteHostStore.readWorkspaceSshBinding` opens the selected host
record, establishes SSH host-key trust on the controller, then resolves that
record's password or private-key SavedSecret. Device-local identity paths and
SSH agent authentication are outside this attachment path.

`MachineProvisionersService.materializeBootstrapCredential({ kind: 'bytes' })`
lends an invocation-scoped `RemoteHostWorkspaceBindingV1` byte lease to the
native `ssh`/`scp` exec, file-transfer or stream invocation. The transport
enforces `StrictHostKeyChecking=yes` with `knownHostsMode: 'app'` (using the
controller's known-hosts path) and `sshConfigFile: 'none'`, and keeps passwords
and private-key material out of child `argv`: passwords travel through
`SSH_PASSWORD_ENV` with `SSH_ASKPASS`/`SSH_ASKPASS_REQUIRE`, and private keys
are materialized into a `0600` temporary file with `IdentitiesOnly=yes`. In
`finally`, the transport zeroes the lease bytes on `dispose()` and removes the
temporary identity file. The attach
Action carries the host ID. On first use, a pending acquire can publish the
host-key question through its existing Action operation before a managed row
exists. Declining settles the operation before attachment. Later workspace
demand uses the same controller trust and SavedSecret owners.

These are development-source ownership contracts. The shared SavedSecret batch
integration and composed loaded-runtime catalog journey are still being
integrated; this section does not claim released availability or certification.

## Private Agent, Provider and Connected Account catalogs (0.3 development)

The CLI's credential store, daemon settlement and qualified refresh read the
Account policy before sealing a credential. A switched Account uses the
current content root and the `pqc2:` envelope. Inactive Accounts use the
predecessor envelope and current readers also open stored predecessor
credentials. The CLI withholds an encrypted write when it cannot admit
currentness from the Home.

The HTTP quota source keeps its optional bearer token in the existing Connected
Account configuration owner's account-scoped secret field. The owner seals the
field for E2EE Accounts and uses explicit plain configuration for plain
Accounts. The configuration view exposes the configured secret field ID. The
quota operation opens the value through the admitted qualified Account context.
Provider URLs and response bodies are omitted from quota failure diagnostics.

Development MCP OAuth grants use the existing qualified Connected Account
credential and account-configuration envelopes, under the reserved host service
`happier/mcp-sign-in`; the service-local account id is the MCP server id.
The MCP definition records only its OAuth authentication choice, not a token.
Discovered and person-supplied client registrations are keyed by issuer in the
grant configuration; client secrets use its `clientSecrets` secret field, and
access/refresh tokens use its credential record. A supplied app enters through
the sign-in Action's optional `client` input and the existing configuration
owner's one-shot `clientRegistration` secret field. Discovery binds it to the
actual issuer and stages only the canonical registration and per-issuer secrets;
the one-shot field is omitted from settled Account configuration. Client metadata
documents retain precedence, and an unused supplied app is not copied into the
settled configuration. Replacing an app uses the same configuration CAS;
`client: null` clears that server's saved registrations and client-secret map
before retrying automatic sign-in. Action review and observations exclude the
client secret, with live-only executable input custody. Plain Accounts use explicit plain envelopes without fabricated Account
key material; E2EE Accounts use the incumbent Account-scoped cipher owners.
Discovery configuration and temporary exchange metadata stay in the existing
sealed attempt until settlement. Request-auth capability files are private,
machine-local bearer capabilities, not a synced credential catalog.

The private Account MCP catalog in 0.3 development admits personal Saved Secret
references, including references inside template variables, alongside qualified
shared-resource references. Personal values resolve through the client's current
Account vault at materialization; server admission does not assert their
existence or inspect E2EE Settings. Shared references retain the resource owner's
authorization and captured-revision checks. Unknown or malformed reference
carriers remain diagnostic and cannot silently become active configuration.

When a CLI MCP catalog mutation adds a binding, its `savedSecret.secretId`
can carry the qualified `secretRef` or the bare `secretId` returned by
`secrets.create` or `secrets.list` for an Account-owned resource. The Saved
Secret owner resolves a bare ID against Account catalog metadata and refuses
collisions with retained personal IDs. The MCP catalog stores the qualified
reference and submits its revision for the existing server admission check.
Saving the binding does not acquire the secret value.

In 0.3 development source, MCP environment values are delivered through the
existing private runtime configuration files. A stdio server with environment
values runs through the stdio launcher. Remote bridge environment values also
use that launcher, so startup-only runtime variables take effect before the
bridge process starts; remote headers remain in its private bridge file.
Registry URL variables retain their ValueRef bindings in `remote.urlTemplate`;
`remote.url` stays nonsecret endpoint metadata. The resolved URL and its
credential redaction atoms exist only in the private bridge configuration.
OAuth admission compares that resolved URL with the request-auth resource
exactly; a base endpoint match does not authorize another resolved destination.
For SSE, the advertised message endpoint may use another path on the initial
origin; cross-origin endpoints and redirects are refused. Request-auth still
selects and validates the grant against the exact initial resource.
The bridge registers these private URL redaction atoms, including JSON-escaped
forms, in its existing credential lease before connecting. The same lease
redacts server tool results, structured output and transport diagnostics for
the bridge process lifetime.
Agent launch configuration receives the file paths,
without the resolved MCP secret values. The existing secure file writer applies
private permissions and the materialization lifetime owns cleanup. This prevents
ambient disclosure through the Agent's launch configuration; another process
running as the same operating-system user can still read those files.

Usage request attribution in 0.3 development carries only the qualified
Connected Account reference (`service` and opaque `accountId`) or Provider
connection identity, not personal labels, credentials or provider subjects.
The host captures the source at request dispatch; the accounting ingest stores
that proof separately from arbitrary metadata and projects it only onto its
matching turn delta. Missing proof, cumulative remainders and imported history
remain explicitly unknown. These structural references are queryable in both
Account modes, like the existing qualified Connected Account APIs; display
labels still resolve through the mode-aware private catalog below.

The development contracts define singleton private catalogs through the
existing reserved Account-row owner, not arbitrary user KV or Resource grants.
Their envelope domains are allocated by
`packages/protocol/src/crypto/accountScopedCipherEnvelope.ts`:

| Catalog | Reserved Account key | Cipher domain / byte |
| --- | --- | --- |
| Provider connections | `@happier/account/provider-connections/v1/catalog` | `account_provider_connections` / 40 |
| Connected configurations | `@happier/account/connected-configurations/v1/catalog` | `account_connected_configuration` / 41 |
| Connected purposes | `@happier/account/connected-purposes/v1/catalog` | `account_connected_purposes` / 42 |
| MCP definitions and bindings | `@happier/account/mcp/v1/catalog` | `account_mcp_catalog` / 43 |
| Configured ACP definitions | `@happier/account/acp/v1/catalog` | `account_acp_catalog` / 44 |
| Connected personal labels | `@happier/account/connected-presentation/v1/catalog` | `account_connected_presentation_catalog` / 47 |
| Connected acknowledgements | `@happier/account/connected-acknowledgements/v1/catalog` | `account_connected_acknowledgement_catalog` / 48 |

Plain envelopes are keyless `{t:'plain',v}`. E2EE envelopes use
`{t:'encrypted',c}` with the exact catalog domain; a different domain or
unavailable key must not be interpreted as an empty Plain catalog. Connected
records also bind their inner `key` to `configurations` or `purposes`. Purpose
records retain the distinct qualified Team resource selection arm; moving these
records does not move Connected credentials or authentication groups.

Qualified Connected credential-health updates retain Account-mode and revision
checks. An admitted update whose complete normalized stored metadata is unchanged
is a no-op: it preserves the existing response and does not advance the row or
Account profile currentness. Changed health, health timestamps or metadata
normalization still write and publish through the same Server repository owner.

In 0.3 development source, qualified credential health and quota automation share
the existing quota loop when both are enabled. The established runtime owner
prepares one credential/configuration pair for a Connected Account's due status and quota
operations, keeps their results independent, and discards that pair when the
invocation ends. Operations check Account and runtime authority and use the
admitted pair for credential and configuration currentness. A host write during
preparation revalidates the linked revisions before provider work. Health-only
automation and released legacy transports retain their existing loop owners.
Unchanged qualified Accounts wait for their credential refresh window, quota
reset deadline or existing failure backoff. Known notification opt-out with no
active group consumer does not turn persistence freshness into background demand.
Opted-in usage notifications, active group consumers and unavailable Settings
retain the existing freshness cadence (60 seconds by default); changing that
notification sampling policy remains a separate decision. Actual Account Settings
publications and target registrations wake the existing loop. Credential/configuration
replacements rearm health work, but metadata-only health changes and notification
preference changes do not discard an existing failure deadline.

Readers obtain accepted quota freshness from the admitted usage record's
`fetchedAt` metadata. A named Account wake identifies the record to open.
Account-mode and credential admission apply to that read.

Manual quota Refresh commits its existing record marker and an exact,
credential-free `provider-account-usage-refresh:<recordId>` Account change in the
same transaction. Daemon and requester Account observers consume that strict hint
through the existing paginated Account feed before acknowledging its cursor;
unrelated hints do not reset parked quota deadlines. Reconnect and cursor recovery
rearm quota discovery. The hint wakes work but grants no access, credential or
write authority, and does not replace the fresh checks at the resulting use.

The Protocol row contracts live in `providers/connections/connectionRowsV1.ts`,
`connect/connectedAccountConfigurationRowsV1.ts`,
`connect/connectedAccountPresentationRowsV1.ts`,
`mcp/servers/serverRowsV1.ts`, and `acp/catalog/catalogRowsV1.ts`.
Current writes are strict. Stored readers must preserve recognizable reference
carriers until the domain owner can establish a complete inventory; safe partial
display does not authorize runtime, destructive reference changes, source/history
cleanup or Account-mode conversion. A retained deletion keeps its revision and
must not be reseeded from an older Settings root.

Provider, Connected, Notification, RemoteHost, MCP and ACP catalog adapters share
the Account-storage admission failure classifier.
An HTTP 401 or 403 from either Account-mode admission or currentness withdraws
previously loaded private projections, as do scope retirement and unavailable
encryption material. A genuine transport failure retains stale display
continuity without restoring mutation authority. A mode-endpoint refusal must
not be reinterpreted as offline merely because its error carries an HTTP status
rather than a catalog-specific code.

Provider conversion participates through `providerConnections` in the existing
Account migration request and receipt. Migration admission checks the original
Plain body or decrypted E2EE body, not the tolerant display projection. Complete
stored bodies and envelopes retain their harmless additive JSON metadata
losslessly; ordinary newly authored catalog writes remain strict. Unknown
reference carriers, mixed envelopes and incomplete known records refuse
conversion rather than gaining authority or losing retained state. Complete
conversion preserves all catalog fields, including SavedSecret references,
grants, connection identities and revisions, and catalog tombstones. The live
Account row revision advances
once; a captured row deletion keeps its revision. The client checks the exact
returned row before adopting the target mode.

The mode-switch caller demands the captured Account's Provider catalog before
reading its fresh Settings baseline. Conversion builders preserve the exact
retained `providerSettingsV1` source, or its absence, until canonical catalog
initialization and source cleanup retire it. This bounded source preservation is
not a live Settings fallback or another transfer-control owner.

Connected presentation identifies an exact qualified account or group; it never
rewrites credentials or a group's definition name. Acknowledgements retain exact
Account or Machine warning scopes and sparse boolean values, including false.
Stored readers project additive fields away and expose valid neighboring entries
with diagnostics when a known entry is malformed. That partial display does not
authorize rewriting the incomplete catalog.

User-entered monthly subscription amounts are an exact-account facet of the
existing Connected personal metadata catalog. They use that Account-row owner's
mode-aware envelope, cipher domain, revision CAS, conversion and cleanup, not
the provider-observation record or a second store. Entry is available before a
quota observation exists. Captured quota reads compose only the owned exact
account's admitted catalog price; provider payloads cannot supply a user price.
Provider refreshes do not write this catalog. These are 0.3 development source
contracts, not released availability or completed live validation.

The current Settings preference facade omits Remote-host and notification endpoint
inventories, Connected personal labels, disclosure state and acknowledgements.
Their raw retained Settings carriers remain readable only by the domain import,
conversion and history owners until destination and credential-material proofs
authorize cleanup. Removing a facade field does not globally retire its raw
history key or authorize discarding an untransferred latest baseline. Finite
notification delivery/privacy and Connected quota/default preferences remain
ordinary Settings.

The credential-free demo world publishes its personal labels as an ephemeral
display projection through the same UI catalog projection owner. Only the
explicit seeded demo lifetime can expose that projection to scope-less readers;
real Account-scoped snapshots retain priority. Seed and clear neither create an
Account row nor grant write authority, and clear removes the projection while
restoring the demo-owned qualified Account and group profile slices. Demo labels
are not written to Settings or durable device storage.

Connected row disclosure belongs to the keyed device-local
`disclosureUiState.collapsedGroupsState` owner, qualified by Home, Account, service
and account or group-member identity. The LocalSettings load owner imports
retained `collapsedGroupKeysV1` seeds without replacing current choices. Removing
its retained Account source requires an acknowledged local persistence operation,
not an Account-row import claim.

The catalog ciphertext purposes have focused source-level isolation evidence.
Consumer contraction, complete partial-inventory handling and the composed
catalog conversion/live journey are still being integrated. This describes
development-source ownership, not released availability or runtime certification.

## Private prompt catalogs and Role overrides (0.3 development)

Account coding and Voice stacks, folders, invocations, external links, registry
sources, context selections and Role overrides use the reserved Account-row
owner. Profile stacks remain in the Profile record; document, bundle and Role
bodies remain Artifacts with their independent access rules. Plain catalogs use
keyless `{t:'plain',v:record}` envelopes. E2EE uses `{t:'encrypted',c}` with
`account_prompt_catalog` (kind byte 38), and the opened record binds its catalog
key to the requested row. `account_profile_record` uses the distinct development
allocation 37; Project setup trust retains 36.

The strict row writer and tolerant stored projection share the Protocol domain
schema. First initialization compares the captured Settings version under the
existing Account transition fence before row CAS. A present row or versioned
tombstone is destination authority; absence alone permits the explicit retained
source reader. Malformed, unavailable or future-version source data cannot become
a successful empty import. Guidance retention remains with the existing
deterministic Role Artifact migration and refuses an incomplete inventory.

Role source reads preserve usable BuiltIn, plugin and Artifact entries alongside
typed diagnostics for unreadable Artifacts or pre-import guidance. The canonical
selection resolver can serve a known Role from that partial inventory. A Role whose
stored content can't be read holds back only itself: a start that names it is refused
with that reason, and a child's snapshot goes on without it
(`listRolesLeftOutV1`, `roleSourcesUnavailableV1` in
`packages/protocol/src/prompts/roles/roleLeftOutV1.ts`). Only a source that couldn't be
asked refuses a start with `role_source_incomplete`. An inherited full Session Role snapshot
remains independent of unavailable Account sources. Guidance source cleanup
requires readable Account-owned Role Artifacts and their actual composite
revisions, preserving already edited Role bodies rather than overwriting them.
The shared Role-domain deletion owner removes a retained Role's matching
predecessor guidance entry through the existing Account Settings CAS before
deleting the Artifact. Role Actions and generic Artifact deletion share this
preparation, preserving unrelated entries and Settings. A stale Artifact revision
or failed Settings mutation leaves the Artifact intact. Uncharacterizable source
identities still return `role_source_incomplete` for Role deletion; a malformed
neighbor does not block unrelated documents. Historical Settings are sanitized,
never re-imported as deleted Roles. This is development-source behavior; loaded
mixed-version deletion remains a separate validation step.

The existing atomic Account-mode transition inventories and reseals every live
prompt catalog through `promptLibrary:{items}` / `promptLibrary:{rows}`. Missing
coverage, wrong mode or stale revisions aborts the transition; client response
admission checks exact identities, revisions and replacement content before
adopting the target mode. Account catalog publication uses the existing scope
and lifetime, independently of the Settings revision. These are development
source contracts; complete consumer contraction and loaded-runtime validation
remain separate evidence.

Prompt-source conversion uses the original Account's fresh admitted raw Settings
and version together. Parsed defaults do not recreate absent retained prompt or
guidance roots, and retained source values are preserved exactly while the
existing conversion owner reseals the destination catalogs.

Settings history normalization runs after an admitted legacy source cutover or
during Settings History restore. Catalog reads for Session startup use the
destination rows and skip source maintenance. Restore still validates historical
values against current destination authority before it can apply them.

The UI's Profile catalog reader publishes checked destination rows before
retained Settings/history cleanup settles. The existing scoped snapshot loader
owns that cleanup under its captured Account lifetime. Wakes still withdraw
current authority and coalesce a fresh foreground read; a read that defers cleanup
to the incumbent also schedules a cleanup-resuming read after it settles. Account
retirement prevents obsolete publication or reuse of the retired cleanup.

The UI's prompt catalog reader, including the read behind a Role override change,
runs no Settings/history cleanup (`maintainSource: false`): it reads destination
rows only, and cleanup happens at the admitted legacy source cutover or a Settings
History restore.

The existing `folders` catalog is the single personal folder tree for library
Artifacts, including prompts, documents and memory documents. Its
`artifactHeadersById` map stores the generic `folderId` and `tags` metadata for
the current Account. Moving a received Artifact changes this private row, never
the shared Artifact or its grants. New prompt authoring follows the same owner.
Owned 0.2 header metadata remains a read-only fallback for fields without a
personal override; recipients do not inherit it. Folder deletion reparents child
folders and clears catalogued placements through explicit private overrides.
The encrypted catalog's optional `deletedLegacyFolderIds` suppresses inherited
owned-header placement for deleted identities, including when a CLI or Agent
recreates that folder id. Explicit new personal placement still wins, and legacy
tags remain readable. Deletion reads no Artifact headers or bodies and changes
neither document content nor sharing.
Retained folder identities and topology survive catalog transfer unchanged;
semantic folder mutations reject cycles and missing parents. Folder Actions use
the observed row revision. Older clients that ignore the optional deletion list
can temporarily show legacy placement again; current readers resolve it through
the catalog. These are
0.3 development contracts; the common tree model and drag/drop bindings are
non-visual, with browser hierarchy presentation supplied by its UI owner.
Content and personal organization have independent acknowledgments. If the
private-row mutation fails after content commits, the typed failure retains the
Artifact identity and, when supplied by its update receipt, the content revision;
callers must not replay content creation or adopt an unrelated current revision.

Prompt and skill references use the existing `PromptArtifactRefV1` address:
`{kind: 'doc' | 'bundle', artifactId, serverId?}`. The optional `serverId`
qualifies the Home; omission retains the admitted owner's Home. The address
does not grant access or select another Account's credentials. CLI and UI
readers capture the addressed Home/Account and use its canonical Artifact store
for header, body and revision facts. Reads are reused within one preparation,
not across turns or Account lifetimes. Display caches do not supply authoritative
prompt content. Plain and E2EE reads retain the [Account-mode rules](encryption.md#account-mode-invariant).

Registry downloads and installation may target an Administration Machine on
another Home; that does not select the destination library Account. UI imports
and installs require the library's original Account authority, independently of
the Machine target. The canonical install operation preserves a consumed
successful Machine commit
ACK when later Artifact creation or catalog publication fails. Public Action
failures carry that effect receipt in `details` without the fetched private
title or body. A preview is not a commit, and cancellation before the ACK is
consumed does not prove whether the Machine wrote anything. Callers must not
claim rollback or blindly repeat an acknowledged installation.

External links retain the admitted Machine's portable `serverIdentityId`, not
its device-local routing ID. Matching and replacement use that Home together
with the existing Machine, Artifact, asset type, scope and workspace fields.
Predecessor links without a Home qualifier retain their original library-Home
interpretation; selecting an independent Home never adopts them there. New
writes qualify the relationship through the existing Protocol owner. Bare
cross-Home links written by unreleased intermediate code cannot be recovered
automatically without provenance.

Source/Project associations do not widen that authority. Preparation admits shared
Source context and the personal Project stack through the current qualified
workspace association, then resolves their references with the same Home/Account
reader. Worker preparation uses the worker's own persisted Profile and excludes
the Lead's Session stack; a Profile selection is not permission to read another
Account's documents.

The current D47/D48 memory block label carries the admitted document title, layer
and reference only after the same authorized read. Its always-loaded text is the
canonical index projection (key facts plus topic titles/summaries), not topic or
archive fact detail. Index/topics share the existing `memory_doc.v1` Artifact's
encryption, revision and grant authority; the projection adds no per-topic store,
grant or read transport.

Development decision writes carry `memoryDecisionSource`, a content-free
committed-message reference, alongside the ordinary Artifact encryption envelope
on distinct source-bearing HTTP operations. The reference is required there;
older Homes without the operations fail unsupported without an ordinary-write
fallback. This lets the server use the shared source-to-destination disclosure
predicate before committing an opaque encrypted memory body. It does not expose
the statement, reason, source quote or content key. The reference does not grant
source access, and missing exact-source support refuses explicitly. The decision
body remains under the Artifact's ordinary encryption and audience authority.

Decision `approvedBy` is host-derived from an authenticated present-person save
or the exact approved replay; absent person evidence is stored as null. A waiver
does not create that evidence. Reason, source and approval detail stay in the
Memory body, outside the always-loaded prompt index. Changed wording does not
inherit an earlier person's approval; expiry-only renewal preserves it.

Current reference and stack-entry writes are strict. Stored reads preserve valid
predecessor entries and all four placements while dropping obsolete `editPolicy`
annotations; `skill_instructions` still renders the bundle's root `SKILL.md`.
See [prompt context preparation](actions.md#prompt-context-preparation-03-development)
for composition and unavailable-document behavior.

## Authoring memory (0.3 development)

Recent machine paths, the last-used profile, and remembered engine selections use
the shared reserved Account-row read/CAS owner. Plain content is `{t:'plain',v}`
with a strict JSON value. E2EE content is `{t:'encrypted',c}` in the
`authoring_memory` Account-scoped cipher purpose (kind byte 33). The encrypted
payload is the strict `{key,value}` record; clients verify its key against the
requested row before returning the value. Opaque engine carriers remain strict
JSON, without reinterpretation at the server boundary.

Saved Workflow placement uses the same Account memory owner and cipher under
`workflowProject:<encodeURIComponent(definitionId)>`. Its value is the exact
Machine, directory and optional WorkspaceRef binding selected for that Account.
It is separate from the portable shared definition; another recipient's target
is not written into its Artifact. In unreleased 0.3 development source, explicit
Save remembers the selection best effort: an unavailable memory reader or a
failed write leaves it unsaved without blocking definition or trigger Save.
A later successful Save can remember it. Row identity and Account mode checks
apply before opening or mutating it.

Project navigation recency uses that same owner, with the qualified opaque key
`projectLastOpened:<encodeURIComponent(serverId)>:<encodeURIComponent(projectKey)>`
and a finite nonnegative timestamp value. Strict canonical encoding keeps distinct
Homes and Project anchors separate. Plain timestamp values are validated before
mutation or disclosure; opened E2EE payloads verify both timestamp and row binding.
Recency joins the Project projection without updating a structural ref or graph
revision. Rendering and normal Open do not write it; explicit Project navigation
does. Historical ref timestamps transfer through the existing absence-only memory
import before source retirement; conflicting retained values or tombstones must
remain observable to the cutover caller rather than silently discarding recency.

Stored readers derive their known-field projections from those canonical schemas,
dropping additive envelope, payload and engine-carrier fields while preserving opaque
selection values. Mutation inputs stay strict. Authoring values do not inherit the
retired whole-Settings document's generic collection, string and nesting budgets;
the recent-path UI owner still keeps its existing ten most recent entries.

The server checks persisted Account mode and cipher purpose for reads, lists, and
mutations. It never opens E2EE content. Tombstones retain the CAS revision, and
push hints carry only the row key and revision. These are development source
contracts; loaded-runtime validation and released availability are separate
claims. The [HTTP API](api.md#authoring-memory-03-development) owns the route shapes.

## Workspace execution config (0.3 development source)

Checkout worker preferences and service placement share one private reserved Account
KV row. Its opaque identity derives from the exact Home/ref pair; the authenticated
transport supplies the Account. Plain content uses `{t:'plain',v}` and requires no
Account encryption material. E2EE uses `{t:'encrypted',c}` with the
`workspace_execution_config` Account blob purpose (kind byte 35). The opened private
payload binds `{rowId,value}` to the requested row. The server validates the
representation and persisted Account mode while leaving E2EE content opaque.
The captured Home's Account encryption currentness admits the format of new
encrypted writes. A retained row can use authenticated predecessor history when
ordinary Account credentials authorize that read.

A protected Session records native usage with the Project and Workspace
qualified at creation. When that pair is absent, usage still records without
Project or Workspace attribution. When the Session prompt needs compute
guidance, the daemon reads preferences for the same admitted Workspace and
returns the enabled and ad hoc choices and, where configured, the destination
label.

The shared reserved-row owner enforces the Account transition fence, row CAS and
versioned tombstones. Account-side semantic edits preserve the finite/service
sibling fields and do not write Account settings or settings history. Stored
readers project known fields; mutation requests remain strict. Mode mismatch,
malformed content or inconsistent Account state refuses before disclosure or write.

The atomic Account conversion accepts `workspaceExecutionConfig:{items}` and
returns `workspaceExecutionConfig:{rows}`. It requires every active row and its
exact source revision, validates the target mode, and preserves tombstones.
Missing or incomplete inventory aborts the switch. Exact acknowledged replay
compares committed rows without writing. This is a development source contract;
release availability and loaded-runtime validation are separate evidence.

## Project setup trust (0.3 development source)

Shared setup publication uses the canonical `artifact.create` Action with a
schema-valid `ProjectSharedSetupV1` body; addressed reads use `artifact.get`.
The kind stays hidden from ordinary browser discovery. Generic updates and
accepted-copy authoring remain restricted to their specialized owners.

Shared setup publications use protected `project_setup.v1` Artifact content.
A Source carries only the selected Artifact reference and header/body revision.
Opening that content names the exact Source parent; ordinary Artifact access
remains a separate admission path. The publication and accepted-copy readers
require the selected content revision and closed body grammar.

`projects.setup.set` writes the recipient's accepted manifest and personal
overrides to a private protected Artifact, then updates the existing Project
organization row through CAS. That census row contains only `setupSelection`
(`sourceId`, content revision, digest) and `setupContent` (Artifact id and revision),
never executable declarations. An unchanged acceptance writes neither content
nor a row. A losing row CAS leaves the previous selected copy intact; a newly
created unselected detail may remain as an ordinary private Artifact. Replacing
or detaching shared setup preserves personal overrides. Account mode and Artifact
envelope owners govern these bodies; Plain Accounts require no E2EE material.

Preparation reads the accepted private copy and does not require publisher
access. Only explicit `projects.inspect` update review reads upstream content;
`sharedSetupChange` supplies the before/after effective definition, selected
publication, target-produced readiness (including `notRequired`) and proposed
lifecycle review. Signed acceptance uses the captured requester Artifact store
for both accepted-detail creation and replay reads. Missing upstream access leaves the
accepted copy available. Content acceptance does not grant execution consent.

Project setup refuses an explicit Saved Secret reference outside the effective
manifest's secret requirements before acquiring material. Saved Project defaults
and inherited Profile or launch bindings contribute only declared secret names.
An omitted requirement kind uses the secret default.

Setup consent belongs to the approving Account and its Home-qualified Project,
not the execution Machine or its custodian. The reserved Account-row adapter in
`app/projects/trust/projectTrustRowService.ts` stores one current
`{project:{serverId,projectId},reviewedEffectDigest,approvedAtMs}` value. Re-approval
replaces that value; Forget tombstones it through row CAS and affects future
preparation, not already admitted work. Physical keys contain only opaque qualified
ids, never a checkout path or private effect digest. Trust does not write Account
Settings or its history.

Plain Accounts use a keyless `{t:'plain',v}` envelope. E2EE uses `{t:'encrypted',c}`
with the `project_setup_trust` Account blob purpose (kind byte 36). The server
checks persisted Account mode and envelope grammar without opening ciphertext;
the approving-Account reader opens the value and binds its Project to the requested
row. Invalid content, mode mismatch and unavailable encryption material fail closed,
never become absent trust. Stored readers drop unknown fields recursively; mutation
inputs and canonical writes stay strict.

The same reserved-row owner participates in atomic Account conversion through
`projectTrust:{items}` and returns `projectTrust:{rows}`. Every live row and its
exact revision must be supplied in the target representation; missing, stale or
inconsistent inventory aborts the switch. Tombstones are retained, and exact
acknowledged replay checks the committed state without writing again. The client
conversion adapter must inventory, open and reseal these rows before submitting
the switch; ordinary mode-aware writes alone are not migration participation.

The Account-side human-decision producer admits only the current reviewed effect.
The authenticated Trust mutation route uses the canonical present-user guard for
non-null grants; automation credentials cannot create or replace consent. Forget
remains a separate CAS tombstone operation governed by its Action policy.
Configurable Action invocation approval cannot grant setup consent. Completion is
a separate target-local fact outside the checkout and Workspace Sync, persisted
only after every applicable setup step succeeds. The storage and consent ports are
development source contracts; integrated preparation/launch and released availability
require their own evidence.

The reviewed digest covers the effective setup and teardown lifecycle together,
including selected native/executable input bytes and relevant binding references.
Setup review also includes teardown-only and executable autostart effects: an
empty setup command list does not imply `notRequired`. A setup approval can
remember that full lifecycle without executing teardown; teardown later consumes
the same consent. `notRequired` during setup means the reviewed lifecycle has no
executable effects and uses the host toolchain.
Purpose and completion remain separate execution facts. Raw publication bytes,
layer provenance and assigned worktree ports do not enter this digest; a change
entirely overridden by personal configuration therefore does not change consent.
Only the existing present-person Trust writer can remember the resulting effect.

Reviewed checkout removal retains the accepted checkout's qualified Project
under the original requester. When teardown needs remembered consent, the
requester's installation signs one read, including the selected Project in its
body. Home verifies the removal Action and the read purpose. The Trust route
uses the authenticated Account and the Project in that signed body. The
operation compares later effect reviews with the opened row from that read.
A new removal reads the requester's current row again.

The development-source UI client, `sync/api/account/apiProjectTrust.ts`, captures
the approving Home and Account for human Remember and shared purpose36 opening.
Account-mode inventory conversion delegates to that same opener. List and Forget
use `defaultActionExecutor`'s canonical `projectAction` family after configurable
Action policy; Remember uses the present-user-only non-Action mutation route.

Ordinary E2EE consent writes use the captured Account's current content key and
write-format marker. The CLI uses the same Account key-admission owner for its
ordinary and admitted-requester paths. The Home checks the ciphertext format
under the Account transition fence before updating the row. The marker governs
new writes and leaves retained predecessor ciphertext readable with its history
key when that key is available.

## Project Account rows (0.3 development)

Private accepted workspaces, the Account's Workspace Sync relationship graph,
and Home-qualified Project organization use the reserved Account-row owner in
`app/projects/projectAccountRowService.ts`. Plain Accounts remain keyless.
E2EE content uses `project_account_row` (kind byte 34), with an opened
`{key,value}` payload bound to the exact requested row. The server validates
the envelope purpose and persisted Account mode without opening ciphertext.
Stored readers drop unknown fields recursively; mutation inputs remain strict.
Writers use the captured Home's admitted Account write format. The same row
binding applies when an ordinary authenticated Account read opens retained
content through its predecessor history.

The accepted checkout row may also hold `authoringSession: {serverId, sessionId}`
beside its private content envelope in the existing reserved KV value. This is
server-visible non-content relationship metadata in both Account modes: no
Session title, path, prompt or user text is copied into it. The original
checkout's authenticated Account records it at the ordinary post-create
authoring checkpoint after `work.authoringOriginV1` is confirmed, either from
Session birth or the older-daemon private checkpoint. A Session launched
on another Home retains that Home's qualified identity. The relationship grants
no Session access and establishes no setup readiness.

Only opted-in row reads disclose the relationship; ordinary structural writes
and Account-mode conversion preserve it. Forget removes it with the checkout.
Equal recording retries leave the row revision and change feed untouched.
Scripts selects this id before Session hydration and reads that one Session
through the existing qualified reader for its private title and time. Rows
without the relationship retain hydrated owner-metadata discovery. This adds no
database column, migration, content backfill, inventory scan or idle timer.

The CLI retains its last accepted same-scope Project snapshot when a refresh
fails transiently, while the refresh itself still returns the failure. Authentication,
mode, envelope and schema failures withdraw that projection. Before initial loading
or after withdrawal, Workspace Sync reports unknown activity coverage and unavailable
relationship discovery. Operations that require the installed graph refuse with
`project_account_rows_unavailable` until the existing snapshot subscription receives
an accepted snapshot; missing rows never become an empty successful reconciliation
or a daemon-wide failure.

The UI Project snapshot producer applies the same captured Home/Account boundary.
Known transient connectivity failures retain the admitted complete rows with the
existing error status. Authentication, mode/material, malformed-content and
unclassified read failures retire that runtime and withdraw its opened rows.
Account-mode reconfiguration also withdraws the snapshot immediately; an older
source-mode response cannot republish it. This adds no second snapshot cache or
per-row refresh.

Session membership may use that private census only with same-Home, same-Account
owner authority. The explicit normalized owner projection from supported legacy
wire data can supply that proof when its owner id is absent; a present owner id
must match. Recipient or unknown-authority rows receive neither the private refs
nor a bound resolver. An admitted public Session `projectKey` remains independent
of that private inference. Daemon document admission applies the same distinction
without removing already-readable legacy Session attachments or changing the
current owner-envelope availability rules. A subjectless global preparation has
no Session Project context to infer.

One Account-wide graph row serializes relationship changes and ref insertion,
root changes, and Forget. Mutations compare its revision and the reached ref
revisions in one transaction; any conflict rolls back every row and its change
publication. Ordinary labels, facts, Hide, and pins use their own row revisions.
Navigation recency uses the authoring-memory row described above, not a structural
workspace field; strict Project ref writes reject `lastOpenedAtMs`, and retained
row projections drop it after the cutover transfers the timestamp.
Physical keys contain qualified opaque ids, and change hints contain only keys
and revisions. Row mutations do not update Account Settings or its history.
The list route checks its opaque validator against the admitted Account mode,
requested projection and selected row revisions in one snapshot. A match
returns HTTP 204 without loading stored row content. A miss still opens and
validates the full selected projection before issuing its new validator.
Account-mode transitions include a complete active-row census in the existing
transition request; tombstones retain their revisions and no private content.
Private Project Actions use the actual captured Account's credentialed row
channel. Workspace update admits label/pin metadata only; Forget is idempotent
when absent, protects even paused relationship endpoints, and never deletes
checkout bytes. UI and CLI consume the same Protocol removal decision. A foreign
requester's signed Source-metadata authorization does not authorize opening or
mutating the custodian's private rows or reading their Artifacts. Missing
requester-owned crypto/Artifact context fails closed, without credential fallback.
Cancellation after a row mutation reaches HTTP leaves settlement indeterminate;
it is not proof that no row changed.
These are development source contracts; loaded-runtime and released availability
remain separate evidence.

## Project Source metadata (0.3 development)

The shared Source catalog is a disclosed, server-readable metadata exception for
both plain and E2EE Accounts. `ProjectSource` stores the name, credential-free SCM
repository selection, optional default revision and contained folder, current
audience references, creator, revision, and purpose-tagged Artifact references.
Each newly published setup attachment carries its publishing Account and time
alongside the attached content revision. The Source reader admits those fields
with the rest of the attachment metadata.
It does not store repository bytes, setup commands, Git credentials, Artifact
keys, or Machine encryption material. Source metadata is not converted into a
private Account-row envelope when the Account changes encryption mode.

For Deploy on push, the Home also receives the numeric GitHub repository ID
in plaintext when the trigger is saved. The repository is already visible to
the Home through the Project Source metadata exception. The trigger
definition remains sealed for E2EE Accounts. The Home sends its own webhook
signing secret to the admitted Machine through the private server-origin
Machine RPC for the registration. The secret is excluded from Action results.

When Connect a repository starts from an existing managed checkout, the Source
creation Action also records the Source attachment on that checkout. The only
checkout detail in the signed routing facts is its exact requester-owned row ID.
For E2EE Accounts, the controller, guest identity and directory stay encrypted
in the Action input and Account row. The admitted Action can read that row and
submit a revision-checked attachment update for it. The grant provides no
Project census or topology-write authority. If the Source is created but the
checkout cannot be linked, the Action returns the Source and an explicit
unlinked outcome.

A signed creation without requester Account context omits that private row and private
member preferences; it does not read them with the Machine custodian's credentials.
Public defaults still use the original signed creation selection and each resource's
normal reader admission. A signed Account or terminal spawn may read Home's
`session_defaults` projection through its admitted child purpose. A no-box PAT uses
public defaults from its admitted Project selection. Retained recovery skips
optional defaults reads; failures of an optional layer become typed creation-context notes
without disclosing private content or refusing the spawn.
Explicit Saved Secret references retain their existing
requester-custody acquisition and refusal rules.

The Source owner in `app/projects/sources/projectSourceService.ts` admits reads
from current Account, Team and group membership. `owner` is the only ownership
fact. The owning Account manages its Source. A Team's `manageSettings` capability
manages a Source that the Team owns or that its audience names through the Team or
one of its Groups. Changing the owner or the Project session defaults requires
management of the current owner. Creating a Team Source gives no lasting authority.
An audience grant supplies view/use, not edits or Machine authority. Strict writes select supported credential-free
locator fields, and stored readers drop nested unknown fields. Metadata edits
and exact attachment intents use the Source revision CAS.
Creation reuses the existing actor-scoped request identity and RepeatKey retention;
an acknowledged replay reads current admitted metadata rather than creating another
Source. A changed payload or unavailable recorded row refuses instead of duplicating.

Attaching requires independent current Artifact access. Plain Artifact headers
also receive server-side kind admission; E2EE headers stay opaque and their
kind is admitted by the Account-side Action client after its real Artifact read.
For context, dashboard and suggested-task attachments, Source visibility supplies no Artifact grant, key,
content access, or checkout permission. Private deployment content held by a
Source has a separate parent relation: Artifact access and recipient census
include the Source's effective audience as readers, while grant management and
E2EE recipient-key readiness retain their existing owners. A keyholder's existing
header-read preparation supplies missing recipient envelopes; changing Source
audience alone does not. Detach removes the attachment metadata; Source deletion
tombstones the Source while retaining its identity for deployment history.
Both leave Artifact bytes, grants, and checkout files intact. Qualified foreign references
retain their exact Home and use the canonical Account-side Artifact reader for
access and kind admission. The Source transaction never substitutes a same-id
local Artifact or grants rights at either Home.

The development `setup` attachment uses that protected-content parent audience,
with an exact Source-id lookup and matching setup Artifact reference; readers do
not reverse-scan Source JSON. Attachment admission permits the attacher's own
Artifact, never a borrowed readable Artifact. There is currently no Artifact-to-Source
birth producer. The Artifact sharing owner accepts the selected `projectSourceId`
for recipient preparation before attachment, and a closed `projectSourcePatch`
containing proposed `owner`/`audience` fields when preparing a Source move or
audience change. The Source writer and preparation reuse the same admission.
Preparation publishes eligible recipient envelopes without creating Artifact grants;
Source membership alone supplies no E2EE key.
On a Team Source, a manager who does not own the setup can widen the Source audience,
and on Plain Accounts the new audience members can then read the setup.
A selected read reports `project_setup_review_unavailable` when the current Artifact head
differs from the attachment's selected revision. Detach or Source deletion ends new parent-scoped reads while preserving
independent Artifact access and already accepted private setup copies.

In 0.3 development, `projects.sources.setupRequirements` uses the same Source
and protected Artifact reads without a checkout. Its published result contains
declared environment variable names and the Source publication revision.

The development `onboarding_task` attachment identifies a suggested first task by
qualified prompt-document reference only. Team Setup reads it through `prompt_doc.get`,
which applies the Account's Action policy before the ordinary independent Artifact
admission. The reference creates no content-parent relationship or recipient grant.
The Source writer replaces or removes that one
suggestion through the existing attachment intent. Background prompt stacks consume
only `context` attachments. Task content is read on explicit task display, and a
refused prompt remains unavailable without blocking other setup resources. The
normal New Session composer receives editable text; joining never submits it.

These are development source contracts; loaded-runtime and released availability
remain separate evidence.

## Review Comment CRUD (0.3 development)

Workflow comment scope comes from accepted invocation authority. The authorized
host opens the Run's accepted snapshot and exact invocation frame, then signs
only the Session addresses matched by that leaf's admitted input witnesses.
Home consumes this authenticated `workflowScope`, verifies the assigned Run
host and invocation identity, and rechecks current Session access before reads
or mutations. It uses the same exact-target scope decision as the Action guard.
Caller-supplied Session ids and sibling Workflow inputs cannot widen it. Home
does not open encrypted Workflow snapshots or receive their private inputs;
the existing signed principal carries only the required authority projection.

The development CLI and UI adapters consume one Protocol-owned record transport.
An E2EE mutation first sends its structural operation and a keyed content
commitment to `/v1/reviews/comments/mutations/prepare`. The server authorizes
the actor, scope and expected revision and returns server-generated structural
facts with an opaque, authenticated preparation receipt. The client opens any
previous record, checks its target/currentness, and seals the complete sensitive
record against the authorized comment id, revision and body version. It then
submits the receipt, record ciphertext and encrypted event to
`/v1/reviews/comments/mutations/commit`. The server rechecks admission, Account
mode/key binding and CAS before writing through the existing canonical storage
and migration encoder; preparation creates no reservation row or second store.

Finding ingestion uses `prepareBatch` and `commitBatch` on the same mutation
route family. Each item retains its own signed principal, content commitment,
preparation receipt and content envelopes; a batch does not grant authority to
its siblings. The comments store commits admitted creates together and coalesces
their Review change publication. Bulk transitions use the same store batching
boundary while retaining per-comment stale-revision failures.

Account-mode conversion inventories only unattached private comments. The
existing Artifact migration inventory carries the attached Review's comments
with their edit history, all associated events, and verdict prose across
authors and rounds. The client opens that graph with the admitted Artifact key
and seals it with the replacement mode/key. The Artifact writer checks graph
completeness and revisions and writes the graph, Artifact content and recipient
envelopes in one transaction; an omitted or stale graph refuses the write.
The existing Plain-conversion approval summary explicitly includes Review
content authored by collaborators, including people whose access was removed.
Their retained content becomes readable by Home along with the owned Artifact.

When Home answers a Review Action itself, for example through Remote MCP, it
opens Plain verdict prose and never opens encrypted prose. An encrypted verdict
comes back with its reviewer, round and state, and
`bodyState: { status: 'locked', reason: 'encryption_material_unavailable' }`
in place of `body`. A verdict with neither field was sent without a comment.
Home can't detect an envelope whose mode differs from the Review's on a read;
it relies on the check made when the verdict is written. The CLI and app do
check it when they open a verdict, and a read there fails with its typed error,
as it does for a corrupt or misbound envelope. After a saved write, none of
these problems replaces the result. `bodyState.reason` reports it beside the
verdict, with the opener's own `errorCode` when the reason alone doesn't say
why, for example after a lost connection.

Anchors, snapshots, bodies, edit history, evidence, reasons, sensitive finding fingerprints, links,
fixes and metadata remain inside the sensitive envelope. New structural records
retain the anchor kind without the source-file path or message-hash indexes.
The Review workspace scope retains the machine identifier and project folder
path in server-readable form. Typed finding
content also retains its category, explanation, evidence and patch
there; its mutable comment reference is omitted. Body redaction removes that
finding content together with the body. Host-signed current
intent for host-authorized creates is checked against the logical effect locally and bound to the keyed
commitment and actual HTTP bytes on both mutation phases. Existing finding identities
and reviewed fingerprints remain structural identity/currentness facts. Equivalent-create
retries preserve the existing record and event; semantic finding dedupe consumes
the shared workspace-or-project/session scope. Later review-group membership is
a separate CAS transition, not a duplicate-create rewrite.

Reads request stored records and open them locally using the persisted Account
mode. Path, severity and taxonomy filters are applied after opening, while the
shared client drains structural pages to fill the requested logical page.
Missing E2EE material returns `review_comment_encryption_material_unavailable`
before HTTP; mode mismatches and unreadable or substituted record bindings fail
closed. Ordinary E2EE reads and mutation preparation also reject legacy split
records with `review_comment_encryption_mode_mismatch` before returning their
source, because those rows can contain clear sensitive metadata. Their explicit
Account migration/recovery path remains available; ordinary plaintext legacy
reads remain supported. Retained sources are not new writers or a generic
untagged-ciphertext fallback. Plaintext mutations keep their
HTTP surface but use the same structural derivation and canonical record storage.
Account-scoped Review records, events, and publication outcomes use the write
format admitted by the Home. An Account with rotated custody keeps Review
publication identities and retry correlation stable by opening the predecessor
content key through authenticated recovery history. Review comments and events
attached to an Artifact use its resource key. This describes 0.3 development
source behavior.

Review snapshot capture preserves complete selected lines and their surrounding
context, without a separate file-size or line-byte cutoff. Protocol owns the
snapshot hashes and BIDI/minified diagnostic facts used by CLI capture, UI draft
promotion and plaintext server validation. Minified text is diagnostic metadata,
not a reason to discard captured evidence. Review proposal batches have no
separate count or aggregate-byte cutoff; their strict individual proposal and
containing transport contracts still apply.

Account-mode conversion reads the complete Review Comment and event inventory
and checks exact source envelopes and currentness before rewriting it in the
Account transition transaction. Comment and event counts have no separate
ceiling. The containing Account transition uses the Home’s HTTP request body limit.

## Account-scoped ciphertext in 0.3 development

Account-scoped ciphertext readers dispatch on `pqc2:` before trying the released
format. Typed v2 records use strict padded Base64 over the header `a2 || kind`, a
24-byte nonce, and an authenticated JSON secretbox. Raw Account KV reserves kind
byte `0` and uses its existing JSON serializer. The KV transport carries the tagged
ciphertext in its explicit encrypted wrapper. Nested Settings SecretStrings
have a separate `enc-v2` format and ciphertext key. All three use purpose keys
from the current Account content root. Missing current content custody yields
`re_link_required` at the cipher boundary. Malformed or unauthenticated v2 bytes
fail within that branch. Released `a1`, raw KV AES/secretbox, field-owned legacy
Settings and Automation secretboxes, and `enc-v1` secrets remain readable. An
untagged secretbox establishes integrity under the legacy key. Its purpose comes
from the trusted Home storage field. Structural admission requires a typed header.

The released 0.2 Action snapshot event can carry an `a1` envelope with kind byte
`9`. The server accepts that allocation on the released event shape and forwards
the ciphertext unchanged. The Account reader authenticates the Action purpose
before opening it. Current Action snapshot writers use kind byte `23`. Current
v1 and v2 qualified connected-account configuration envelopes use byte `9` and
retain that allocation in the general structural predicate. The ingress fixture
comes from the source commit tagged `cli-v0.2.26` and `server-v0.2.27`. Those
exact readers open nine of the 52 current domain vectors. The other domains
require current readers.

The Account write policy uses the `accountScopedWriteV2At` currentness fact to
select the E2EE format. A current Home returns an explicit null until the Account
switches. An absent field denotes a Home without this write-policy fact. The
currentness observation retains that distinction, and the admitted compatibility
path for an older Home uses the predecessor format.

The Home applies the same write rule to all 53 Account ciphertext domains,
including raw Account JSON KV. After rotation the writer must submit the current
canonical `pqc2:` frame with the expected domain byte. Existing ciphertext stays
readable through the Account's retained custody. Writers that use a resource or
invocation key seal under that key's own format. The Home rejects an Account
frame that differs from its current policy while holding the Account admission
fence. The conflict includes currentness at mutation boundaries that return
`account_scoped_write_policy_changed`. Account admission takes the exclusive
fence when it advances the policy, since ordinary content writes hold the
content fence through their mutation. On a policy conflict the ordinary
Settings writer refreshes its current baseline and reapplies pending edits through
the same bounded version check. An explicitly version-pinned mutation that
does not allow rebasing returns a conflict. The selected Settings and connected-service
re-seal uses the existing revisioned mutation owners after activation. A
recovery holder resumes the finite job through the scoped Account wake after
launch. It authenticates current Settings, nested secrets and sealed connected
credentials, preserving their current revisions and metadata through each CAS.
The Home accepts completion only under the Account transition fence when the
X-Wing recipient, Settings revision and complete inventory of live encrypted
credential revisions still match and the stored ciphertext uses the current
domain framing. It publishes one completion fact on the Account witness.
After recovery rotation, the selected job borrows the admitted current root
and reads the existing authenticated recovery history only when a selected
value cannot be opened with current material. On its first pass, the job
replaces an openable released credential and assigns its first revision in one
mutation. The Home compares the exact predecessor ciphertext and configuration
basis under the Account write fence. A credential that cannot be upgraded
keeps its ciphertext and provider identity. The job records Reconnect through
the existing health mutation before reporting the remaining work. For a released
credential with no revision, that health mutation also checks the exact stored
ciphertext and assigns the first revision. The writer activation switch and the
Account's v2 write policy must both be active. Ordinary KV opens preserve the
observed revision.

The encrypted External Action wire envelope is still version 2. Account-bound
request seals select their inner frame from the Home's Account write policy.
A switched encrypted Account sending to a foreign installation uses a fresh
Action invocation key in the existing invocation frame. The installation sealer
binds the key to the Home, requester, Machine, installation, request and exact
signed envelope digest. The key box holds only that binding and invocation key.
The requester keeps its Account content root. Credentials follow the existing
requester box and the ordinary approval record drops that box. The approval
keeps the sealed invocation key with the signed envelope until settlement. Only
the original installation can reopen it for the checked native child or approval
replay. The original installation checks a cross-installation Deploy child
before it signs. Home verifies the signed requester, original request, child
bytes and destination. The receiving installation uses that packet and checks
current placement, the candidate and operation. The requester device resolves
Action availability and approval policy from the Settings saved at the Home,
and seals that decision for the exact signed request.
The foreign custodian uses the sealed decision for that request and verifies its
own execution requirements. An Off or Ask saved after the request was sent counts
from the next request. A detached Run can keep that admitted authority for its
own lifetime. Actions that need the requester's C2 Settings or saved secrets
return a typed refusal when that material is unavailable.
Replaying a stored Ask after the person's Allow uses that Allow for the Ask's own root (matched by Action and
request identity), and the requester's Settings stay withheld. The stored request keeps its own sealed invocation key; packing the
requester's sign-in for the replay neither replaces nor renews it.
An Ask made in an Agent Session on that custodian's Machine has no root of its own. So the App or the CLI that sends the Allow reads the person's current Settings: an Action switched
off since the Ask is refused before anything is sent (`action_disabled`), otherwise the sealed decision names this one
Ask and its Action (`requesterPolicy.approvedAsk`). Both also carry the key of that one encrypted Ask, and send while
the Ask is still open: the Machine that runs it records the approval, so a refusal leaves the Ask open to answer
again. It counts only in the replay of that Ask, and an approval profile of the
Session is still applied. An Ask for a plugin's own Action carries no such decision.
An Agent Session's Machine RPC to that custodian's Machine already carries the
decision its requester's own host made with their Settings. The custodian's
Machine withholds the switched requester's Settings for that call, reads none
from the Home. A handler that needs those Settings returns
`requester_account_material_unavailable` with
`failureCause.nativeErrorReason: requester_settings_withheld`.
Starting a Session needs no readable Settings. The requester's client captures
its own defaults, including the approval profile it chose for that Machine, and
sends them with the request. The Session's birth and recovery then decide once
that this installation withholds those Settings. The Session reports
`settingsWithheld` and reads no Account Settings from the Home.

Its Agent follows the person's own Off and Ask choices. The App and the CLI send
them with each sealed request in the person's name
(`requesterPolicy.actionChoices`: the Action settings and their version, nothing
else from the Settings, and not which approval profile the person chose for each
computer). An Ask the person set for one computer or environment names its id. After the person saved a changed choice, their App or signed-in terminal
also tells one of their running encrypted Sessions on each such Machine
(`session.personChoices.follow.v1`, the same call as for the permission mode), so
it holds there at once. Where that call can't arrive, the choice comes with the
person's next request to that Machine, such as a message, a start, a Resume or an Allow.
Until then the Agent goes on under the choices sent last, also while the person
is away. The Machine keeps the newest version with each Session's protected
record, so it survives a restart. Once it knows
them, it takes newer ones only from a request made with the person's own Account
sign-in, not from an Agent, a Workflow or a terminal's own sign-in. While it
knows none, as after a restart, any request in the person's name brings them,
so a first start from a terminal, an Agent or a Workflow follows them too. The
sending computer reads them from the person's saved Settings; an Agent can't put
its own into a call. While no choices have arrived, the Agent can use only safe Actions
that only read, and ask its person a question. The person who owns that Machine
can see which Actions are Off or on Ask.

That Machine can't open the person's Project rows either. When the person opens
a Project, looks at or changes its setup, runs it or a Script, starts or restarts a declared service, removes a worktree (its clean-up steps run only with their own yes), lists, opens or restarts a
terminal there, lists or reads the databases of a Project, or starts a background Run on its own, their own device sends what the request needs with it (`requesterPolicy.projectRows`): the folders they
have on that Machine, and the setup choice, setup steps and secret references
saved for those Projects. It sends no folder names, no folders on other
computers and no secret values. A Script or a declared service also brings where
the person saved that this folder's work runs (`executionSettings`), which can
name their other Machines and Machine Pools by id. The request says
nothing about a folder whose saved place can't be read, and the Machine then
refuses the work instead of choosing a place. The Machine writes nothing to the person's
Account. It returns the opened folder (`accountRows`), and the person's device
saves it, only for that Machine. Without these rows an Open is refused before
anything is cloned or created. An Agent on that Machine sends none, so it can't
open a Project for the person yet. The person who owns that Machine can see what
was sent. The person's earlier consent to a repository's setup steps comes with
the rows as a digest of the reviewed steps (`trustedSetup`). The Machine works
out the digest of its own copy and runs the steps only when both are the same,
for that Project only. Otherwise it asks, and shows the steps, unless the person's
own Action choices, which their App sent there, say not to ask. It never uses its
owner's consent or choices. A consent the person gives there is saved by their own App.
A Session's start brings the consent too. A Session that runs there without the
person's sign-in can't ask: on a Restricted Machine, or when it was started with
an API key. It leaves out tools and setup steps that the person hasn't agreed to
before.

A plugin that runs there and needs something it saved in the person's Account gets
it the same way (`requesterPolicy.pluginData`). The plugin names the KV keys,
Collection rows and Saved Secrets with an Action that runs in the person's own App
(`execution.requestDataFor`, see [Plugin platform](plugin-platform.md)); the App
reads exactly those and sends them inside the sealed request. When the work there
changes a key or one of the person's own rows, the change comes back in the sealed
answer and the App saves it with the person's own sign-in, so the Home still checks
who may write. The App saves only what it sent, with the version it sent. If the
person changed it meanwhile, theirs stays, and they are told that the other change
was not saved. The person who owns that Machine can see what was sent, including
the value of a Saved Secret, and can return any value for a key or row that was
sent. A Saved Secret's value is not part of the answer and is redacted there like
every Saved Secret. One that somebody shared with the person is sent only when the
owner of that Machine can use it too. Plain Accounts and the person's own Full Machines send none of this.
Telemetry uses it for the saved Capture choice.
When the person's Agent there calls such an Action, the call becomes an approval
request, because no App request is open to bring the data. The person's yes in the App
sends it with the decision, for that one Action. The request itself holds no saved value.
The open App can answer automatically when the person's settings from the Home allow
the Action for the Agent. The running Session's owner record must name the same Machine
and installation key that the App uses to send the answer.

The list of declared services there is a plain read. It names the Session and the
id of the person's own Project for its folder (`workspaceRef`); the Machine takes
the folder from the Session's record and answers without the commands. A service
that is only in the saved Project setup, not in the folder's files, isn't listed.
On the page of the person's own Project no Session is named. The folder then comes from
the request. The person gets the list when they can manage the Machine, or when
they can use it and it has no separate users, so their own work runs in its folders.

A Workflow Run needs a key and account choices that the Machine doesn't have
either. When the person's Agent there starts a Workflow, the Machine signs
nothing and saves an approval request with the exact start and what the Machine's
owner gets (`requesterCredentialDisclosure`). `resolveApprovalExecutor` gives it
to the person's App, which starts the Run as the person's own start after their
yes. The question comes also when Workflow starts are allowed without one. A
terminal or a daemon can decline the request but not start it.

Same-Account Actions continue to use the Account's current frame. The SDK reads currentness
with its API token when it seals using Account custody. Machine, Runner and independent invocation keys keep their existing
frame. The receiver opens historical Account requests when it holds the
predecessor key. A reply authenticates the exact request ciphertext digest and
uses the request's inner frame. When predecessor custody is read-only, the
receiver refuses a predecessor request before it executes the Action.

CLI Account-scoped crypto takes current and predecessor material from stored
custody through one resolver. A rotated recovery key derives the current root.
The original Account content key, when held separately, can open historical
content and has read-only authority.

The ordinary Settings writer reads the Account policy when it admits its write
material. With switched policy it uses the held C2 for the outer Settings record
and authenticated nested secrets. A scoped v2 read keeps the stored ciphertext
intact and projects nested secrets through the existing device-local settings
storage format.

The 0.3 Account enrollment mutation admits the original signing locator, the
ML-DSA-65 verifier, the X-Wing recipient and the exact signed Machine cohort
under one Account fence. Fresh E2EE Home provisioning queues this mutation
once local credentials are committed and the app has painted. Explicit
recovery-key sign-in on an existing E2EE Account uses the Home's signed
recipient binding and checks it against the locally derived recipient. Without
a verified binding, the app or CLI attempts enrollment with the original
recovery credential for that Home and Account before completing sign-in.
The app also uses the Account identity already admitted during cold restore
and schedules needed enrollment after first paint.

The CLI uses an Account challenge scoped to the same Home and Account and
signs out the resulting present-user credential on that Home when enrollment
settles. It clears the credential from memory and reports a failed sign-out
beside the enrollment outcome. It persists terminal credentials after
enrollment. The Home can renew missing or invalid attestations for the same
initial verifier, recipient and immutable predecessor cohort when an original
signature still verifies that exact binding and the present user proves both
keys. A contradictory key or an incompatible retained binding returns
`recipient_key_unavailable` with `encryption_inconsistent`. Retained rotation
history rules out returning to the initial recipient even if its proof survives.
When the cohort changes during the first enrollment, a still-current client
can prepare and sign the new cohort.
`enroll_pq` stays refused for Plain Accounts. A Plain Account that signs in with
a recovery key enrolls its ML-DSA-65 signing key alone with `enroll_signing_key`:
the original key and the new key sign one binding of Home, Account, locator and
new key. Home stores that key and no content key, recipient or write policy, so
`Account.encryptionMode` and every content decision stay as they were. Currentness
reports `signingKeyEnrollmentRequired` until then, and the app, the daemon and an
explicit CLI recovery-key sign-in act on it. A repeat with the same key succeeds;
another key is refused. Accounts without a recovery key never get the field.

For a Plain Account without a recipient, `prepare_pq_enrollment` replies `ready`
with the enrollment facts and the signing key it already has, and the
Account's first conversion to E2EE admits the full enrollment inside the conversion.
That admission requires no recipient, no recovery history and no predecessor
reader, and it refuses a candidate that names one or changes the signing key. An
Account with a signing key signs the conversion with it. Turning encryption off
keeps the keys, so turning it on again uses the same signing key.

Issued 0.3 Account proofs explicitly name Ed25519 for bootstrap or ML-DSA-65
for an enrolled Account. The signed input includes the Home audience, locator,
route purpose and credential role, plus the operation binding where required.
Explicit recovery tries ML-DSA-65 first and can retry a generic proof refusal
with a fresh Ed25519 challenge for an unenrolled Account. Held password-unlock
challenges are redeemed with the suite admitted at unlock. Keyed OAuth reset
uses the fresh Account proof and schedules enrollment after credential commit.

The 0.3 development upgrade uses one slot per own persistent Machine. The
automatic path starts from a current predecessor sign-in and the exact installation
in the immutable signed Account enrollment cohort. Being in that cohort doesn't show
that a computer already holds the Account's key. The
request therefore carries `accountKeyProof`: a MAC over the exact request, made with the
Account's 0.2 content key. Every computer paired under 0.2 stores that key, a trusted
device derives it from the recovery key, and it isn't sent to the Home. The MAC covers the
Home, Account, Machine, installation and X-Wing key, so a copied proof is refused.
`sealMachineContentRootDeliveryV1` is the only place that checks it, before it seals
anything; a missing or wrong proof gets no delivery. The Home stores the proof but
can't check it. A computer replaces its own waiting request when that has no proof. A
computer without the 0.2 content key has to be paired again. The recovery holder seals
the current content root to the installation's X-Wing key. The daemon fetches
the capsule from its exact Machine upgrade route with the installation HTTP
proof. The delivery carries its own `accountKeyProof`, under the same 0.2 content
key and a separate domain, over the request ID, the Account's X-Wing key and the
capsule digest. `openMachineContentRootDeliveryV1` requires this proof before the
daemon saves anything, because a computer that holds only that key can't verify the
enrollment itself. The daemon then persists the root before signing its
acknowledgement.

Both proofs are only as strong as the custody of the 0.2 content key, so don't add a
path that hands it out. A computer paired under 0.2 and later sold or lost keeps that key
and can still read everything sealed under 0.2; the person removes that computer and
replaces their recovery key, which also ends automatic delivery. The server keeps the
acknowledged installation binding and removes the capsule and delivery proof.
The hardened terminal claim or a current local recovery proof can establish
the same ready fact without a capsule. A released Machine that holds the
original recovery key can authenticate through the Home's Account Key Challenge,
store its current terminal sign-in, and register it against the same Machine
and installation before acknowledging readiness. An encrypted recovery-key
login uses the Account proof to acknowledge the registered installation before
discarding the entered recovery key, whether it registers a new Machine or
re-pairs the existing one. While activation is off, the daemon skips the
upgrade route on reconnect. When this upgrade is available,
Account Settings → Devices names the computers still holding up the switch.
When the Account first enrolls its new keys, the Home waits for eligible
0.2 installations used within the previous 30 days. A computer included at
enrollment can sleep longer and still upgrade automatically when it reconnects.
A computer last used more than 30 days before enrollment, or without a recorded
installation identity, needs pairing to get the new key. Run
`happier auth login --force --keep-machine-id` and pair from the same
Account to keep the computer's identity, files, and Sessions.

The server admits only Full installations to the Account content-root slot,
the predecessor enrollment cohort, and the write-switch readiness census.
Existing Machine rows default to Full. A Restricted row cannot read or update
an upgrade slot even if an old capsule is still stored.

The installed Ed25519 registration proof also binds the X-Wing public key
derived from the existing per-installation seed. Registration stores the
recipient independently of the optional upgrade request. Exact prepared birth
and signed Session spawn admission carry the recipient beside the installation
ID and Ed25519 key. The ordinary Machine census omits the X-Wing key. This
prepares installation-addressed delivery in 0.3. Separate Send writers remain
held until their requester-child reader is verified on the carrying cut.

The write switch depends on the full eligible reader set. An offline reader
without a key can hold it open even when the automatic cohort is empty.
One Account-fenced owner evaluates completion after enrollment, durable
acknowledgement, withdrawal of a Machine or sign-in (one device, the legacy
sign-in group, or every sign-in at once), or reversible replacement of an
eligible reader. Undo keeps the Account policy committed. The replacement
transaction takes the Account admission fence before changing the reader set.
The completion owner records write activation in `accountScopedWriteV2At`.
When an L-only predecessor is restored after the switch, legacy registration
requires a new Machine sign-in. An installation with an exact durable
acknowledgement can still reconnect with its existing custody.
Explicit re-pair binds the first live sign-in for a restored Machine with the
same verified installation, including a released installation with a null
sign-in selector. The new sign-in must be current in the transaction. The
existing direct ACK still establishes current-root readiness independently.

Review publication identities, review mutation commitments, deployment create
commitments, Automation evidence equality keys, and plugin collection identity
tags retain the released inputs and legacy key. A party that recovers that key
can test low-entropy inputs against these tags, including newly generated tags.
Keep credentials and other secrets out of their inputs, including plugin-defined
collection identities.

## Key-value store
- `UserKVStore.value` is intentionally opaque bytes encoded as base64 on the wire.
- `kvMutate` expects base64 strings; `kvGet/list/bulk` return base64 strings.
- Each domain using KV owns its content contract. For example, Todo owns its explicit
  plain/encrypted envelope; KV must not guess by attempting decryption. Raw Account
  JSON consumers share the [Account-KV cipher owner](#raw-account-kv-cipher-03-development).

The development `todo.*` and `workspace:*` namespaces share the Account JSON KV
write policy and transition fence with the Task label palette, Voice transcript
epoch, external Session backfill markers and legacy Session checkpoint and candidate
pages. Protocol defines the same key sets for raw Account ciphertext write admission
and conversion. Ordinary writes to every participating key match the incoming
value to the persisted Account mode under the transition fence. The transition
validates the complete active census and exact per-key versions.

The `todos` directive includes the palette alongside the private index and Task
rows. The optional `workspace` directive includes the remaining controls alongside
shared open tabs, per-device/window handoffs, SCM reviewed marks and Coach
suppressions. Omitting that directive asserts the entire set is empty. The App
reads exact controls in one KV bulk request and pages the existing KV list under
the captured Home and Account lifetime. It rejects repeated keys before submission.
A bare prefix remains opaque and advances the page cursor without joining the
conversion inventory. Versioned tombstones stay intact. Exact lost-response replay checks the committed
versions and bytes without writing.

Development Follow rule definitions use the existing reserved Account KV owner,
not generic KV access: `@happier/account/session-follow-rules/v1/` contains
Account-private rows with an immutable receiver and explicit
`{t:'plain',v:definition}` or `{t:'encrypted',c}` content. The encrypted purpose
is `account_session_follow_rule`; its payload binds the rule id, receiver and
definition. Plain Accounts use no client Account encryption material. An
unavailable key, wrong mode or invalid binding is unavailable, never an empty
rule set or a reason to reinterpret encrypted content as plain.

Rule matching stays with the authorized Account evaluator; the Home does not
open encrypted definitions or receive their private policy maps. Its existing
Pending-to-Message admission receipt keeps rule references for internal
currentness and progress checks. Neither shared transcript projections nor native
materialization disclose those references. Native Follow reads, key preparation
and acknowledgements use the exact destination and admitted `localInputId`, with
only the public original occurrence and merged delivery intent projected out.
Execution on a granted Machine does not grant that Machine's native publisher
access to the Account's private rule definitions or identifiers.
New private witnesses are authored under the receiver Account's own credential,
including when its Session runs on another Account's granted Machine. The existing
Account Pending ingress retains an Account admission receipt; it does not impersonate
the Machine or turn the custodian's hosting credential into private-rule authority.

The optional `sessionFollowRules` participant extends the same one-shot Account
transition. It requires the complete active-rule census, expected authoring
versions and target-mode contents; omission asserts no active rules. The
existing reserved-row CAS, transaction, replay check and final Account mode
writer remain authoritative. Progress-only writes preserve the public rule
authoring version; physical KV revisions remain internal CAS state for live rows. A mode
conversion advances the public version once and preserves source progress;
reserved null tombstones are not resealed. The UI captures the same Home/Account
lifetime for census, opening, resealing and exact returned-result admission.

The authenticated Account can still read or remove its private definition after
a Session receiver is deleted; this grants neither Session content nor delivery
authority. Creating or updating a Session receiver requires current same-Account
admission. Removing a rule compares both its stored receiver and expected
authoring version before mutation, so approval for one receiver cannot delete
another receiver's route. Deletion returns the acknowledged tombstone's opaque
CAS version for Undo; it may jump after progress-only writes. Restoration uses
that exact version at the same rule writer, not a separate restore path. These
are development contracts; composed validation
and loaded-runtime availability are tracked by the coordination program.

Personal WorkBoards use the development Account JSON KV record
`workspace:work-boards:v1`; they are not the Session-owned widget Board records.
The existing Workspace namespace inventory opens and reseals this JSON record
during an Account-mode transition without interpreting its Board document.
The protocol Board record port owns semantic intent reconciliation and per-key
version CAS for both the optimistic UI queue and UI/CLI Actions.

Session drafts reserve a typed `UserKVStore` key prefix instead of exposing their rows through the
generic KV API. The draft routes carry an explicit content envelope and enforce its owner:

- a new-Session draft follows the Home's Account encryption mode and admitted
  write format. The app reads retained predecessor drafts through authenticated
  recovery history;
- an existing-Session draft follows that Session's fixed encryption mode and, in E2EE mode, uses
  the Session data-encryption key;
- raw attachment bytes, local file handles and URIs, credentials, secret values, and local
  presentation state are not part of synchronized draft content.

This keeps one draft document and synchronization contract without weakening the different key
ownership of Account-scoped and Session-scoped data.

In 0.3 development, the shared composer attachment owner separately preserves device-local
source recovery records, scoped by Home, Account and draft occurrence. They use the existing
device-local secret key and encrypted-string envelope, not Account or Session E2EE material.
Native mobile uses SecureStore-compatible punctuation in that key's storage name;
browser and desktop names and existing encrypted envelopes remain unchanged.
Capture images, frames and recordings retain only native file references and re-read saved
files on reload; other native attachments retain their URI, while browser/pasted bytes are
sealed once per immutable source in the existing local record store. A small sealed index
retains source order; additions seal only new sources, and removals drop their index entry and
envelope. Each source envelope binds its draft occurrence and attachment id. The reader still
accepts single-envelope records created by the earlier development writer; new writes use the
per-source format. None of these sources enters synchronized draft
content. A missing source remains an explicit, unsendable attachment with a re-attach message;
an unreadable encrypted record is preserved and reported rather than replaced with an empty draft.

Snapshot hydration distinguishes a temporarily unavailable existing-Session key/context from an
invalid envelope or payload. It may skip only the unavailable Session record while continuing to
materialize other Account drafts; malformed or mode-incompatible content fails the snapshot so it
cannot be silently classified as a local key-loading condition.

In 0.3 development, recovering an existing-Session draft demands its scoped Session
mode and cipher, not full Session content. The canonical exact reader can initialize
that encryption context after its ordinary access, key and currentness checks,
without opening owner metadata, decrypting metadata or Agent state, or publishing a
Session entity. Its strict Session batch demand explicitly sets `includeTurns:false`;
ordinary full snapshots still require their turns projection. The shared typed read
owner distinguishes these parts in its demand key, shares only pending parsed
transport observations, and leaves access, mode/key admission and publication with
each caller. The active Drafts group requests the New Session collection. The Sessions
viewport uses the exact `sessionIds` selector on `POST /v2/account/session-drafts/list`
on its active Home. The selector returns current Account-private records and tombstones
for readable Sessions by exact key. Only returned drafts with content can demand Session
encryption context. The same access decision governs individual reads. Cold Account restore
rearms pending messages by their durable Session addresses and retries locally retained draft
writes independently. An exact editor prepares its own draft without waiting for the collection.
Unavailable context fails closed without publishing a locked Session shell.

The daemon's Guard and Worktree checks use `GET /v2/sessions/:sessionId/draft-presence`.
A signed-in Account with Session read access receives `{ present, updatedAt }` for its
private Session and Run drafts in either encryption mode. The timestamp includes clears
and is null when no draft row is retained. A restricted runtime receives only
`{ present }` for its admitted Session. A daemon that cannot get a timestamp-aware
answer treats draft state as unknown.

Session recipient-envelope preparation uses that same context-only exact reader
and its admitted opened Session key; it does not fetch unused turns or open the
same transferable envelope a second time. The singular reader retains its
Action-authenticated and opaque-transport GET paths where a batch is not admitted.
Missing or unavailable legacy material remains unavailable, and captured Account
currentness, credentials and Session-generation retirement still fence the result.

In 0.3 development, the exact-Home native alert context supplies the derived
Session SELF wrapping key when Account custody can derive it. After rotation,
the app derives that purpose key from the current Account content root. A
pre-rotation Session can be enriched only when its matching opener is already
available in the admitted extension context. Session collaborators can receive
plain and 0.2-format previews with transcript access and device preview permission.
Shared OTHER envelopes produce a generic notification. The running app opens them
with its exact recipient context.

## Account-mode transition status

The Home's Account encryption transition fence admits the Account and reads
its currentness in the same transaction. Server callers that consume the
Settings document or its revision explicitly request that projection.

The 0.3 development conversion covers live, Account-owned Machines, including
offline Machines. The Home excludes revoked and replaced rows from both
transaction coverage and replay verification. Their stored contents and
versions remain historical. When the client cannot open a live Machine's
key envelope, conversion refuses before changing modes. Account Settings
identifies the Machine and directs the person to pair it again or remove it.

When converting shared Artifacts, Discussions or Tasks to E2EE, the client uses
the existing recipient readiness summary over the authorized census for each
new data key. Account Settings reports when some readers did not receive a wrap
after the conversion commits. The first-key continuation carries only this
notice flag beside its existing local custody.

In 0.3 development, retained Settings history participates in the same atomic
conversion as current Settings through `settingsHistory: { items }`. The existing
client conversion owner pages the initiating Home's history inventory, opens each
explicit source envelope with the recorded Account mode and existing source
material, and reseals its raw document with the `account_settings` cipher for the
target mode. Historical documents do not acquire current Settings defaults or lose
retained roots. A Plain source needs no client encryption material; the existing
first-key flow supplies the target E2EE material.

The Settings transaction checks complete version coverage, exact expected source
envelopes and target mode, then replaces each snapshot's representation by CAS.
Snapshot ids, versions, timestamps and ordering remain unchanged; history is never
purged by conversion. The server opens only Plain/server-at-rest storage and never
decrypts client E2EE. A corrupt or mixed-mode row fails closed with a typed refusal
before conversion commits. Client-side history restore continues through its
existing classification and canonical Settings writer. Exact lost-response replay
verifies the complete converted history without writes. History uses the existing
migration paging and the Home’s HTTP request body limit, with no extra snapshot
count limit.

Plugin declarative Settings, Account KV and Collections participate in the same
mode change. The client uses their existing content envelopes and writers. The
Home checks every live Settings and KV revision and every replaced Collection
row revision, including relocated tombstones, in the same transaction. The
client relocates marked row IDs and projections from the switching Account’s
inventory. A whole string in a private Collection payload follows only if it
matches a marked ID or projection in that inventory. Inbound shared references
keep their source Account’s address. Settings keep Saved Secret references. Plain Accounts hold Saved Secret payloads separately in Home-sealed
storage. A pending plugin webhook delivery with a retained payload blocks the
switch until the queue drains.

Account mode changes go through `POST /v1/account/encryption/migrate`.
The Account encryption PATCH accepts only key enrollment operations.
In 0.3 development, a mode switch converts Artifact heads and saved versions
in place. It advances the header version so readers refresh and pre-switch
edits conflict. Each body keeps its version number, writer, and edit time.
Provenance stays bound to its own body version. History and retention are
unchanged. The existing storage budget applies to the converted bytes, including
any change from sealing the content.
Hosted Data View consent is withdrawn by the switch. New consent can publish
from the same body version. An edit still requires consent for the newer body
version.
In 0.3 development, the Account holding a Deployment Version converts its
stored content even after the author loses deploy access or the Environment is
deleted. When switching to E2EE, the App requests the Version's current
recipient bindings from the existing migration inventory. The Home uses the
Version publication's Project audience to validate the replacement envelopes.
Ordinary reads and recipient census keep their deploy access rules.
A mode switch uses the existing pending Deploy cancellation in the same
transaction for Environments owned by the Account. A waiting intent uses the
Environment's Artifact content mode, so a new Deploy captures the intent again
after the switch. When the Environment's content head moves, its revision also
advances so a Hosted Events body prepared under the old key conflicts. Team
Environments keep their own custody. The switch also
withdraws the Account's hosted Workflow arms through the existing withdrawal
owner.

Account mode and Session transcript mode are separate: an Account transition does not
re-encrypt Session messages or change a Session's persisted `encryptionMode`.
Layout-1 owner metadata is different because its owner envelope is Account-scoped and
must match the Account mode.

Discussion Account conversion includes guest reactions on retained public
Artifact review messages in its census, transaction and replay check. The
replacement keeps the same guest grant and validates its census separately
from authenticated reactions. Owners can still read review history from an
expired ordinary link.
Active links and retained Cloud Design publications keep their conversion
refusal.

The development whole-Account erasure integration checks initial authority and ownership
before it uses the existing disable/revoke, idempotent object deletion, and then row
deletion in committed steps. Retirement itself ends other
people's access, including Session, Artifact, shared-folder, Discussion, Machine and saved-secret grants
and public links, so it stays ended when object deletion has to be retried. Grants for
content that qualifies to pass to a continuing Deployment Team survive that transfer.
The [deployment erasure owner](deployment.md#account-erasure-03-development)
also checks retirement and dependency closure before retirement, then purges its
private graph in the first row-deletion step, after blob deletion and before Artifacts and Machines.
Public-profile withdrawal commits with terminal disable before external object deletion.
Pending physical cleanup retains object locators while the public edition is already
withdrawn. Self-erasure records the admitted intent at retirement so the
existing retention sweep can resume the same erasure owner after interruption. The Home
deletes stored envelopes and objects by their server-owned locators without opening
encrypted content. An administrator erasing an Account still passes initial administrative
admission, and a later administrative retry requires current authority.

Every active Account-owned new-Session, development Project Open, Discussion or
new-Discussion draft participates in the incumbent atomic Account mode-transition
request. Existing-Session drafts do not participate: their envelope remains bound to the owning
Session. A missing or incomplete draft census, a revision mismatch, or a wrong target envelope
aborts the Account transition without partially changing the mode.

Development Account authoring memory participates in that same atomic request through
`authoringMemory: { items }`. The client reads the complete active reserved-row inventory
at the initiating Home, opens each row under the persisted source Account mode, and reseals
it for the target mode with the existing Account blob cipher and its `authoring_memory`
purpose. The server checks source mode, complete key coverage, target envelopes and exact
row revisions before applying the existing KV CAS. Tombstones contain no private content
and are left unchanged. A mismatch aborts the entire switch; row existence alone is not a
refusal. The success response returns the committed rows, and exact lost-response replay
checks their revisions and envelopes without writing or publishing changes. Missing E2EE
material or an invalid row binding fails closed before the client submits the switch.

Development private Project rows use `projectRows: { items }` in that same atomic request.
The explicit row grammar covers Home-qualified accepted refs, the Account relationship graph,
and Home-qualified Project organization. The client reads the complete remote census, opens
each payload bound to its row key, and reseals through the `project_account_row` Account cipher
purpose. Plain Accounts require no encryption material. Source mode, complete coverage,
target mode, and row revisions are checked before commit; malformed or mixed source content
refuses the whole switch. Row CAS advances storage revisions while preserving semantic ids,
relationships, Project organization, and tombstones. Exact replay validates committed rows
without writing.

The development draft V2 contract includes new-Session authoring and agent-free Project Open
documents that released strict V1 cannot generally preserve. Such Account transitions select `sessionDrafts: { v: 2, items }` and receive
`sessionDrafts: { v: 2, records }`, including on exact lost-response replay. The same draft service,
Account cipher, revision CAS, and document reconciliation owner serve both versions.

The current moving `../0.2` predecessor has one deliberately narrow new-Session bridge. A
representable exact-Machine target is projected with predecessor-visible `serverId` and `machineId`
mirrors carrying the canonical target mutation identity. A predecessor text-only edit leaves those
mirrors unchanged, so the successor restores the exact target and its informational Pool origin.
When the predecessor deliberately changes or clears the Machine target, the successor reconstructs
that exact predecessor choice and clears the old Pool origin. Missing, partially changed, malformed,
or otherwise ambiguous mirror state is unusable; it never silently revives the retained target.
Temporary-computer and every other non-representable target remain V2-only and are not downgraded.
Plain and E2EE drafts use this same reconciliation contract, with only their existing content
envelope differing. This bridge preserves the one canonical draft owner; it neither widens released
V1 nor creates a second compatibility writer. An incapable request still cannot overwrite V2
content. Run drafts remain Session-bound and excluded from the Account transition.
First-class Home Discussion and new-Discussion drafts are Account-owned V2 documents;
their addresses are `discussion/<encoded-id>` and `new-discussion`, independent of a
Session anchor. They use the Account draft cipher and are not retired when an anchor
Session is removed. Earlier Session-addressed Discussion drafts remain stored but are
not read by these new addresses.

Conversion and exact replay use the canonical draft address ownership classifier,
including both Discussion address families. Session and Run drafts remain excluded;
an unknown reserved draft row fails conversion closed rather than being silently
left in the old Account mode.

Approved amendment `PLAINTEXT-ACCOUNTS-2026-07-30.7` adds one request-size-bounded
`sessions: assert_empty | migrate` directive to the existing Account transition.
Each migration item covers exactly one active or archived layout-1 Session and
carries `sessionId`, expected layout `1`, the exact source and target owner
envelopes, and the source owner display envelope when the inventory exposes it.
The App seals the optional target `ownerDisplay` from the already-open full owner
document using the owner-display projector and target Account mode. The canonical
request binds both display leaves. The Home uses Account-first lock order and
keeps the exact stored owner metadata and display projection in the rewrite
condition. It rewrites the owner leaves, publishes the Session change and rolls
back the Account switch on conflict. Metadata and Agent-state versions can
advance while the inventory is open. Both the switch and its replay preserve
shared Session writes and pending questions when the owner leaves still match.
Session mode, keys, sharing, lifecycle and archive state stay intact.

That same update preserves validated current shared display bytes and outer
linkage, replacing the owner leaf or removing it when no producer was supplied.
An unavailable whole sidecar remains unavailable rather than blocking readable
full-content migration or its exact replay. Valid current display still requires
the exact target owner leaf on replay; malformed target envelopes or incompatible
target Account modes are refused. This is development source, not live release
certification.

The Session directive has no separate item-count ceiling. The Home’s HTTP request
body limit bounds the transport payload. The server compares the complete owner
inventory and commits all Session rewrites inside the same Account-mode transaction.

For a truly keyless Account, `.7` requires fresh GitHub/OIDC/OAuth/mTLS
reauthentication through the existing external-auth challenge and identity-proof
owner before the first E2EE key may be attached. A stored Happier bearer, a proposed
key signature, or a client/server nonce alone is insufficient. The proof is
short-lived, single-use, and bound to the Account, external identity, and canonical
migration request.

On 0.3 development builds, the App requests mTLS first-key evidence from the
saved Home’s approved HTTPS gateway. It verifies the Home identity at that address
before sending Account credentials. The migration and any code redemption use the
initiating Home’s ordinary authorized connection. For loopback Home addresses,
resume checks the saved credential scope and keeps the captured transport address.

Exact lost-response replay canonicalizes the request once for signatures and fresh
reauthentication. The raw digest is not placed in the client-visible change stream;
the server stores only a domain-separated master-secret binding in the existing final
account/self `AccountChange` hint. Only the identical request at the exact committed
post-state returns read-only success; missing, pruned, overwritten, stale, or
mismatched evidence fails closed. There is no receipt table, worker, second replay
owner, raw-request storage, or offline equality oracle for prior plaintext.

Current source implements the `.7` active-plus-archived Session directive,
fresh GitHub/OIDC/OAuth/mTLS first-key authority, canonical request digest, and exact
read-only server replay. The UI owner/callback/storage boundary retains one bounded,
expiring, server-scoped continuation and retries the exact stored request before
starting fresh authentication. Authoritative E2EE Settings hydration performs one
bounded retry without a new challenge; credentials persist before custody clears.
The strict literal `migrationSubmissionAttempted?: true` marker is persisted with the
pending handle before the first POST, and a failed custody write produces zero POSTs.
Only a definitive first-submission 4xx except 408/429 may clear custody; ambiguous
transport/5xx/408/429, commit-observed/post-persist, and every later failure retain it.
The root-independent final rerun is green at 45/45, direct UI TypeScript 7 is green,
and the scoped diff check is green pre-gap evidence. First-key resume now owns one
exact POST per resume with hidden API backoff disabled only for this path; marked
active-server mismatch retains custody before rejection with zero POST/persist/clear,
while unmarked mismatch keeps prior cleanup. Module-local mutation serialization and
bounded primary→legacy→global lookup close the stale-state race and legacy-reader
omission; root-independent evidence is 67/67 including exact concurrency, direct UI
TypeScript 7, and scoped diff green. Cross-tab/worker serialization remains a platform
residual. Approved amendment `.8` guards ordinary logout and different-token
replacement before mutation, keeps successful same-token recovery signed in for
recovery-key backup/copy, and permits credential destruction only after
warning-backed exact abandonment removes the observed marked record. A clear failure
preserves credentials; 401/token invalidation is not abandonment. Amendment `.9` is
the current approved contract and extends these `.8` outcomes. The
[canonical plaintext-accounts plan](../.project/plans/happier-plaintext-accounts-keyless-external-auth-and-account-data-envelopes-2026-02-23.md)
owns mutable execution status and exact QA evidence. No source result alone activates
the transition.
