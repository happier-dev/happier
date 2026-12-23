# Encryption and Data Encoding

This document details how plaintext and E2EE account/session data is represented, how
encrypted blobs are structured, and how those values map onto protocol fields. It is
based on the canonical mode-aware domain owners, `apps/cli/src/api/encryption.ts`, and
the server routes that accept/emit these values.

For transport and event shapes, see `protocol.md`. For HTTP endpoints, see `api.md`.

## Iroh transport encryption (unreleased 0.3)

Two native Iroh peers use `X25519MLKEM768` (X25519 plus ML-KEM-768) for
TLS 1.3 key exchange across either a direct path or a relay. EndpointId
authentication uses Ed25519. The stock `iroh-relay` 1.1.0 listener terminates
its own TLS with classical key exchange (its build selects the ring provider);
that outer connection carries routing and discovery traffic, and the native peer
handshake stays hybrid inside it. The native transport reports the
negotiated group once per authenticated connection in its Iroh diagnostics.

Browser-over-Iroh uses classical key exchange, including for Iroh-only
Homes. The protected browser transport is HTTPS on an ingress that
negotiates hybrid TLS. The client-to-peer hybrid exchange protects recorded
native Iroh traffic. Account content encryption has its own policy.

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

## Link preparation routing (unreleased 0.3)

An encrypted Link request exposes its Environment id as routing metadata through
`deploymentLinkEnvironmentId`; provider configuration and prepared content stay
sealed. The opener checks that selector against the private input. Home derives
the Environment's owner from canonical admission and signs both facts, confining
the controller's preparation reads to that Environment and owner. This grants no
access to other scopes the requester can read. Persisted `Account.encryptionMode`
continues to decide plain versus E2EE handling; this metadata neither supplies
Account keys nor changes content-envelope parsing.

The opener's closed host-local failure-purpose union includes
`deployment_link_admission` for a Link selector mismatch, alongside
`deployment_native_admission` for native metadata. These diagnostics preserve the
opaque public refusal and never include opened content.

Link content publication derives one Artifact id from the signed Home, requester,
invocation, envelope digest and admitted Environment. The delegated publisher can
create that Link Artifact and prepare its keys and admitted Team grant; it cannot
replace another Artifact or grant a different Team access. Publication uses the
Artifact owner's create idempotency, preserving an existing content head.

Link's provider-conflict comparison may also read the private content referenced
by live Links in the signed owner's inventory. The inventory owner supplies the
same persisted scope predicate for headers and content references. This read-only
purpose grants no Artifact mutation or access-grant inspection; ordinary Artifact
access and Account-mode disclosure remain authoritative at the content route.
The same purpose permits the admitted Environment's content read for declared
failure-observer setup after Link persistence; sibling Environment content is
outside that purpose. Observer setup failure preserves the successful Link and
returns a content-free `failureObserver` diagnostic rather than replacing the
persisted effect with a failed receipt. A returned child refusal retains its
typed Action `errorCode` alongside the canonical `failureCause` (phase and HTTP
status). The Action code is not filtered through the native exception-code
allowlist; exception messages and provider response bodies remain excluded.

The declared failure-observer setup child retains its qualified Action identity
and signed `platform-failure.setup` review role. Its HTTP purpose permits only
GETs of the admitted Environment and this invocation's derived Link Artifact.
It consumes the existing Link preparation scope; it grants no sibling content,
Artifact mutation, or generic reviewed-child authority. The ordinary Artifact
route still decides requester access and persisted Account-mode disclosure.

Review birth and settlement use a per-Review data key, wrapped for requester Account reading and sealed to the Machine installation's X-Wing key; the daemon receives no Account content root.

## Material entrusted to a shared Machine (unreleased 0.3)

Browser login import uses private Machine RPC for selected native cookie values;
public Action operands and results contain selection and outcome metadata only.
E2EE Machine RPC protects these values from Home, while Plain transport is
server-readable. Source and destination can be different Machines. Native source
enumeration/reads and destination insertion require Manage on a shared Machine.
The selected managed profile owns imported browser state and its existing purge
lifecycle. The Session agent and anyone who can drive that browser can use the
imported logins; this feature does not isolate them from same-UID processes.
See [Browser login import](actions.md) for the current development adapter scope.

On macOS, managed Chromium launches use `--use-mock-keychain` in headless and
window presentations, including persistent profiles. Chromium's cookie encryption
then uses its fixed mock secret instead of the person's login Keychain. Imported
cookies and other data protected by that secret therefore rely on the profile's
filesystem permissions, OS account isolation and disk protection for confidentiality
at rest; possession of the profile bytes is sufficient to decrypt them. This does
not change the explicitly selected native-source importer's OS authorization.
Existing managed cookies encrypted with a real Keychain secret may require a fresh
sign-in or import; launch does not read that secret or migrate those records.
The flag does not disable native certificate-trust queries to Keychain.
Linux and Windows keep their existing launch arguments and platform storage behavior.

Account encryption mode governs storage envelopes, not confidentiality from the
computer selected to execute work. The enrolled Machine owner administers its
daemon and trusted Session runner and can inspect keys and selected credential
material actually delivered there. This remains true after separate member OS
identities are introduced; it does not imply automatic access to every
credential in a member's Account. Removing access cannot retract bytes already
obtained.

This paragraph doesn't apply to a Session start by an Account with post-quantum
enrollment. A person who starts a Session, Workflow or external Action on another
person's Machine hands that Machine their device bearer and, for an E2EE Account, the
Account content key pair (`encryption { publicKey, machineKey }`): the same shape
a QR- or terminal-paired device holds. The host daemon persists exactly that in
its `requester-session-credentials/` custody. A device that holds the Account
recovery secret derives the content key from it through
`resolveAccountContentSecretKey` before sending; the recovery secret itself never
leaves the device, because it signs in as the Account, survives "Sign out
everywhere" and has no rotation. The two producers are
`serializeRequesterAccountCredentials` (app) and `encodeRequesterCredentials`
(CLI). The content key still opens all of that person's E2EE content, and the
bearer acts as that device until it is signed out. Historical content sealed
directly with the recovery secret (envelope-less Sessions from recovery-secret
CLIs, pre-0.2 fallback-key Settings secrets) does not open on another person's
Machine, as for any paired device.

The app and CLI project the bearer and predecessor content key pair for
predecessor Session custody. The Account content root stays with the Account
credential.

The CLI may carry a rotated credential's current content root and recovery
locator in an installation-sealed `rotatedContent` envelope only when the
destination installation is verified to belong to the same Account. When an
Account with post-quantum enrollment starts a Session on another person's
Machine, its bearer, content key pair, content root and recovery locator stay on
its own devices. Its device seals that Session's data key, the Agent entry and
the launch profile to the Machine's installation X-Wing key, and delivers
selected secrets as Session secret grants. The Machine uses its own sign-in with
the signed start. Handoff, Workflow, Agent-started, detached and other work there
that needs Account content is refused with `pq_account_foreign_machine`. The sealer also refuses a
missing or mismatched installation key pin. For rotated custody, the CLI
authenticates the key through SELF-wrapped Machine content or, when the Machine
DEK is OTHER-wrapped, through the Machine's `installationKeySelfBindingV1`.
The Machine's daemon writes this optional binding during registration, on
restart and when it saves a content root it received while running. It contains a SELF-sealed, versioned digest of the Home, Account,
Machine, installation and Ed25519 public key, under a dedicated wrapping purpose.
The requester verifies it with its own content root and the exact seal recipient.
Home clears the binding on installation key replacement or a switch to Plain.
Missing or invalid OTHER bindings refuse with `installation_key_unbound`.
Restart the Machine's daemon to publish its binding, then retry.

A compromised Home can replay older SELF-wrapped Machine metadata under the
same content root. If it names a replaced installation and someone still holds
that installation's private key, the replay can direct a seal to that key
even if the old installation never held the current root. Content-root
rotation invalidates evidence sealed under the previous root.

The host refuses requester bootstrap and custody credentials that carry a
recovery secret. Custody files from earlier 0.3 development builds can still
contain that secret on disk. The host rejects those records when it opens them.
Discovery skips those records and continues to find usable custody on the Machine.
After the Machine owner removes a stale record, the requester can supply fresh
credentials on the next Session or Action.
The custody store removes the separate development-era records with a content
root inside the predecessor key pair when it encounters them on a normal read.

Before UI or CLI Workflow trigger authoring prepares or seals requester custody
for another person's Machine, the shared Machine access owner requires an
explicit `full` effective access class. A present row with Restricted or missing
access class returns `access_denied` unchanged through the Workflow Action failure projection;
no bootstrap is delivered. An absent Machine keeps the existing unavailable
result. Own-Machine authoring needs no custody delivery. Removing or disabling
a trigger never delivers credentials; the receiving daemon retires its custody
from the Account change stream and reconnect reconciliation.

MI-1 uses the shared `happier-agent` UID for members and the owner's isolated
Agent. Direct-delivered keys, selected Provider credentials and readable Session
MCP context can be copied between processes using that UID. Protection of
daemon-private source files is therefore distinct from confidentiality of
material selected for an Agent. Full Account confidentiality and cross-member
selected-material separation are not MI-1 guarantees; MI-2 owns the separate-user
and private-checkout boundary.

The shared-Machine Direct-delivery selection and existing review must explain
owner visibility and this peer visibility before delivery. They consume the
canonical Machine-authority presentation: desired policy, unknown/stale state
and setup in progress cannot establish member separation. Current effective
isolation still names `happier-agent`, so it retains the peer warning. Separate
member identities may remove only that warning when actually observed; owner
trust remains. Neither this disclosure nor OS separation changes explicit
plain/E2EE envelope admission or authorizes borrowing custodian credentials.

MI-2 development adds explicit reviewed per-member provisioning and an own-only
execution-protection read. It must not equate desired policy, a retained UID
binding or an existing OS account with effective separation: the native launch
and private consumers must work under that member. The explicit reviewed
template also selects a separate derived identity for the owner's Agent;
owner-person access and the named legacy owner transition remain distinct.
Historical enablement is
not consent to create users. This in-progress wiring has not yet established
the composed Linux confidentiality guarantee; the Machine-owner disclosure
and any unresolved shared-user peer warning remain required.

## Environment installation grants (0.3 development source)

Production telemetry extends Environment routing metadata with nullable
`telemetryMachineId` and `telemetryTokenHash` (unreleased 0.3). The former selects
the collector; the latter is SHA-256 of the high-entropy ingest token. Neither
contains telemetry content. The token remains an ordinary Account-mode Saved
Secret, accessed through the application's admitted runtime installation grants. The
collector receives assignments containing hashes, never token secret grants.
The same binding CAS projects the Environment's three deliberate telemetry
choices (`metrics`, `appLlmCost`, `exceptions`) as operational booleans, all off
when absent. The private Environment content owns those choices; their projection
travels with the hash to the selected collector without granting that collector
access to the Environment Artifact or its Source. Changing a choice publishes
through the existing Machine change feed and keeps the delivered token hash.
The signed successful deployment settlement carries the delivered collector id
and hash together; Home applies the hash only while that collector remains the
Environment's selection. Rotation retains the previous hash until redeploy.
Ingest authorizes before reading the body and attributes the batch from the
matched assignment, never from caller-supplied resource attributes. Raw spans,
logs and query text stay in the collector's Machine-local capture store.

To attribute database findings, the collector reads Environment bindings as
its Machine's Account through ordinary Home admission. It resolves admitted
Saved Secret revisions locally and keeps only the endpoint tuple and database
binding identity in memory. Binding changes refresh that projection through the
existing Account change feed. Home receives sanitized findings scoped to a
database identity. A refused binding read or an unresolved or ambiguous
endpoint leaves the finding local.

For an Environment capture read, Home admits the caller through R16 and binds
the request to the Environment's current collector installation. The client
seals the invocation key to that installation. Home relays the sealed request
and response, and the collector uses the signed Environment scope without
receiving the reader's Account credentials. A new presentation of the signed
root passes through the existing admission boundary.

Home delivers the executor's installation key with the admission. Before
sealing, the sealing owner compares that key with the expected fingerprint.
It uses `installation_key_mismatch` and `installation_key_unbound` for pin
failures. CLI dispatch of rotated custody authenticates the fingerprint with
SELF-wrapped Machine content or the installation binding described above.

The non-rotated pin still reads the Machine's E2EE content. It detects a Home
that changes only the delivered key, since Home cannot write content under
the existing Machine data key. Under the accepted 2026-09-23 residual (in
"Machine metadata + daemon state"), a Home can replace an OTHER-wrapped data
key and the metadata together. A reader that can open the substituted
envelope can then read the substituted installation key.

- **Environment collector reads.** When the telemetry writer installs or moves
  the collector, it pins `telemetryCollector` (the collector Machine id and a
  domain-separated SHA-256 fingerprint of the installation key the collector
  publishes in its own E2EE Machine metadata) in the Environment's private
  content. A collector whose E2EE content publishes no key refuses setup with
  `installation_key_unbound`. Plain collector content falls back to the Machine
  row key. Turning telemetry off removes the
  pin. An E2EE reader opens each admitted Environment's content with its own
  Artifact opener. A missing pin refuses with recovery `telemetry_setup`: run
  telemetry setup again, which writes the pin.
- **Environment saved health reads.** When a manager saves a check in the app,
  the app pins the check's watcher Machine, installation and installation-key
  fingerprint in the Environment's private content. An encrypted reader opens
  that content and checks the pin before sealing the invocation. A missing or
  mismatched pin leaves the result unavailable. The manager can save the check
  again or retry a failed pin write. The watcher returns the admitted checks'
  status and retained measurements without the check configuration or
  credentials. The watcher trusts Home's Environment admission, as the
  telemetry collector does. A dishonest Home could admit its own reader and
  receive that limited projection.
- **Every installation seal (executor pin).** The daemon publishes its own
  installation public key in its E2EE Machine metadata on every metadata
  refresh. The one installation sealer (`sealInstallationContext`) checks the
  recipient Machine's pin for every purpose of an E2EE Account: requester
  credentials, managed controller and creation codecs, finite wakes and
  retained checkout teardown. The sealer reads the pin from that Machine's
  content, which the sealer opened itself. Content that publishes no key refuses
  with recovery `restart_daemon`. Callers that pass a pin today: requester
  operation reads; app dispatch of requester credentials, controller codecs
  and finite wakes to a Machine whose content the app has opened; and CLI
  dispatch of requester credentials and codecs to an own-Account Machine, read
  from the installed publication that dispatch already fetches.
  An operation reader compares
  the minted root's `accountEncryptionMode` with its own persisted Account mode
  and refuses a mismatch, so Home cannot skip the check by minting `plain`.

The delivered key stays Home-vouched in two cases. Plain-mode readers and plain
Machine or Environment content are server-readable by contract. A Machine whose
content the reader cannot open, such as a foreign custodian's managed
controller without a content grant, has no unforgeable source. The owner
accepted that residual (2026-11-20). Not yet pinned (open, 2026-11-22): CLI
finite wakes and scoped managed controllers, the daemon's retained checkout
teardown, the managed creation codec, the codec of a
remote Setup receiver, the daemon's requester-projection seal, and the session
requester bootstrap RPC (`sealInstalledRequest`), which is a second sealer
without the Account mode.

The Environment pin is trust-on-first-use: it is only as trustworthy as Home was
when the writer read the key. A collector reinstall changes the key and refuses
reads until setup runs again. A Home that hides a Machine row or misreports its
access also leaves the delivered key Home-vouched.

Environment Duplicate prepares one opaque create-intent commitment at the
Account crypto owner before allocating new content Artifacts. It binds the exact
source revision, explicit copy choices and resolved reviewed configuration. Plain
Accounts use a canonical digest without Account material; E2EE Accounts use a
fixed, domain-separated Account-keyed HMAC, not an unkeyed private-value hash.
Only that commitment and source identity/revision reach the create storage
projection; choices and selected values remain private. The existing create
request-key owner compares semantic intent rather than random Artifact identities,
without another result store or authority. After Account recovery rotation, a
CLI with the original Account key derives the same commitment locally. A
re-paired CLI that holds only the current content root refuses preparation with
`rotation_requires_fresh_create` and the Environment name before publishing
Artifacts. Signed Actions do not read Account key history.

`deployments.bindings.set` commits the prepared Environment Artifact reference,
complete Saved Secret revision captures and installation-sealed grants in one
transaction. The private grant repository stores ciphertext only; unchanged
subjects and ciphertext cause no grant write. Grant identity excludes the
Environment revision and binding author.

In 0.3 development, a template's initial Environment create or content update
records actual post-generation Saved Secret identities without completed
`requiredBindings` routing while the binding child remains pending. The existing
capture format treats that missing routing as incomplete. Updates retain prior
reference identities, including unplaced/shared uses, until the binding writer
commits the complete next bindings and grants. Incoming identities use canonical
Saved Secret reference admission; a caller cannot retain another person's
unavailable resource. This uses the private storage projection, not the public
Action input. Template authorization admits that field without unrelated copy,
prepared-grant or authored-digest operands. The global Used-by census continues
to see known identities rather than treating unrelated resources as unknown.
The final template metadata write preserves the committed captures. Deploy and
candidate preparation consume Home's typed `secretScope` result once at
admission, before native acquisition; a missing result refuses with
`secret_scope_requirements_unavailable`. They do not inspect private content or
recompute grant coverage. That `secretScope` covers only the purposes deploy
launches (variables, registry access and backup destinations): Domain credentials
and data roles are delivered by their own operations through private exact
destinations, so their routing summaries never make deploy readiness unknown.
Retained captures without routing still do. A controller-admitted signed preparation child consumes
that admission instead of checking readiness again on its builder. Ordinary
binding-free creates retain complete empty captures. This does not retroactively identify incomplete older installs whose
captures were already recorded as an empty list.

New secret content contains only `{ kind: 'secret', value }` inside the existing
authenticated subject envelope. That subject binds the Environment, Machine,
installation and exact Saved Secret resource revision. A renamed binding can
retain the same subject's seal without reacquiring Account material. The current
admitted binding owns purpose, phase and registry access; a duplicated use list in
ciphertext is not another authority. The same opener accepts older ciphertext and
discards its historical `uses` field while preserving subject/kind and installed-key
authentication. Non-secret definitions retain their existing comparison.

New development captures also carry a `requiredBindings` routing summary beside
each resource id and revision: variable purpose/phase, registry target relation
and pull/push access, or an operational purpose family. This metadata is visible
to the Home in both Account modes in the existing capture JSON. Variable names,
registry origins, Domain/service selectors, role addresses and binding values
are not copied into it. The protected binding content remains the exact private
selector used by the sealer. Retained captures without the summary remain
readable, but their resource union alone cannot establish which installations
require a secret. This metadata does not establish complete Move readiness or
supply the missing operational destination producer described below.

The shared `projectEnvironmentSecretBindingRequiredUsesV1` projects only resource
id/revision and Machine/installation subjects. The server's
`readDeploymentEnvironmentRequiredSecretUsesInTx` supplies live selected runtime
and build installations and live registry relations in batches; retained grants
for already accepted builders never define future placement. Consumers must
require its `complete` result before using these facts for readiness. Legacy
captures, unavailable current installations and operational purpose summaries
produce `incomplete`, even when some other subjects are known. Operational
families cannot recover the protected destination selector, so no operational
readiness is inferred until the real exact destination owner supplies that fact.
For Domain binding preparation, the caller supplies only the exact Domain ids
selected by its current and candidate protected bindings. The Domain owner
projects those desired native captures to installation tuples and keys; the
existing Machine admission owns current installation access. Missing captures
remain explicitly incomplete. This private projection supplies Domain grant
destinations, without turning operational-family summaries into selectors or
readiness evidence for other operations.
Plain-Account binding CAS derives summaries from opened content and rejects
supplied routing mismatches. E2EE CAS preserves schema-admitted routing metadata;
the full binding content remains protected.

The public Action also accepts an authored purpose-specific `set`/`remove` patch.
Selecting one's own Saved Secret and saving that link is the approval; there is
no separate post-link prompt or per-use Saved Secret server authorization. The
bindings CAS records the installation seals after exact resource/revision
admission. The resource owner's own link supplies workload consent without a
separate Team catalog share. A secret owned by another person still needs
that owner's consent to the workload principal; the configurer's personal access
alone cannot grant it to a Team. Unresolved selection still asks the person to
choose, and explicit Reveal retains its separate default Ask.
The in-memory binding projection's `secretDisclosure` identifies delivery to
Environment Machine controllers, including `{ kind: 'teamEnvironmentMachines',
teamId }` when the current Environment owner is a Team. It applies to newly
selected secret references as well as saved bindings, without reading their
values. This is disclosure information for the editor, not another approval or
a grant to the Team's Saved Secret catalog. Nonsecret rows have `null`; missing
owner context retains the general Machine disclosure fact rather than implying
that a secret remains private to its selecting person.
Its `person_selects` secret source is pending Action input, not a Saved Secret
reference or a persisted Environment binding. Approval narrowing can replace
only those pending sources with exact shared-resource references and positive
revisions; the signed Home, Environment, CAS revision, row identities, row order,
removals and all settled inputs remain unchanged. Prepared callers retain the
strict Artifact-reference and complete-capture shape. Installation envelopes
remain private storage input.

Grant envelopes do not authenticate the sender: the Home can substitute a value.
Only the holder of the recipient's installation key can open a grant, so the
sealer checks that key first. In current development source,
`proveSecretRecipient.ts` decides that for Environment bindings, the copy-restore
backup password and the Cloudflare tunnel token of an E2EE Account:

- **The person's own computer.** The sealer verifies the exact X-Wing key with
  that Machine's `installationKeySelfBindingV1` under the person's content root.
  A missing or different binding refuses with `installation_key_unbound`, names
  the computer and seals nothing. Updating or restarting Happier there publishes
  the binding. A daemon that receives its content root while running publishes
  the binding as soon as the root is saved.
- **Another person's computer.** This binding exists only for own computers. The
  Home vouches for the key and for whose computer it is (accepted 2026-11-23). The
  `deployments.bindings.set` and `deployments.environments.update` results
  therefore list every computer that received a new seal and its owner in
  `secretRecipients`. The tunnel setup result does not.
- **Known limits for another person's computer.** The approval is made before the
  Home names the computers and does not list them. A Workflow step has nobody
  present, so it refuses a new seal to such a computer with
  `secret_recipient_review_required`: "This would send secrets to a computer of
  Grace. Nothing was sent. Save the variables yourself to allow it." An E2EE
  Team preview that delivers secrets to a teammate's computer therefore waits for
  a person. An Agent call nobody approved gets the same refusal when the person
  can't see the computer at all.

Secret-launch proofs carry no freshness nonce or
timestamp. Deployment requests remain bounded by the current queued/running
receipt and operation; review and binding preparation admit current authority
once per request, and binding preparation pins the Environment revision. CLI
and app preparation reuse that admission while sealing; later local checks
observe cancellation/release rather than repeat the preparation POST.

The private `secret-launch-admission` deployment transport authenticates the
installed receiver with its existing Ed25519 identity and an exact request-body
signature. A new review or binding preparation uses its existing current
Environment authority. Own Server Deploy preparation carries the signed Action
requester's authority to Home for the admitted candidate and installed receiver.
An admitted deployment read uses installed custody and the active accepted
operation, without re-admitting the original requester. Selected
runtime/build membership, installation and local cancellation remain enforced.
Query uses this transport with its signed read admission, exact Environment
revision, serving deployment, target and installed receiver. Its `dataRole`
acquisition names the service, while the signed read admission carries only
placement and revision references. The server returns only that receiver's
Environment seals. The host owns protected template/native-service selection and opens
only the exact `readOnlyPassword` binding. A missing role seal requires an
explicit reviewed `deployments.bindings.set`; it does not acquire an admin
credential. Binding preparation supplies native service destinations to the
existing sealer and provisions the role before publishing the prepared binding.
Finite Query preparation consumes that signed admission for exact Environment,
receipt, Artifact and role-seal reads; it does not re-evaluate Source or Team
permissions between phases. The installed signature, content-envelope custody
and local cancellation still apply, and a new Query requires fresh admission.
Domain application uses the same signed transport with its exact desired capture,
Domain revision and admitted operation. It returns only the requested resource
revision from the link-admitted installation grants. The host
opens the exact protected Domain binding and enforces its role through the
existing materializer. Acquisition happens once per role; admitted native work
then uses local cancellation. Domain verification and removal acquire no Saved
Secret binding values; connector comparison and retirement use the scoped
connector path described below.
An accepted Domain child also carries a private `domainAdmission` projection:
the controller's verified Machine/installation/public key, the captured target's
Machine/installation/public key and the admitted operation. The canonical Domain
projector consumes the controller key already verified by child authentication;
it does not look up another key or derive authority from the Source owner.
A facts-only controller request omits `use` and returns this projection with no
secret grants. It requires the authenticated accepted child, not merely an
installed body signature. Target `use` requests remain the separate secret path.
Secret delivery returns only that installation's link-admitted grants, not a resource catalog
or a fresh Saved Secret principal evaluation. The host uses the
authenticated opened grant value rather than constructing another resource
resolver. Ordinary Environment, binding and receipt reads do
not return this ciphertext, resource bodies or Account key envelopes.

Explicit binding preparation uses a manager-only branch of that same private
transport, pinned to the current Environment revision. It returns current target
installation public keys and existing Environment ciphertext so the host can
retain unchanged seals. The canonical Account Artifact reader opens the candidate
and incumbent bindings; the invocation's Saved Secret owner supplies material
only when preparing a changed seal. Complete candidate revision captures are
checked before the single binding transaction. Launch admission does not acquire
an author identity or depend on this preparation context.

Operational binding preparation requires destinations from the current owning
backup, Domain or data/native-service configuration. That producer integration
is incomplete in development source: host preparation refuses those rows, and
the plain-content CAS now also refuses them instead of accepting a resource-id
substitute for ownership. Encrypted content remains opaque to the server; this
narrow refusal does not establish complete operational-purpose admission.

The existing host-private launch materializer also accepts one selected S3
destination's exact role group. Every role still requires its own authenticated
current installation grant; the same opaque Exec attachment selects only
`configKey: 'destination'`, not caller-supplied roles or values. Repository password
bytes go into an operation-private protected file (0600 on POSIX, verified private
DACL on Windows); AWS credentials go only to that operation's process environment.
Existing Exec settlement disposes the owned file and redacts delivered values.
This custody support does not close the owning backup configuration/native
execution integration above, and does not authorize application-env delivery.

The target reader requires a bearer token and installed identity, without Account
decryption material. Its host-private phase materializer opens selected grants
with the installed seed, rechecks admission before spawn, and passes values only
through the opaque execution attachment. Secret-only redaction custody belongs
to the detached generation; ordinary values such as `PORT` remain visible.
In ordinary Compose runtime, a Happier binding wins only for a name that service already uses in `environment` or `env_file`, including interpolation within that file.
After native activation, the canonical Exec handoff retires the application
environment and its materializer references. Detached observation retains the
original authorized Docker connection environment, secret-only sanitizer and
immutable resource revision references, not the application overlay. Controls
address the witnessed container identities without re-interpolating Compose
with retired application values. The original runtime port registers raw and
JSON-escaped secret representations through `credentialRedactionValues.ts` in
that same lease before native log byte clipping; no second redactor is created.
This in-memory handoff does not establish
daemon-restart sanitizer recovery. Current exact-reference grant authority alone
cannot prove the bytes originally delivered: an anonymous first-read envelope
can contain a different value for the same subject and admitted use. Under the
2026-10-30 C12 ruling, development runtime-log reads use any surviving original
in-memory sanitizer. After that material is lost, only the Machine owner or an
admitted Manage requester can read native logs with `secretMasking: 'incomplete'`
and the plain note “secret masking may be incomplete until the next deploy”.
Machine Use grantees and Agent/MCP reads refuse with
`secret_redaction_unavailable` before native log I/O. Incomplete pages require
a verified direct present-user host invocation and the canonical requester
identity's `owner_person` result; approval replay and unknown authority refuse. Signed Home ingress qualifies only through
its existing self-bound host verification proof and the requester identity
owner's shared source classification; Session/Agent and inherited automation
cannot become a person by carrying an outer UI context. Approved UI log reads
send the existing `account_automation` ceiling; other automated UI log reads
preserve it. Genuine terminal transport already arrives as Account automation.
Approval replay retains this refusal, so neither
its waiting caller nor its approval Artifact receives an unmasked page.
While activation still owns the original launch, cold log selection can borrow
that same sanitizer before managed-service registration. Known values are
masked even during Compose readiness settlement; completeness still requires
the original activation's exact service/container proof. Borrowing neither
copies secret values nor retains or extends the launch's masking lifetime.
The next normal deploy restores masking. Cold log discovery supplies only a
read-only target, not a mounted service, source capability or control authority.
Service shells, finite commands and command streams require the original active
generation lease. When that custody is missing or closed, their shared output
owner refuses before PTY/process creation with the non-retryable
`secret_redaction_redeploy_required` reason. Redeploying the Environment through
normal binding acquisition refreshes masking; reopening current grants alone
does not prove the secret bytes delivered to the retained generation. Cold
first-use service recovery only fills absent or ended observations: it joins a
live observation instead of superseding it, so a later recovery read (including
one whose Home view still names the previous receipt) cannot replace the
redeploy's leased observation with a lease-less one. Terminal
RPC preserves this domain reason in its existing error envelope. This remedy is
development behavior, not automatic sanitizer recovery after daemon restart.
Launch, prepare/build source checks and cold reads share the own-server native
identity resolver: the Home's
stable server id qualifies the Environment instance and Compose project, and
releases live under that Home's saved profile directory. A matching Environment
id on another Home cannot select the original Home's containers. This derives
placement from existing identities; it adds no label, receipt or retained map.
No retained binding producer, new persistence or Home secret-admission request
is added; no settled-generation grant-read arm is enabled.
Withdrawal refuses later launches and does not stop an already running service.
Saved Secret revision changes delete older installation grants in the same
resource transaction. A same-revision key-envelope repair keeps current grants;
non-secret variable grants and Machine connector grants are unaffected. The
running generation may finish using its in-memory sanitizer, but deleted
ciphertext is not retained for log recovery. Resource deletion uses the existing
foreign-key cascade.
Development-source Saved Secret payload, label and mode updates first consume
existing Environment use facts. A current-revision backup repository-password
pin refuses the update with `backup_rekey_required`, before advancing the
revision or withdrawing its installation grants. Older captures with incomplete
routing require refreshed binding-use metadata before replacement. The refusal
names only Environments the caller can read; other uses remain a boolean.
Internal Account-mode migrations preserve the value and re-seal it when
switching between Plain and E2EE, so they bypass this replacement refusal
after the existing transition and key checks. Ordinary replacements do not. Known
non-password backup credentials and audience withdrawal keep their existing
behavior. This adds no retained old-revision grants or separate backup-use
table. Explicit backup re-keying creates a separate Saved Secret from the
entered replacement, adds and verifies its repository key while the old
password is available, then changes the Environment password binding by CAS.
Only after all affected backups are re-keyed does the original replacement
withdraw the old revision.
Environment admission derives the current Account or Team principal from its
Source. A Team workload needs that Team's explicit Machine grant. For a Saved
Secret, its actual owner can consent by linking it; a non-owner configurer needs
the secret owner's grant to that Team, not just personal secret access. Private
deployment Artifacts must carry an admin grant to the same Team. The binding CAS
uses the canonical resource reader's ownership result and checks Team consent
for somebody else's secret. Launch consumes its exact installation seals;
it does not re-list resource ownership, audience or key envelopes. Owner
withdrawal/revision changes remove obsolete seals in the existing resource
transaction, and unlinking removes unneeded seals through the binding writer,
so the next acquisition gets no withdrawn material. New binding preparation
still requires the current manager's admitted resource access. Source visibility and
audience administration alone do not confer workload management.
For an already admitted deployment operation, installed secret delivery uses the
current Source principal's Machine grant without requiring the daemon custodian's
Source membership. Candidate review and binding preparation still require the
requester's current authority. Receipt settlement and private Artifact mutation
remain requester-admitted; the complete departed-custodian lifecycle and Move to
Team composition are not yet verified.
These are development owners and tested custody boundaries; the complete S0
Action/daemon journey and loaded guest validation remain separate evidence.

Machine connector tokens use the same installation-envelope table, subject-key
encoding and installed-identity opener. The private Machine connector transport
has no Environment operand. An admitted configure invocation seals to the exact
Machine, installation, built-in or plugin provider reference and connector; storage checks the
actor's effective Manage access on both the executing host and subject Machine,
even when another Account owns them, and the signed executing-host identity.
Reads additionally require the exact receiving installation. Replaying an unchanged ciphertext
does not write the row; replacement and removal address that exact subject.
For an accepted Domain child, the same route instead consumes the authenticated
request's `domainAdmission` and captured job operation: an add permits C's SET
and A's comparison READ; removal permits C's REMOVE and A's comparison READ.
C signs the exact controller effect against captured target A's installation;
only A can read and open that installation's sealed grant. The existing active-job
lookup is the authority; the grant owner does not repeat Account equality or
target Manage. The HTTP filter requires the accepted Domain job and exact route;
the grant owner alone binds the operation, signer and subject to the admitted
facts and verifies the installed body proof. Completion or withdrawal refuses the
next request; a non-job caller cannot borrow this scope. Direct callers retain
the existing Account and Manage checks. The existing host writer seals to A and
returns only `grantRef`; plugins still supply token bytes and the connector
subject, never signer keys. Admitted host work retains local cancellation and
release, not repeated requester or provider permission evaluation.
An elevated setup read carries its original `machines.setup.apply` authorization:
its HTTP purpose admits only a connector-grant read on the same Home, Machine
and installation. The installed route still verifies the signed body and current
Machine authority; that setup read permission cannot replace or remove a grant.
The same private route admits set, read and removal under the original signed
machines.reachability.configure root on that exact Home, Machine and installation.
The installed P21 owner retains provider/configuration currentness; the Home does
not introduce another provider registry or selection admission. Plugin grant keys
retain their bytes. Built-ins have distinct tagged keys and explicit null plugin
ids in the existing installation-grant storage columns.

At P42's finite acquisition boundary, the transport consumes its supplied parent
invocation and P21 connector admission once, then makes one signed grant request. The same
captured installation identity signs that request and opens the returned subject;
it is not reloaded during materialization. Later checks on those admitted bytes
observe only local cancellation or release, not another grant read or authority
evaluation. Rotation or withdrawal is enforced at the next acquisition; already
admitted finite work may finish unless cancelled. The elevated parent's separate
operation/requester admission and private control dialogue remain parent-owned.
The protected-file materializer
opens locally, keeps the installed seed within the custody owner and returns
owned bytes with that local lifetime and disposal to the P20 file boundary. P10's fixed
elevated entry uses an explicit private stdin dialogue for these files. It
receives token-only transport credentials and the existing installation identity
file location; the installed seed remains local. The parent retains the admitted
P21 and requester projections, answering private currentness and exact signed-read
header requests without forwarding them into task events. P42 opens the grant
inside the child. The existing file writer installs it atomically with mode 0600,
checks the admitted bytes' local lifetime before writing and activation, and
disposes owned buffers.
Byte comparisons stay private; neither review nor native facts carry a content
digest. Ordinary requests retain their EOF-before-effects rule.

Ordinary Environment reads continue to reject connector grants. This is
development source behavior. P21 configure and connector reboot/isolation
validation remain separate co-landing consumers; this contract does not establish
their end-to-end readiness or expose a token through an Action result.

## Saved Secret recipient envelopes (0.3 development source)

The recipient census reports when a Team peer needs to finish encryption
setup. A Saved Secret grant can already deliver to ready peers. The existing
repair flow delivers the pending envelope after enrollment.

With the current-recipient writers enabled, the shared census sealer checks a
client's own Account row against the X-Wing public key derived from its local
content root. Saved Secret repairs, private labels and managed Machine preset
writes carry the acting Account identity even when key custody is unavailable.
A missing or mismatched local key refuses its owed envelope. Peer rows use the
captured Home's admitted bindings. Already prepared envelopes are retained
for same-DEK repairs.
Home-generated MCP OAuth token labels use the same sealer with the recipient
binding admitted by the Home's private-label census.

Personal vault-backed secrets extend the same resource content and envelope.
The existing `v: 1` inline content remains readable; `v: 2` external content
holds the plugin contribution identity, account and field reference, never a
Machine selector or a copied vault value. The executing Machine reads selected
fields at the existing asynchronous operation admission, then synchronous
consumers share that operation's acquired material. List, link and metadata
inspection do not read the vault; a later operation observes rotation. There is
no durable value cache or background refresh.

Deployment service log masking retains the original delivered-secret lease in
memory. In development, Agent/MCP and Machine Use-grantee `logs.read` refuse
before native log I/O when that lease is absent or closed, with the
`secret_redaction_unavailable` error, `secret_redaction_redeploy_required` cause
and `redeploy_environment` remedy in the Action result. Only the Machine owner
or an admitted Manage requester making a verified direct present-user host
invocation can receive an explicitly incomplete-masking page. Approval replay
and unknown requester authority retain the refusal. Normal redeploy restores
masking; retrying or reopening current grants cannot recover that lease.

The bundled 1Password source is `happier.secret-source.onepassword/onepassword`.
Its declaration supplies the editor's source choice; the personal Saved Secret
stores the account and `op://` field reference. The executing Machine's native
ExecService runs `op read` with captured output. For headless reads, the plugin's
**Service account token** setting links an inline Saved Secret and supplies it as
`OP_SERVICE_ACCOUNT_TOKEN`; it refuses an external-source bootstrap rather than
recursively acquiring another vault value. Acquisition failures expose closed
repair codes instead of native diagnostics. Installation/link metadata does not
prove a live vault read; actual account unlock and token behavior remain separate
platform validation. Published setup is under
[Saved Secrets and profiles](../apps/docs/content/docs/agents/profiles.mdx#link-a-personal-secret-to-1password-development).

Catalog rows expose optional value-free `storage` metadata: `{ kind: 'value' }`,
`{ kind: 'passkey' }`, or `{ kind: 'external', provider: { pluginId, localId } }`.
External provider titles come from the existing secret-source declarations. This
descriptor carries no value, passkey identity/key, vault account or field reference.
It is sealed alongside each new stored-content envelope and projected by the
existing metadata reader. Saved Secret name/kind metadata is already server-visible;
there is no separate encrypted row header, so this descriptor has the same visibility
in both resource modes. It supplies presentation only, never use/link authority.
Retained encrypted envelopes without it remain readable and have unknown storage
kind until their next explicit content write; listing does not open them to backfill
labels. Retained Plain content can supply the descriptor without decryption.
Client catalog reads may add `storage.providerLabel` (for example `1Password`)
from the existing Account availability declarations, matched by both provider
identifiers. This is a client-only presentation projection: it is not written
to the resource header or sent as new server-visible plaintext. Missing or
conflicting declarations retain the generic vault label. The join reads no
credential material and issues no additional network or native request.

External reference-only content can be shared through the existing Saved Secret
audiences and envelopes in unreleased 0.3 development source. Recipients receive
the provider identity, account, field reference and optional vault/item/field
metadata, never a copied vault value. Each acquisition uses the requester's native
vault access on the executing Machine; a recipient without that access receives
an unavailable result, with no fallback to the sharer's or Machine custodian's
vault identity. Team brokering is unsupported. Linking one's own resource is the
grant, while another person's resource retains the existing consent flow. Native
vault acquisition on a shared Machine requires Manage access before native code
runs. If the Home catalog withdraws a recipient's access, the next launch
refuses the reference as `reference_forbidden`, even when the binding pins a
revision. The descriptor follows the Account-mode and Home-managed edit rules below;
Plain Accounts remain keyless.

In the 0.3 development source, a Saved Secret owner or an eligible Team admin
can allow unattended automations through an existing share. The scope belongs
to that share. Home checks it when arming and checks it again before a queued
Run starts, including when cloud policy selects a Full Machine. Revoking the
scope blocks new starts and leaves the ordinary share in place. Home's
hosted-worker permissions still govern whether Home can read a secret. The Saved Secret access editor displays
this permission per existing share. Changing the switch updates that grant
without reading the secret or replacing its audience.

A Team Credential's existing all-members, group, or member share can also
allow unattended automations through its brokered route. The Automation pins
both the exact Team Credential resource revision and its connected Account
credential revision. Arming and the next start require the same current pin
and sharing scope. An opted-in sibling resource or a direct delivery route
cannot satisfy the permission.

Imported software passkeys use one `SavedSecretResource` per key, through the
same `secrets.create` writer and envelope. Their `v: 2` source contains the RP id,
credential id, user handle, PKCS#8 private key, ES256 algorithm, source signature
counter and backup flags. On E2EE Accounts these fields exist only inside the
encrypted resource content; Plain Accounts use the plain envelope without client
Account encryption material. Existing `v: 1` inline resources remain readable.
Ordinary passkey edits preserve the imported identity and key; rename still
performs the existing convert-on-edit policy. Deleting the Saved Secret removes
retained custody; purging the browser profile removes its native activation.

In this development implementation, activation uses Chromium's profile-bound
software authenticators and the shared `browser.profile.logins.import` Action.
The person's confirmation, or their explicit Allow setting, supplies verification;
this is not biometric verification. The Machine administrator and same-OS-user
processes can read an active software key. Plain Account custody and Plain
Machine exchanges are server-readable. The confirmation must disclose these
accepted Q-PASSKEY costs. Native activation requires Machine Manage access.
Accepted Q-PASSKEY limitation: only zero-counter credentials activate. Before
native effects, a nonzero counter receives `source_format_unsupported` with the
closed reason `this passkey tracks a usage counter`. The source key and counter
remain unchanged; the person keeps normal sign-in for that site. No requester
counter-writeback mechanism is required for this flow.

Shared resource creation seals the content and its owner's key envelope through
the existing Saved Secret resource owner. Account, Team and Group grants define
the reviewed audience; the resource's envelope census resolves its current
recipient Accounts and their content-key readiness.

In 0.3 development, a Saved Secret grant means "Give them the value": recipients
can see, copy and use it without the owner's Machine. Only the owner can rename,
rotate, delete or manage access and disclosure history. Reveal and Copy use the
resource owner's qualified grant admission for the present user and exact
revision; their activity and Agent/MCP results contain metadata only.
Team grants exclude guests; a direct or explicit Group grant admits them.
Removing a grant stops the next material read, but
cannot recall a disclosed copy; invalidate that copy with the credential's
provider. "Let them use it" describes brokered Team credentials instead.

Plain recipients receive the existing Home-readable Plain content. E2EE resources
retain ciphertext and recipient-bound key envelopes; a recipient without E2EE
readiness sees `recipient_mode_unsupported`, with no automatic mode conversion.

The UI's sharing repair and CLI shared-save custody use the same
`prepareSavedSecretResourceRecipientEnvelopesV1` decision in Protocol's
`savedSecretResourceContentV1` owner. It seals only missing envelopes for ready
recipients. Already-prepared envelopes and recipients without current E2EE
readiness are left to the existing sharing lifecycle. Repair uses the exact
resource revision and does not change that revision. A repair failure does not
undo or repeat an acknowledged creation. Plain resources need no recipient
envelopes or fabricated Account encryption material.

A Team or Group grant follows live membership, so a member who joins later is
owed an envelope only the custodian can write. The custodian's app asks the
custodian-only owed census (`GET .../envelope-census/owed`) when Saved Secrets
opens. In 0.3 development source, the active Home also starts these repair
reads after initial load, when the durable feed replays a Team change, or on
manual or snapshot recovery. A reconnect with no Team change or snapshot gap
adds no repair reads. The app needs Account encryption material to run the
resource and Team label repairs. A failed label read retries independently of
the Saved Secret, Task, Artifact and Machine Preset censuses. Until a custodian
client is online, the member sees "Preparing encrypted access".

After the owner replaces their recovery key, their own envelope is owed too. The ordinary
materials read withholds it, because it is sealed for the replaced key. When the census names the
app's own Account, the app's repair sends the optional `x-happier-saved-secret-predecessor: read`
request header. The Home then returns the retained envelope only on Saved Secrets the caller owns.
The app opens it through recovery history and reseals the same data key. If that read is refused,
the app repeats it without the header, so other people's envelopes are still repaired.

`Account.encryptionMode` governs Saved Secret writes too (0.3 development
source). `savedSecretResourceService.ts` is the one writer. On an E2EE Account
it accepts a Plain write only when the update carries the owner's confirmed
Home-managed directive (`toMode: 'plain'`). That is either the "Make
Home-managed" conversion or, when the owner renames or rotates a resource that
is still Plain, the in-place "Keep Home-managed" choice. Nothing is stored:
the choice is re-confirmed at each such write, and the Home storage policy
decides both cases. Every other Plain write is refused with
`account_mode_mismatch`, including a Plain create. Clients re-seal such writes
to E2EE ("Encrypt" is the default), so a shared resource left Plain becomes
E2EE at its next edit unless the owner keeps it Home-managed. Recipients
without E2EE readiness then see `recipient_mode_unsupported`. The legacy empty-only
`PATCH /v1/account/encryption` runs the same Saved Secret migration step
without a reseal. It refuses a switch that would strand an owned, ungranted
resource.
The Account-mode migration reseals every resource the Account owns with no
Account, Team or Group grant in the same transaction as the credential reseal.
Those include the records holding converted Connected Account keys. The
client seals each one to the target mode, with the owner's envelope sealed to
the verified target content key. The server checks the directive against its
own census and refuses the switch if any such resource is missing. Shared
resources keep their mode until their next edit. A Connected Account
credential whose key is held by Saved Secret records keeps exactly that record
set. The credential writer refuses any write that swaps or empties it, which
covers an Action edit, a daemon reconnect and a promotion. V4 answers 409
`connect_credential_saved_secret_held`, and the new key is written by rotating
the held record. Removing a Connected Account cleans up its known
connection-created resources through the normal Saved Secret deletion census.
The client supplies the Account-mode reference proof. The Home checks live
references and grants without opening E2EE secret material.

## Managed-resource birth relationship (0.3 development)

Managed guests retain their own Machine grants. Controller Use confers no guest
listing, viewing or execution access. Controller Manage also grants Manage on
its enrolled guests, including nested controllers; below Manage, the guest's
own grants decide. The Machine access owner applies this same decision to
managed-resource reads, ordinary Machine access, recipient key work and grant
withdrawals. Inherited authority does not create encryption envelopes: E2EE
guest contents remain unavailable until a current key holder publishes the
recipient's actual guest envelope. Exact native control can use its signed
managed-resource scope without granting ordinary controller access.

Session creation can carry `managedCreation` with the Home, managed-resource and
controller ids. The Session birth transaction validates the admitted, enrolled
resource and the creator's controller access, then records `Session.managedCreationId`.
This relationship is server-visible non-content metadata in both Account modes.
It contains no title, path, prompt, user text, credentials or creation recipe.
The encrypted immutable recipe retains its copy for client-side retry comparison;
that copy is not the server's query index.

The recorded birth remains independent of controller Moves.

For archived managed-checkout cleanup, the Session owner may publish an opaque
`workspaceId` for the currently accepted exact checkout. The Home can select
matching and unpublished Session rows before pagination, but cannot read the
checkout path, repository, Project contents, or private creation recipe. The
owner clears this hint in the same metadata tuple update when the accepted
checkout changes. Legacy and unproven rows retain a null hint and require the
client's broad, fail-closed occupancy check before any cleanup.

Durable task creation carries the same closed `managedCreation` ids through
Workflow Run admission. The Run owner validates the relationship and writes
`AutomationRun.managedCreationId` with the accepted Run.

The `machines.managed.birth.get` Action (`POST /v1/machines/managed/actions/birth.get`)
reads both indexes in one authenticated, Account-scoped request for the exact Home and
managed-resource ids. A unique Account-owned Workflow Run wins; otherwise it returns a
unique Session id, across active and archived Sessions; otherwise null. It returns ids
only and never opens accepted snapshots, checkpoints, results or Session bodies.
Machine detail can therefore
show the task's creation scope while Keep has no FIN trigger, and after a
Stop/Delete rule is cleared. FIN remains the only rule and effect owner.

The additive migrations leave historical rows, including 0.2-created Sessions,
without these relations. The server cannot backfill encrypted recipes. When no
unique indexed relation exists, the source remains unresolved unless an existing
FIN rule names it. The Machine-detail reader never scans Session or Run
inventories or opens private content to infer a relationship. Missing lookup
operations are treated as unavailable; malformed responses, authorization
failures and other lookup failures remain refusals. No read-triggered backfill
is performed. This is development behavior, not a claim about a published release.

## Shared Workflow projections (0.3 development)

Each encrypted Workflow Run has its own data key. During Run preparation, Home
projects the admitted owner recipient from the Account write policy. On the
post-quantum policy, the host matches the projected X-Wing public key against its
current Account content root and seals the owner envelope for `workflow-run`.
Home rechecks the envelope suite and signed binding fingerprint under the Account
write fence. The owner opens that envelope with its Account content root. Stored
classical owner envelopes still open with the retained classical read material.
When an installed Automation cannot seal a new Run key to the Account's current
recipient, the exact claim settles the unstarted Run as failed. The Run owner
reads `recipient_key_unavailable` and the next step to restore Account encryption
on the executing Machine, then start a new Run. The failed Run is terminal.

A retained encrypted scheduled or manual Run stays queued and cancellable when
its first writer is still waiting for the Account recipient or its admitted
Machine’s key delivery. The exact Run detail carries Home’s current reason.
Account enrollment wakes the workers on the admitted routes to check the
waiting Runs. A selected Machine’s verified acknowledgement refreshes the
open detail and wakes that Machine’s worker. A ready writer can publish the current Run snapshot
while another installation still delays the Account-wide write switch.

With the protected writer profile active, the Run’s authorized Team census
carries each Account’s signed current recipient. The writer verifies it against
the captured Home and seals for the existing Run purpose. The fenced commit
rechecks the live Team audience, owner envelope and current recipient binding.
Account mode conversion uses the already admitted target owner recipient while
the Account is still Plain. Existing Team recipients can open retained classical
Run envelopes, and rolling back the writer switch preserves reads of both formats.

A saved Workflow's Action-check definition (including its Only-when filter) uses
the Workflow Artifact's associated-content codec and existing recipient keys.
The stored trigger carries a `workflow` envelope containing that resource's
plain or encrypted content, bound to the Automation, trigger and revision.
For checks admitted as `reachesOthers`, the authorized Workflow index delivers
this envelope to the Workflow's readers. Each actor opens it with the same
resource key used to read the Workflow and evaluates it locally. E2EE filter
plaintext never enters the server or an Account-plain duplicate carrier. Inline
checks retain the Account-scoped trigger codec. No additional sharing grants or
filter key distribution are introduced.
The author-only index can carry an own trigger's stored envelope. Opening uses
the existing Account or Workflow key, trigger binding, and structural projection.
For private list and matching reads, the host may open under its authenticated
connection's Account witness. It checks the live Account mode and key identity
before returning the result.
The Artifact's existing mode/key conversion inventories these attached definitions
and replaces their envelopes in the same transaction as the Workflow key,
including checks authored by other people.
Writes carry the Artifact revision used for sealing and use its existing
publication lock and revision check, so key replacement cannot strand a delayed write.
An author can re-save a retained Account-sealed check's definition to move it to
the Workflow key, even when the filter and other settings stay the same.

Shared Action-trigger consent tracks the root revision and the child Workflow
body revisions in the private consent. When the root revision matches, one
authorized batch of child Artifact headers can establish that all pinned body
revisions match. Equal revisions skip the step comparison and read no Workflow
bodies for currentness. A mismatch compares the executable steps and their
identities once. Equivalent steps renew the root and child pins in the same
consent write. Earlier private consent records remain readable and can learn
Action block identities on their next comparison.

An Account Action Link can leave the saved Workflow unassigned. Its Automation
recipe has the structural placement `action_invocation` and omits the workspace
from the protected Workflow definition. Home freezes the Machine admitted for
the Action occurrence into the Run. Without an admitted Machine, the Action
shows that the Workflow needs a Machine and starts no steps. The link adds no
resource subject or audience.

Artifact reads project `sharedTeamIds` only for direct Team grants admitted by
the existing effective-membership policy. The Workflow library carries this
actor-filtered audience to the Team overview; it never exposes another owner's
inaccessible Team ids or infers a Team grant from a personal share.

In current 0.3 development, `review.v1` uses the same Account-mode Artifact
content and authenticated grants. Both anonymous and signed-in links are
unavailable for Reviews in Plain and E2EE modes. The server applies the canonical
kind policy to the stored kind even when it cannot open E2EE content. Review
metadata contains identifiers, enum values and lifecycle timestamps; titles,
comparisons, summaries and round/run evidence remain in the Artifact content.
The kind policy permits addressed `artifact.get` reads for authorized recipients
while keeping Reviews out of the generic document browser. Triage opens the
recipient's title through that same Artifact reader. By default, `review.get`
returns server-readable Review and human-request facts. Its explicit content
projection reuses the exact Artifact reader, so E2EE bytes stay opaque and the
recipient must have the same readable key envelope as for a standalone read.

Team-visible schedule summaries use the selected Run audience, not personal
definition-sharing access. The Account recipe-seal owner also writes optional
`visibleTeamId` structural metadata outside the private Workflow envelope. A
Team viewer receives only trigger summaries, their structural Automation/trigger
ids for History navigation, and the next scheduled time through
the existing definition-scoped Automation query, after the Run audience owner
admits the current membership and source grant. Private names, workspace,
assignments, execution context and private Run details remain Account-scoped.
Automation definition and schedule-cursor changes notify that audience through the existing bodyless Artifact
changefeed so mounted library consumers refresh; private Automation events are
never forwarded to teammates. Retained
plain recipes expose the same audience from their explicit plain content arm;
encrypted predecessors without audience metadata stay private until resealed.
An owner can reseal through `workflow.trigger.update` with the current
`expectedRevision` and `patch: { visibleTeamId: <current Team id> }`. An unchanged
private context is resealed when its outer audience metadata is missing; the
execution target, schedule and trigger revision stay unchanged. Once the
metadata matches, the same save does not reseal again.

## Automation managed-target relationship (0.3 development)

The Automation definition's outer Workflow V2 recipe may carry `managedTarget`
as `{ homeId, managedId }` or `null`. The single Account recipe-seal owner derives
these structural ids from the inline managed Stop/Delete Action. It seals the
private Workflow and writes the relationship in the same definition CAS.
The Home stores indexed relationship columns and projects this field on bounded
definition lists; this applies equally to plain and E2EE Accounts. Names, paths,
prompts, effect configuration and other private Workflow content remain inside
the existing content envelope. The relationship selects a candidate; the opened
recipe remains the authority for the Action and its effect.

An omitted field means unknown, while explicit `null` means known unrelated.
An authorised client's one-shot Account startup pass selects only unknown rows
and reseals readable current recipes through the same definition CAS. UI startup
first consumes its existing feature-admitted Automation page: disabled, missing
or unavailable Automation support makes no migration request, and a complete
all-known page proves no work remains. An incomplete or unknown page permits
the existing exact unknown selector, not an inventory traversal. The daemon's
existing feature-admitted worker startup remains a separate host adapter to the
same codec and CAS owner. Committed
rows are excluded on the next pass, including after a lost acknowledgement or
crash. Conflicts and locked content remain unknown without a hot retry. Renders,
subscriptions and polling do not start this backfill. Older recipe writers that
omit the field preserve the stored relationship ids and mark the index unknown;
a current seal restores its meaning.

Machine rule reads select the exact target and temporarily include unknown rows
for the existing private recognizer. Known unrelated definitions are never
opened. This fallback is removable once no supported writer can omit the field
and retained readable definitions have been indexed; locked or conflicting rows
remain unresolved until an authorised startup can backfill them. This does not
change the independent Session/Run birth relationship or its no-scan contract.

## Account-mode invariant

A plaintext Account operates without client E2EE material:

- its ordinary token-only credential contains a bearer token but no private recovery secret,
  Account machine key, Account content key, or other Account data-encryption
  material;
- clients must not fabricate, derive, or require replacement Account material for a
  plain path;
- server-readable account data, settings, and secrets use explicit
  `{ t: 'plain', v }` content envelopes and remain protected by authentication,
  authorization, recipient projection, and TLS;
- optional server at-rest sealing uses separate server-owned infrastructure. It does
  not create or require client Account material and is not client E2EE;
- device-only secrets use a device-local key and are never uploaded or reused as an
  Account key.

In 0.3 development, a device may retain genuine keys after conversion to Plain
or explicitly restore them with Recovery Key authentication. The scoped Home
credential store retains that material with `custody: 'historical'`; it does not
activate E2EE or supply keys to Plain content paths. Restore and conversion read
the same stored credential. Re-enabling E2EE requires that material to match both
registered key fingerprints; missing or mismatched material fails closed with
`restore_required`. Restoring a key never creates replacement Account material.
An Account that has rotated its Recovery Key cannot currently re-enable E2EE
after converting to Plain. The downgrade Action review states this before
confirmation. If the Account is already Plain, the Home's prepare route returns
`rotated_e2ee_reenable_unavailable` only after verifying the retained rotation
binding. The client presents that reason without opening Recovery Key entry.
A Plain Account provisioned through a generated key (Welcome's "First time here")
already has the signing and content bindings that key registered. The provisioning
device keeps that genuine key with `custody: 'historical'` instead of discarding it,
so its later Plain → E2EE conversion proves the registered fingerprints. A device
without that material, such as one joined with token-only credentials, still fails
closed with `restore_required`.
If the device already pins genuine material for the same Account as active, an
implicit restore preserves that pin across credential kinds even when the Home reports Plain; mode admission
continues to refuse the unverified downgrade. Only an explicit custody write
bound to `expectedCredentials` can reclassify that pin as historical.

Persisted `Account.encryptionMode` is the sole Account-mode authority. Neither
`Account.publicKey === null` nor a non-null public key determines whether the Account
is plain or E2EE. Public verification anchors may be retained without granting
decryption capability or changing the persisted mode.

An Account persisted as E2EE must have the required signing and content public-key
bindings, and an E2EE value still requires real client E2EE material. Missing or
inconsistent bindings and unavailable material fail closed as a typed
locked/inconsistent/migration-required state while preserving the stored evidence.
They must never cause an E2EE Account or row to be reinterpreted as plain, create or
attach replacement keys, try plaintext after decryption fails, or return
empty/default content.

The development `GET /v1/account/encryption/currentness` response includes
`recipientEnvelopeReadiness`, projected by the server's
`deriveAccountRecipientEnvelopeReadinessFromRow` owner. It contains only
`{ status: 'available' }` or `{ status: 'unavailable', reason }`, never binding
material. Plain Accounts report `plain_account` even when they retain a valid
public binding. An E2EE signing anchor with both content-key binding fields absent
reports `encryption_setup_required`; partial or invalid bindings report
`encryption_inconsistent`. The latter two remain HTTP 400 `migration-required`
responses with no trusted currentness fields. Clients may consume that error's
readiness explanation for key-delivery UI, but must not treat it as successful
encryption-currentness admission. Missing or malformed readiness remains unknown,
not inferred from key presence. This endpoint is development-only; it is absent
from the inspected 0.2.11 stable/preview and current 0.2 predecessor contracts.

An unrestricted API token may read currentness for its own Account. The response
contains mode, versions, public fingerprints, and recipient readiness. It excludes
Account key material and encrypted content. Restricted API tokens receive HTTP 403
with `present_user_required`. Revoked tokens receive HTTP 401.

With PQC writers enabled, the same read can also return the signed current
X-Wing public recipient and its independently admitted Ed25519 public key for
the authenticated Account or terminal sign-in. Home resolves both from the
actor's Account. A client verifies the pair against its pinned Home and Account
before sealing a new resource data key. A writer requests `?recipient=seal` on
currentness or the private-label recipient census when preparing a new E2EE
envelope. The Home uses the existing authorization and response fields. For an
authorized seal read, missing enrollment reports `encryption_setup_required`
and an invalid or partial proof reports `encryption_inconsistent`. A failed read
remains an observation failure. Ordinary currentness reads continue to report
the underlying Account content-key readiness for callers that do not seal new
envelopes.

That verification does not decide the key for the caller's own Account. After a
recovery rotation the proof is `v: 2`, and the only signature it carries is the
ML-DSA possession signature by the key the proof itself names. Any Home can mint
one for a key it chose. A writer that seals to its own Account therefore goes
through `requireOwnAccountSealRecipientV1`: it seals only when the proof names the
X-Wing key derived from the device's local content root, and refuses otherwise.
The Home-supplied locator plays no part in that decision.

A Machine acting for another person's Account holds that requester's predecessor
content key but never its content root. So the requester's own device derives its
Account X-Wing public key and puts it in the installation-sealed requester credentials
as `accountXWingPublicKey` (`encodeRequesterCredentials` in the CLI,
`serializeRequesterAccountCredentials` in the App). On the receiving Machine,
`readOwnAccountXWingPublicKey` returns that carried key, and the same
`requireOwnAccountSealRecipientV1` check applies: an Ask the Machine creates in the
requester's Account is sealed only when the Home's signed proof names that exact key.
An older admission carrying a predecessor key without the public key gets
`requester_account_material_unavailable` with reason `requester_readmission_required`.
That requester can ask again from their own device. A token-only E2EE requester
still gets `approvals_not_supported`. Both refusals occur before any Artifact is written. The carried key is public. Trusting it adds no trust
beyond the predecessor key the same sealed credentials already carry.

Session birth in 0.3 development preserves a failed currentness observation as
`currentness_unavailable`, with a bounded timeout, network, HTTP-status or invalid-response
cause. The same detail reaches daemon startup refusal and the public spawn Action;
it does not establish that the Home is offline. Permanent refusals do not request
another observation, and no Session-create request is sent without currentness.
Authentication refusals retain their existing status-based handling. These
diagnostics carry no response body, request headers or Account identity.

In 0.3 development,
`packages/sync-client/src/account/accountEncryptionCurrentnessObservation.ts` owns
the live encryption-identity fact, pending initialization and invalidation state.
The CLI's `api/client/accountEncryptionCurrentnessObservation.ts` supplies its
existing admitted Account/Home lifetime and managed socket; UI adapters attach
the same state owner to the existing focused and concurrent Home sockets.
Only exact credentials independently authenticated by a live admitted holder
can borrow that observation; other credentials use their own fresh HTTP read.
Machine RPC, stream and key-preparation adapters retain that captured request
binding when admitting a legacy row without an access projection. The UI Sync
engine's ambient request, which always travels over the currently configured
socket, resolves that socket's binding when a reader asks rather than capturing
one, so a finite Session hydration over a connected socket borrows its settled
mode; a disconnected socket, a different credential or a withdrawn mode leaves
the hydration to its own fresh read. A reconnect makes one fresh observation, the
socket's connect read, and every identity consumer borrows it, including a UI
Action context captured while the socket was down, which adopts the observation
when it first admits its mode. Before socket admission, concurrent finite Action
identity reads share one pending HTTP currentness read for the same captured
Home carrier, credential and revision. A finished UI Action context holds no credential listener, yet can still vouch
for a shared answer. One per-Home credential epoch makes it report not current
once its Account signs out or is replaced; a same-Account token refresh keeps it
current. A daemon projection read with no Account lifetime is dropped on any
credential mutation of its Home. Reader
cancellation passes separately through the mode owner, so an abort wrapper does
not turn one Account identity observation into a mode GET for every Machine.
When the transport credential loses its last holder, the existing observation
withdraws its fact and reconnects with a remaining admitted credential; stale
transport events and HTTP responses cannot publish through that handover.
The CLI catalog readers for ACP, MCP, notifications, Profiles and Provider
Connections borrow that identity when they admit a read result for publication.
Settings source preparation, cleanup writes and sealing retain fresh authority.
Readers outside a subscribed lifetime retain fresh HTTP reads. A disconnected
or invalidated observation grants no currentness; canceling one reader leaves
other subscription holders active.
The UI's intentional visibility pause (a hidden web tab or a backgrounded app) is
not a transport, Account or authentication loss: disposing the paused socket's
observation does not invalidate the admitted Account mode, and the next
transport's connect revalidates it. Real transport loss, credential replacement
and Account retirement still withdraw it.
An explicit nonretryable initialization failure remains unavailable until the
same invalidation/reconnect owner clears it; repeated borrowers do not repeat
that failed read. Transient failures retain demand-driven recovery. For a
predecessor Home whose currentness endpoint is absent (404), mode-only readers
retain direct `/v1/account/encryption` admission without caching its answer.
That compatibility read grants no currentness/cursor witness. Denied, malformed
or temporarily unavailable currentness never takes that fallback.

Development `account-change` wakes may carry the committed `changeKinds` and
`entityIds` already visible in the Account feed, without private content or
credential material. Development UI readers admit these routing facts once at
`homeAccountChange`, retaining coarse handling for missing, empty, unknown and
Account kinds, including mode, key, credential and Team changes. Domain owners
filter unrelated wakes without bypassing fresh identity or authority admission.
Wake ids are not proof that a feed page was consumed and cannot suppress
blocked-cursor revalidation. A blocked cursor publishes one coarse revalidation
per cursor and connection; rows committed while connected arrive with their own
wake, and each reconnect publishes again for its downtime gap. The separate `feedPageConsumed` observation means
detailed planner dispatch occurred, not that a cursor or materialization is
complete; observed Session records still refresh on advisory Session/share ids.
Saved Secret changes retain their own catalog and dependent Profile projection.
Direct `update-account` encryption-currentness pushes, reconnect, observer gaps
and fresh authority admission retain their existing owners and semantics.
Older kind-less wakes remain readable.
A daemon or session host socket that declares change-row demand receives the
matching committed rows, with the same hints and Session access witness as
`GET /v2/changes`. A fully inspected wake with no matching rows reserves its
contiguous cursor range for the next matching page without sending a frame.
An uncovered cursor gap or matching rows beyond an empty first page still
requires feed recovery. The pushed page contains only facts the credential
could read from the feed. Between server nodes the delivery event carries the
unprojected row hints without content or keys. App sync sockets still receive a
bare wake for Account changes outside their inline row demand. They use that wake
to read the changes from the Account feed.

Ordinary socket loss and resume refreshes (reconnect, foreground, reachable and
manual) withdraw that settled observation, but do not retire a captured finite
operation. Its exact-witness owner discards the withdrawn HTTP
witness and shares one fresh read with the original explicit credential before
publishing hydrated content. An unchanged encryption identity may continue;
changed mode, key fingerprints or encryption identity timestamp, an actual or
malformed encryption update, authentication failure, holder retirement and scope
reset remain terminal. Home, credential and invocation retirement retain their
independent admission checks. A failed fresh read never becomes Plain authority.

Observed encryption identity does not contain `version` or `settingsVersion`.
The former is the Account-wide sequence, not an encryption-only revision.
In unreleased 0.3, selected reseal completion advances that sequence with the
`account-scoped-reseal` Account change. The encryption currentness witness
carries the completion flag. The change leaves the encryption identity and
Settings document intact, so mounted Usage evidence can finish its current read.
Earlier publishers' unclassified `self` changes still request full recovery.
Outside plugin Account Data admission below, UI exact cursor witnesses, sealing, mutation and cleanup-before-write
keep a fresh server observation point; mode/storage
readers identify that phase with `usage:'fresh-authority'`. They do not join an
earlier identity bootstrap or wait for a socket update. The CLI Machine
registration writer makes this same fresh read before sending its prepared
metadata and key material. A read-only catalog or
row read (Profiles, Prompt Library, MCP, ACP, Provider connections, Connected
Accounts, Connected metadata, Notification channels, Remote hosts, Session follow
rules and Follow preview/get/list disclosure, Saved Secret catalog loads and
plaintext disclosure to the same Account, a Home's notification Settings read,
MCP list/tool Actions)
makes one cheap still-active check before disclosing what it read to the
same Account: `resolveAccountStorageContextForDisclosure` (or mode reads with
`usage:'identity'`), which borrows the connection's admitted observation. An unsettled or withdrawn
observation, another credential or a retired Account re-admits over the read's
own HTTP request. A mode, key or credential change committed but not yet
delivered takes effect at the next boundary: the delivered socket push, a
reconnect, or the next read. Envelope kinds stay explicitly parsed against the
admitted mode, so a mismatched row still fails closed. Socket delivery withdraws
or changes an identity in that dispatch; no TTL, polling interval or additional
revocation grace period is introduced. Actual HTTP/RPC authentication and
captured Home/lifetime checks remain independent of the observed identity. CLI
catalog stores still take their final read-only check with fresh authority. CLI
read-only consumers (adopted Automation definition sets, Session follow source
facts, follow rule reads, discussion follow labels, Project row snapshot reads)
use `readAccountEncryptionCurrentnessForRead` or mode `usage:'identity'`: they
borrow the held observation for that exact credential and Home and read fresh
only when none is held. Automation Event admission under an encrypted snapshot
borrows that witness. The server fences the content mode and key fingerprint
before persisting the request. Admission under a Plain snapshot refreshes the
witness before preparing plaintext so a committed conversion can stop it
before the currentness push arrives. Automation authoring uses the write rule
admitted from Home currentness. A root-only daemon can use current Automation
content after its root matches the Home's rotated content-key fingerprint.
Opening predecessor ciphertext still requires the predecessor key. New Event
and Conversation replay tags use the key admitted for the write. A Daemon with
the current content root and the predecessor key also supplies the historical
tag when looking for a retained occurrence. A root-only Daemon supplies the
current tag. Home selects the Run by Automation ID and occurrence key before
checking its immutable cause and either supplied tag. A pre-rotation replay
with only the current tag can return an occurrence conflict and leave the
checkpoint pending. Home's unique occurrence key prevents a second Run.

In unreleased 0.3, the same SEP-3415 provider Event can rejoin its Run after
delivery switches between Machine polling and a signed webhook. The replay
comparison uses the same immutable provider evidence in Plain and E2EE
Accounts. The transport cursor and receipt time stay in stored evidence and
are excluded from the comparison. Earlier development E2EE tags included
those fields. Home can still compare those tags on already sealed requests.
Fresh replays of those retained Runs can conflict until an Account content
migration regenerates the tag from the retained evidence.

Follow rule sealing (`follow.set`), Follow personal
receiver traversal/progress, and the requester Session admission Settings floor
retain fresh authority reads.

For a hosted same-Account E2EE or native Sandbox launch, the daemon passes the
admitted launch preferences and Settings revision over the authenticated local
Session host channel. The result belongs to the exact requester Account, Home
and Session. The runner consumes it in memory and rejects a missing or below-floor
admitted revision with `ACCOUNT_SETTINGS_STALE`. The handoff carries no Account
root, Saved Secret or Settings read authority.

A protected host receives only the Settings revision, Pending delivery timing
and Ready notification preview choice when a live Settings hint or reconnect
requires refresh. The daemon checks the exact admitted Account, Home and Session
and reads the current Settings. The host keeps Pending conservative and hides
Ready preview text until it has a current projection. Reconnect recovers the
exact Session transcript and snapshot without an Account changes cursor.

For a protected originating Session, the daemon qualifies the retained
Workflow content with its current Account authority. The Session receives the
frozen step input or selected worker update through the authenticated local
Session channel. The origin still checks the exact transcript for dispatch
and acknowledges only the accepted worker revision.

When the daemon resumes a protected Session from retained custody, it verifies
the Session, Home and Machine installation before reopening Account Settings.
For the same authenticated Account and predecessor key, it can open Settings
with the root from the installed credential. The daemon keeps that root local.
Session-only hosts use the committed transcript's stable local ID to deduplicate
unchanged MCP capability notices after a restart.

When a protected Session opens its native runtime, the daemon can use the
accepted open attestation from the exact Session runner and bound Agent to
publish the Agent's opened runtime descriptor and native conversation identity.
The daemon writes through the Account-owned metadata writer. The native open
selects daemon publication once. In protected mode, the daemon writes the
opening descriptor and the host skips later descriptor events. On a protected
Create, the daemon also owns native conversation identity from the opening
snapshot and later identity events, including when the Agent has no opening
descriptor.
The Session marker records the
open outcome without the private descriptor. Readiness does not depend on the
metadata write. An immediate Stop observes the in-flight write before retiring
the runner.

In 0.3 development, a protected encrypted runner proves the served Session's
layout-1 shared metadata with the Session key admitted at spawn. The writer
requires the exact admitted Session and Home. Shared edits and Agent state,
including native permission requests, carry the existing Account owner
ciphertext through the tuple CAS byte for byte. The CAS also retains the stored
metadata usage timing when the underlying timing inputs did not change.
Runtime capability and facet updates use the native-open daemon channel after
the exact runner records a successful open. Status Actions use the witnessed
Account Action channel. The daemon seals those private updates with Account
custody through the same metadata tuple writer.

In 0.3 development, a follow-up create attestation carrying the provider
Session ID can request persistence acknowledgement. The daemon acknowledges
only after the Account-owned writer confirms that exact ID in the committed
metadata. A refused write returns the writer's typed cause, such as
`requester_session_not_current`. A missing or other failed write returns
`agent_runtime_daemon_service_provider_session_id_persistence_failed`. The
runner never writes this ID itself. A native transcript follow in a protected
create waits for this acknowledgement and receives its refusal.

A finite CLI requester Account admission takes one fresh observation for the
binding's requester Account. Concurrent admissions each issue their own fresh
read. The same full response supplies its Settings floor; the retained encryption
identity still excludes Account and Settings versions. Settings reconnect recovery
also takes its floor from that observation's one fresh response. Machine Action
snapshots and Automation preflight borrow their connection's own Account
observation, independently of requester custody. A claimed Action or Workflow
opens its frozen Account template and trigger content with current custody first.
If the content predates recovery rotation, a purpose-checked read can borrow
verified recovery history for that claim and clears it before creating Run state
or calling an Action. Accepted snapshots and invocation content use the Run key.
A predecessor Home's true currentness-route 404 may fall back to its mode route
for descriptive mode only. That fallback never grants a currentness identity.
Artifact owner reads compare stored mode with this admitted mode. Signed Artifact
transport carries that requester mode in a private host-local facet, omitted from
HTTP headers and JSON; it never borrows the Machine custodian's mode. Requester
Approval stores receive that immutable mode through their executor inputs; a
missing admitted mode fails closed. Standalone stores may borrow their exact
credential's observation. Later writes consume the admission, and the server
decides mode inside its write transaction.
A server mode refusal is terminal: no retry or resealing occurs in that admission.
An in-flight plain admission can send one plaintext write after a plain→E2EE
switch; the server refuses it and stores no content. The next admission observes
the changed mode.

UI storage acquisition defaults to identity usage; outside plugin Account Data, sealing, mutation
and local-only identity/digest operations request
fresh authority explicitly. Workflow list projection borrows validated caller material from
that identity, while the server's admitted Run census supplies the content mode,
recipient envelope and owner witness. The list-only material type carries no
Account cursor and cannot authorize execution. Pages within one list pass share
the material read; detail and execution retain their fresh witness resolver.
Profile projection defers its inner catalog check to the final disclosure after
Artifact opening. A skill-seed migration obtains fresh authority at its actual
write callback. These are 0.3 development paths, with no timer, TTL or settled
authority cache.

Plugin Account Data's `prepareCollectionOperation` borrows the exact Home and
credential's admitted socket identity for Collections, Account KV, sharing,
and private UI-query projection. Data requests do not acquire fresh encryption
currentness. Local identity tags alone acquire fresh authority when their
contract declares identity fields and the observed mode is Plain:
a delayed Plain→E2EE push must not mint an unkeyed digest that can become a
persistent row identity. Concurrent Plain tag calls in the same Home, credential
and Account lifetime share only their pending currentness read; settle releases
the promise, so the next burst reads again. There is no TTL or retained result.
E2EE tags borrow admission; the custody pin already
refuses E2EE→Plain downgrade. Socket pushes and reconnect
update or withdraw the existing observation; readers without that observation
still admit through their own HTTP request. Exact Data absence witnesses and
mutation CAS remain independent. The server enforces persisted Account mode,
and client envelope/material checks still fail closed. A server mode refusal
withdraws the stale observation once; the next demand re-admits without retrying
or resealing the refused operation.

Protected plugin Package Asset archives and hosted UI Artifact reads also borrow
the captured Home and credential's admitted identity. Repeated archives and
platform slots keep the bound request intact instead of fetching currentness
for each read. Hosted publication still obtains fresh currentness for key
fingerprint selection. Server authorization and the generic Artifact envelope
opener continue to enforce access, persisted mode and E2EE material availability.

After the Account-mode decision, each persisted row or domain envelope remains
authoritative for its representation until the canonical transition owner rewrites
it. Callers must not infer mode from a token, credential shape, key presence,
decryptability, or a local fallback.

At every Account-scoped read and write boundary, the persisted Account mode and the
domain envelope kind must agree: plain uses `{ t: 'plain', v }`, and E2EE uses
`{ t: 'encrypted', c }`. A mismatch fails with the domain's typed
locked/inconsistent/migration-required result before content disclosure or mutation,
while preserving the stored value; it must not become absence, defaults, or a
fallback to the other branch.

### UI material-opening ownership (0.3 development)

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
returning to E2EE obtains a fresh owner from genuine available material. Keyless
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

### Public-profile disclosure boundary (development integration)

The [public-profile development contract](../apps/docs/content/docs/accounts/public-profiles.mdx)
requires explicit plaintext disclosure for both Account modes. The development
publication row and domain actions store only the admitted disclosure without
changing Account mode or key columns. The development server advertises
`account.publicProfiles`, enabled by default and configurable by the Home operator.
That advertised capability does not establish released availability or completed
integration validation of the publication, media and rendering paths. Private Usage, settings and draft
Artifact reads retain the Account-mode and envelope admission above. Locked or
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

### Raw Account-KV cipher (0.3 development)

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

### Account pet library (unreleased 0.3)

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
Account-mode transition still requires an empty pet library.

### Shared internal Tasks (0.3 development integration)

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

#### Internal Task comment keys (0.3 development)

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

After recovery-key replacement, ordinary Task and Discussion reads return the
stored recipient envelope for the Account that still has access. The client
uses its authenticated Account recovery history to open retained content.
Edits, grants and recipient repair still require current recipient custody.

Account-mode conversion inventories a Task-linked Discussion against its owning
Task, including unshared Plain Tasks with comments. The client uses the Task
conversion's keys to open the source Discussion key or wrap a new one under the
target Task key. The existing signed Account transaction commits the Task,
Discussion content, and staged attachments together.

Deleting an internal Task atomically deletes its Task-anchored Discussion
thread in the same Task-deletion transaction, retiring the thread, its
messages, and any attachments alongside the Task's grants and key envelopes so
no orphaned unreadable threads remain and no separate key-retention machinery
is needed.

### Shared Collection items (0.3 development integration)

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
item remains unavailable to a keyless Plain recipient. A member who becomes
eligible later, for example by joining a granted Team, gets an envelope the next
time an owner or editor who holds the row key reads it through the sharing
client (`get` or `sharedWithMe`). An addressed `get` reads the row's census.
`sharedWithMe` includes only the censuses with work owed for that page in a
separate best-effort snapshot. The client uses `commit-keys` to seal only what
the census owes, so outsiders and removed members get nothing new. View-only
readers cannot commit keys and skip this step.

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

### Items encrypted before a recovery-key replacement (0.3 development)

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

### Team-owned Artifacts (0.3 development)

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
access gets 404 and no list row.

**Last managing keyholder.** `readTeamArtifactCustodyLossInTx` decides whether a
change would leave an encrypted item with no active Team manager who holds a
usable key. Leaving, removal, suspension within the Team, demotion, Account
erasure, Account replacement, and an Account key or mode change are refused with
`artifact_key_handoff_required` in that case. The person first opens the item
while another manager is in the Team, so that manager receives a key, or deletes
the item, and then tries again. The refusal names the affected items.
Suspending an Account from Home administration and removing a directory source
are not refused. The App, the CLI and an agent's approval request first show the
items that will have no managing keyholder (`readTeamArtifactCustodyReview`).
Those items stay locked for anyone without a key until that person returns.

Keys already received cannot be taken back. Removing someone ends their access on
Home; it does not re-encrypt content they could already read.

### Native exception issues (0.3 development)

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

Lifecycle authority is separate from the grant (D34). Resolve, Reopen, Ignore
and Refresh are Actions admitted per request by the Environment's R16 telemetry
read admission, and the single writer executes them. Anyone who can read the
Environment's telemetry can therefore change an issue's lifecycle, and the
Action results show its status, count and last-seen, but not its title.
Revoking a record's grant withdraws reading the record, not lifecycle edits.
Grantees never write the row, and a readable issue grants no collector access.
The collector looks up an opened exception stack and source excerpt by
Environment, issue fingerprint, and occurrence ID. If the occurrence has
expired, the stack and excerpt are unavailable even while the issue remains.

### Usage accounting (0.3 development)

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

### Provider Account Usage history (0.3 development)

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

#### Daily summaries and detail retention (unreleased 0.3)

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

### Private Profile rows (0.3 development)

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
After SavedSecret source cleanup, a fresh invocation can resume retained-history
cleanup using the exact current raw Settings/version and admitted owned, usable
resources with the deterministic Account/source identity. A still-present,
uncharacterized or stale source supplies no recovered proof. Unrecognized
historical credentials remain cleanup-pending rather than being removed wholesale.
Within one material-demand operation, the Saved Secret owner reuses the current
material admission produced by that recovery when validating the selected
references. It reads material again if the recovery's snapshot was replaced or
the caller requires a reference census the recovery did not request. A later
operation still observes material and access anew.

The predecessor UI's `accountLegacySettingDefinitions` admits
`inferenceOpenAIKey` as a nullable bare Account string, not a SavedSecret object
or binding. The same importer preserves its exact opened value as an `apiKey`
resource under the canonical `legacy-inference-openai-key` source identity, then
removes only that root through captured Settings CAS. Its closed history proof
and fresh-invocation recovery use the same owned-resource authority. Unknown
root shapes remain pending; no replacement inference consumer is introduced.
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

### Notification endpoint catalog (0.3 development)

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

### Private labels and server-readable exceptions (0.3 development)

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
write is a compare-and-swap so a concurrent ordinary save wins. A departed member
receives no new seals, and Plain or legacy-plaintext labels are skipped. The Home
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
has no Account key; the server stores and returns it for approval/status.

Machine Secret Grant environment-variable names are opened by the daemon that
injects the variable. Home uses opaque grant references for admission and routing,
and does not reconstruct the environment binding from a plaintext name. Plain
Accounts use the existing Machine-installation grant envelope and need no Account
encryption key.

Automations shipped in 0.2. New writes seal display content inside their existing
Action-template, Workflow or Event envelopes. Old raw names/descriptions remain
readable until an ordinary save seals them; no migration rewrites old content.

### Machine preset content and setup references (0.3 development)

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

In the 0.3 alpha, Happier Cloud requires a Plain preset to launch a Machine.
Hosted admission returns `hosted_launch_requires_plain_preset` for an E2EE
preset. A person's own Machine can launch the encrypted preset as its keyholding
controller.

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

The preset author allocates a fresh data key for each private-content write and
wraps it for the author and eligible Team Accounts through the Saved Secret
recipient-envelope owner. The controller's custodian Account must be a recipient;
there is no Machine recipient. Its daemon already holds the custodian's Account
material and opens that Account's envelope.
The key-holding Team manager checks for owed preset envelopes at app startup
and when the Account feed delivers a Team change, including changes missed
while disconnected. Home checks the manager's current Team authority and
returns only presets with missing or stale wraps. The manager's app uses the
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

### Private Remote host catalog (0.3 development)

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

### Private Agent, Provider and Connected Account catalogs (0.3 development)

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

### Private prompt catalogs and Role overrides (0.3 development)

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
selection resolver can serve a known Role from that partial inventory, but an
unknown origin returns `role_source_incomplete`; a fresh complete child snapshot
also requires a complete inventory. An inherited full Session Role snapshot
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
prompt content. Plain and E2EE reads retain the Account-mode rules above.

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

### Authoring memory (0.3 development)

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

### Workspace execution config (0.3 development source)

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

### Project setup trust (0.3 development source)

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

### Project Account rows (0.3 development)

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

### Project Source metadata (0.3 development)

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
the Home through the Project Source metadata exception above. The trigger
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

### Review Comment CRUD (0.3 development)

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
retain the anchor kind, not raw path or message-hash indexes. Typed finding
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
ceiling; the containing Account transition retains its existing
8,000,000-byte UTF-8 request boundary.

### Account-scoped ciphertext in 0.3 development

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
and seals the decision with that Settings version for the exact signed request.
The foreign custodian compares the version with the one the Home attests. It
refuses a decision made from older Settings before the Action runs, so a newly
saved Ask cannot be bypassed. That refusal carries the cause
`requester_settings_changed`, so the app asks the person to send again with their
current Settings. Otherwise it uses the admitted decision and verifies its own
execution requirements. A detached Run can keep that admitted authority for its
own lifetime. Actions that need the requester's C2 Settings or saved secrets
return a typed refusal when that material is unavailable.
Replaying a stored Ask after the person's Allow is the exception: the Allow is itself the newer decision, so that replay
skips the version comparison for that Ask's own root (matched by Action and request identity), and the
requester's Settings stay withheld.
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
`settingsWithheld`, reads no Account Settings from the Home, and its Agent can
use only safe Actions that only read, because the person's own Off and Ask
choices are unknown there.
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
`enroll_pq` stays refused for Plain Accounts. For an unenrolled Plain Account,
`prepare_pq_enrollment` replies `ready` with the enrollment facts, and the
Account's first conversion to E2EE admits the enrollment inside the conversion.
That admission requires a Plain Account with no PQ enrollment, no recovery
history and no predecessor reader, and it refuses a candidate that names one.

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
Account Settings → Devices names the Machines whose content readers still
hold up the switch, including offline readers.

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
Its write activation
stays disabled in this development slice. The Account write rollout requires
composed reader admission and current writer evidence.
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

### Terminology and rollout status

Older descriptions used **keyed** and **keyless** as shorthand for whether
`Account.publicKey` was present. That shorthand is superseded because authentication
credentials, Account mode, and the representation of an existing row are separate
facts:

- **token-only credential** means a bearer token with zero Account E2EE material;
- **E2EE credential** means a credential carrying real legacy or data-key material;
- `Account.encryptionMode` authorizes the representation of new account-scoped writes;
- an existing row's persisted representation remains authoritative until an explicit
  migration rewrites it.

Bearer-token, OAuth/OIDC, GitHub, or mTLS authentication is sufficient to authorize a
plain account. It does not create encryption material and must not be used to derive
any.

Current development source contains the token-only credential shape, mode-aware
domain readers, the stored-content caller declaration, and the Session layout-1
path. Clients do not preflight stored-content server versions before Account-mode
reads, authentication, Machine operations, hosted Sessions, Todos or Voice History.
Account currentness, signed identity, storage policy and encryption material still
decide whether the operation can proceed. Source presence alone is not proof that
the complete token-only onboarding flow has passed its persistence, composed and
platform checks. Components update together; readers retain 0.2-created data.

The server's current advertised stored-content implementation is protocol `4`,
while protocol `2` remains the minimum compatibility floor for incumbent
stored-content operations. Current callers advertise the cumulative V4 contract,
which covers both the optional Session-access response witness and Account Settings
writers that preserve complete raw Profile rows, with
`x-happier-account-stored-content-protocol: 4` on HTTP and
`accountStoredContentCompatibility:{v:1,protocolVersion:4}` in Socket.IO auth.
The `/v1/features` discovery request remains header-free. Before discovery, current
clients send their implicit cumulative V4 declaration on ordinary requests so a cold
Settings restore is identified as profile-preserving; explicit operation declarations
remain unavailable until the server advertises support. Missing or malformed
declarations identify legacy callers; they do not reject the connection.
Operations that must read or write the current stored-content representation return a
typed `client-upgrade-required` result to a legacy caller, while operations that remain
safe without interpreting that representation continue to work. There is no operator
`observe`/`required` activation mode for account stored content.

Both `/v1/account/settings` and `/v2/account/settings` require the V4 writer
declaration before replacing the shared Settings document. The server does not inspect
the opaque body for Profile fields: released 0.2 writers normalize whole Profile rows
through an older closed schema and can erase V2 fields even during an otherwise
unrelated Settings write. Reads and unrelated operations remain available, and no
parallel Profile representation or dual writer is maintained.

The settled source boundary is green for genuine token-only OAuth/mTLS, the E2EE-only
Account cipher, corrupt local-key handling, the single UI Settings normalizer, Memory
Settings typed errors, Machine/Todo/Artifact fences and current producers, the global
declaration, Session layout 1 across Protocol/server/CLI/UI/runtime, the
Provider/MCP/Memory/resume/attach/prompt-Artifact consumers, and the final Connected
Services handoff, which reports 226 tests green. Current Protocol, Server, CLI, and UI
TypeScript 7 are green. These results do not by themselves close
mixed-version, live, database, two-client, daemon, or platform proof.
Account-transition amendment
`PLAINTEXT-ACCOUNTS-2026-07-30.7` is source-green at its Protocol, server, CLI, and
UI first-key owner/Settings/callback/storage boundaries. The UI retains one bounded,
server-scoped OAuth or mTLS continuation, expires it explicitly, stores the callback
pending handle before migration, and performs one exact retry from authoritative E2EE
Settings hydration without starting a new challenge. Credentials persist before
custody clears. The root-independent pre-provenance rerun is green at 40/40, and
direct UI TypeScript 7 is green. The final implementation now persists the strict
literal `migrationSubmissionAttempted?: true` marker with the pending handle before
the first migration POST; a failed custody write produces zero POSTs. Only a
definitive first-submission 4xx except 408/429 may clear custody. Ambiguous transport,
5xx, 408/429, commit-observed/post-persist failures, and every later failure retain
custody. The root-independent final rerun is green at 45/45, direct UI TypeScript 7 is
green, and the scoped diff check is green pre-gap evidence. The two source corrections
have since landed: first-key resume owns one exact POST per resume with hidden API
backoff disabled only for this path, and marked active-server mismatch retains custody
before rejection with zero POST/persist/clear while unmarked mismatch keeps prior
cleanup. Module-local mutation serialization and bounded primary→legacy→global lookup
close the stale-state race and legacy-reader omission; root-independent evidence is
67/67 including exact concurrency, direct UI TypeScript 7, and scoped diff green.
Cross-tab/worker serialization remains a platform residual. Approved amendment
`PLAINTEXT-ACCOUNTS-2026-07-31.8` closes the logout/account-replacement decision:
ordinary logout and different-token replacement must fail before credential or app
state mutation and route to **Finish encryption setup** while marked custody exists.
Successful same-token recovery keeps the user signed in for recovery-key backup/copy.
Only a separately confirmed destructive abandonment may exact-clear that marked
record before credentials are removed or replaced; its warning must state that E2EE
may already have committed and discarding the pending key may permanently lose
Account access. Token invalidation is not safe abandonment. Amendment `.9` is the
current approved contract and extends these `.8` outcomes. The
[canonical plaintext-accounts plan](../.project/plans/happier-plaintext-accounts-keyless-external-auth-and-account-data-envelopes-2026-02-23.md)
owns mutable execution status, exact source evidence, and open database/live/platform
gates. Source evidence described here does not by itself activate the feature.

### Key ownership

| Material | Plain account | E2EE account | Owner and purpose |
|---|---:|---:|---|
| Account E2EE material | absent | present | Client-side confidentiality for account-scoped E2EE content |
| Session data key | only for a retained E2EE Session | per E2EE Session | Session transcript/metadata confidentiality |
| Server at-rest key | optional | optional | Server-owned database/backup exposure reduction |
| Device-local key | present per device | present per device | Local secret/cache/daemon restart persistence |
| TLS/auth material | present | present | Transport and account authorization, never content-at-rest encryption |

In current 0.3 development source, a plain Account may retain genuine predecessor
credential material for retained encrypted history, including E2EE Sessions and
their Automation templates. This is historical custody, not active Account E2EE
material: persisted Account mode still controls every Account-scoped read and write.
Ordinary same-Account token refresh preserves genuine retained keys in the existing
scoped credential. An unknown predecessor Account binding refuses refresh without
changing its stored bytes; a known different Account never adopts those keys.

A CLI token-only credential write for a different Account on the same Home
replaces the credential and drops this computer's stored keys for the previous
Account. The owner accepted this behavior on 2026-11-23 because refusing the
replacement would block Account switching. The previous Account's keys can be
recovered through its Account recovery path. In `cliAccountServiceSetupEntry.ts`,
`commitHomeCredential` uses its own same-Account comparison to distinguish
conflicting key material from missing material during setup.

In the 0.3 development app, Settings checks before recovery-key disclosure.
An enrolled password unlocks the key. A passwordless Account can confirm
disclosure on a device that holds the key. Encryption conversion reuses the
existing password envelope and key-entry flows without storing an entered
secret in a content-key credential.

Terminal and Home QR provisioning read the authenticated target Home's persisted
Account mode: a plain Account provisions typed token-only material even when this
device retains historical keys. E2EE provisioning requires genuine material whose
fingerprint matches authenticated currentness from that exact Home; missing or stale
material refuses before sealing.

In 0.3 development source, a person approves a requester-displayed Home QR invite
in the signed-in app or at an interactive CLI. The approver shows the joining
device, Home, and selected Account. For an E2EE Account, approval releases the
current Account keys to the joining device. Both clients use the shared Home QR
lifecycle to verify the requester proof before sealing and sending completion to
the bound Home. The `account.devices.approve` Action is unavailable to Agents
and MCP.

The CLI supports unattended approval with `auth approve --confirm` for device
codes and `auth approve --json --public-key` for scripted terminal enrollment such
as `home create --ssh`. Any process with shell access on a machine where the CLI
is signed in can run these commands.

The confirmed Forget operation remains an exact credential replacement.
A retained template opens only after its explicit predecessor Session binding is
resolved through that Session's authenticated envelope. Without the key it remains
locked and deletable. Account transition completion and template recovery preserve
historical credentials even when an inventory finds no encrypted dependencies:
another key-holding client can create an E2EE Session after that read. Returned
encrypted trigger definitions and opaque predecessor Run summaries retain their
existing locked/plain-Account reader rules.

In current 0.3 development source, a retained encrypted Automation bound to an
E2EE Session on a now-plain Account is paused and listed as **Needs your review**.
An ordinary list read may pause it, but never opens or replaces its ciphertext.
Opening the row deliberately uses that device's authenticated retained-Session
key path to prepare an in-memory Workflow draft. The draft is not published into
the shared trigger-list state. **Save** is explicit consent to write a normal
Account-plain Workflow through the canonical trigger writer; the Session's own
E2EE envelope and key custody do not change. Missing keys, failed authentication
and conflicts leave the template untouched. Automatic Account recovery still
reports `retained_e2ee`, not a plain conversion.

On a plain Account holding historical credentials, **Forget the old encryption key**
uses the client-placed `account.encryption.historicalKey.forget` Action. Settings,
Agent/MCP requests and plugin SDK callers share its scoped credential owner.
Agent/MCP requests cannot waive present-user approval; a headless executor without
the invoking client's credential custodian returns typed unavailability rather than
discarding a daemon's credentials. The device owner always requires destructive
human confirmation and returns `forgotten`, `nothing_retained`, or `cancelled`.
It lists known encrypted Sessions,
templates/trigger sets and Run history before confirmation; incomplete inventory
prevents discard. The warning covers encrypted Sessions created after the listing
as well. It adopts token-only credentials through the existing scoped credential
owner, with Account mode/currentness and expected-credential checks. Server content
is not deleted, and automatic recovery never invokes this action.

For predecessor templates with a plain target or no Session target, the existing
Account transition converter performs explicit one-time recovery to canonical plain
content using genuine historical material and the template-version CAS. Failed
decryption leaves the row locked, and a conflict never overwrites the newer row.
This recovery neither creates Account keys nor changes the retained Session's mode.
The invoking client's `account.encryption.automationTemplates.recover` Action owns
this operation, and the Account recovery control calls that same Action. It reports
each template as `recovered`, `already_plain`, `retained_e2ee`, `locked`, or
`conflict`. It requires present-user authority; Agent/MCP discovery does not waive
the human-approval floor. A client without historical key custody returns typed
unavailability. Recovery retains the historical credentials; only Forget discards
them after human confirmation.

### Account mode admission (downgrade pin)

An E2EE→plain transition carries no proof another device can verify, so a
device does not take a Home's word that its Account became plain while it holds
active Account E2EE material. Each device classifies the material it stores:
**active** (the default, including every credential written before this marker)
or **historical**. The marker is device-local (`custody: 'historical'` beside the
key bytes in the UI credential record and the CLI `access.key`); it never changes
the bytes and is never sent to a Home.

One pure decision, `admitReportedAccountMode` in `packages/sync-client`, admits a
Home-reported `plain` only when this device's custody is historical or absent.
Active material plus a reported `plain` is the typed, locked, non-retryable
`account_mode_downgrade_unverified`; nothing is written in plaintext. The existing
mode owners consume it (UI `readAccountEncryptionCurrentness` and
`fetchAccountEncryptionMode`, the shared socket observation's refresh and push, CLI
`readAccountEncryptionModeOnce` and `fetchAccountEncryptionCurrentnessFromServer`);
writers keep consuming those owners and add no check of their own. Custody comes from
the credential the caller holds; a CLI caller that holds only a bearer reads the
stored credential for that bearer.

In unreleased 0.3, the unrestricted Account Sync socket receives an initial
`update-account.encryptionCurrentness` snapshot after registering for committed
Account updates. The observation borrows a snapshot already received before demand
instead of repeating the bootstrap HTTP read. If demand arrives first, including
on a Home without this producer, the existing HTTP reader settles it immediately.
Existing sequence handling ignores an older snapshot if a committed push arrives
first; socket withdrawal settles pending readers. There is no push-only wait.
Matching server and app sources load together under the 0.3 direct cut.

In 0.3 development, app email sign-in applies this decision before sending a
password when prelogin reports `plain_password`. Prelogin carries no Account
identity, so active keys for the target Home block the POST. Account Service
sign-in also considers active keys retained for the selected service.

In 0.3 development, the app opens live Account Settings under the mode held by
the matching Home's Account observation. If the observation has no held mode,
including on predecessor Homes, a Plain envelope goes through the same admission
decision with the socket's existing credentials. A refusal leaves the current
Settings in place and records its reason through the existing sync log.
Local Settings persistence keeps authenticated `enc-v2` secret strings in
their original framing. A consumer opens them with the current scoped
Account content root. Predecessor `enc-v1` values use the existing read keys.

Interactive Settings history restore also applies this decision to the chosen
Plain snapshot before merging it into live Settings. Active custody returns
`account_mode_downgrade_unverified` through `settings.invoke` and the app shows
**Encryption change needs confirmation**. Encrypted snapshots and Plain
snapshots with historical or absent custody follow the ordinary restore path.

Own-Account Machine rows migrate with the Account, so a Machine row the Home reports
plain is a Home-reported Account mode. `admitMachineRowPlainMode` applies the same
decision where a row resolves plain: UI Machine sync (which locks the row for every
store-derived Machine writer), owner content-key preparation, the UI server-scoped
Machine RPC row path (`resolveScopedMachineTransport`, shared by scoped RPC and live
streams; custody comes from the scoped credential), the CLI published-Machine codec
(Machine RPC, inventory, requester projection), and the SDK's Action target
(`resolveMachineProtectedActionMaterial`). A foreign custodian's row keeps that
custodian's resource mode.

The SDK applies the same owner to what an API token sends. A token that carries Account
content keys counts as active custody, so it refuses a child-token label for an Account
reported plain (`admitReportedAccountMode`), and a live Session reported plain whose row
still carries an encrypted data key (`admitReportedSessionMode`). A token cannot
reclassify its keys: after a real move to plain, create a new one.

Custody becomes historical only through this device:

- the converting device, after its own committed E2EE→plain migration, keeps its
  keys and marks them historical; a retained-key plain→E2EE re-enable marks them
  active again;
- another app device shows **Switched to unencrypted on another device** in
  Account encryption settings with one action, **Keep keys and continue**. It is a
  local human decision, deliberately not an Agent-invocable Action;
- `happier auth keep-encryption-keys` asks one y/N after confirming the Home reports
  plain. A running daemon re-reads custody on its next fresh read and re-admits at
  its next reconnect or restart. A CLI keyless sign-in to the same Account keeps
  retained keys with their current custody, so an active pin stays active, and
  `happier auth email login` refuses a Home-chosen `plain_password` flow with
  `account_mode_downgrade_unverified` before the password is sent while the
  selected Home's stored credential pins active keys.

An enrolled daemon that detects this refusal while refreshing its Machine
snapshot retires its RPC codec. On the current authenticated Home transport it
returns `account_mode_downgrade_unverified` as a content-free RPC refusal so the
Machine's presentation can surface recovery. The same daemon publishes that fact
on the authorized Machine change feed, where cold readers and readers with
Monitoring Off receive it. The retired codec cannot open or publish Machine
content. A newly admitted Machine snapshot clears the published refusal, including
when the running daemon reconnects after the owner has kept its keys.

Removing the keys stays the confirmed **Forget the old encryption key** Action.

### Device-local secret sealing

Device-local sealing is deliberately separate from account encryption:

- the CLI/daemon owns one private key file at
  `~/.happier/device-local-secret-key.json`;
- the file is created once with publish-if-absent semantics so concurrent daemon
  startup cannot replace another process's key;
- protection is applied by one owner,
  `apps/cli/src/utils/fs/protectedLocalState.ts`, for every private local file the
  CLI/daemon writes — device-local key, bearer credentials, capability file,
  machine-local records alike. POSIX installations enforce a private parent
  (owner-owned, no `0077` bits) and a `0600` file mode; Windows cannot express a
  POSIX mode, so it applies and then verifies a protected DACL (inheritance
  disabled, owner plus `LOCAL SYSTEM`, full control, no reparse point) through
  `packages/cli-common/src/fs/windowsProtectedAcl.ts`. A Windows install where that
  DACL cannot be proven fails closed rather than publishing an unprotected file;
- the key is 32 random bytes and is never derived from a bearer token, account key,
  installation signing identity, Machine identity, or server response;
- local secret payloads use AES-256-GCM with a random 12-byte nonce and
  `session_respawn_environment` purpose-bound AAD;
- opaque local identities use HMAC-SHA-256 with the same device-local key and the
  distinct `external_session_transcript_refresh_cursor` purpose; this hides the raw
  Agent cursor without turning it into an Account identity or uploading the key;
- local Memory settings secrets use a 32-byte key derived from the same device-local
  root with HMAC-SHA-256 and the distinct `memory_settings_secrets` derived-key
  purpose. Current CLI writes seal with that derived device key; reads also accept
  supported legacy credential-derived keys for compatibility. The derived key is
  neither Account material nor portable cross-device custody;
- daemon Memory indexes contain plaintext derived summaries, transcript chunks, and
  embeddings. Their root directory and SQLite main/WAL/SHM files use the same
  protected-local-state owner before sensitive rows are written; SQLite sidecars
  created later inherit from that protected root. An unsafe or symbolic-link root
  is rejected rather than used;
- corrupt or missing ciphertext fails closed. A corrupt existing key file is never
  silently replaced, because doing so would make all prior local ciphertext
  permanently unreadable without explaining the loss.

New daemon respawn descriptors use `device_local_v1`. The existing
`account_scoped_v1` descriptor remains a read-only compatibility shape for markers
written by the supported predecessor. Canonical writers do not dual-write both
representations, and the compatibility reader can be removed once those markers are
no longer reachable.

Device-local sealing protects files on that device. It does not turn plaintext
account data into E2EE data, does not make local data portable to another device, and
must never be uploaded as an account recovery mechanism.

The secure External Session transcript-refresh path reads the existing
`StoredCredentials` union and requires the daemon to inject this device-local custody
explicitly. It has no Account-key/HMAC fallback and no second local secret store.

### Machine-local Agent native-resume records

Same-Session Agent transition can return to an Agent used earlier in the same Session by resuming
that Agent's own native session. The record holds the Agent's own conversation id and the transcript
seq it last saw (`{ v, vendorResumeId }` plus `departureSeqInclusive`) — **not a continuity proof**;
the proof mechanism was removed, so there is no pre-check, no `stat()` and no liveness probe. It is
machine-local because a vendor session on one machine cannot be resumed on another, and it is
deliberately kept off the wire. It is machine-local state, not Account data.

`apps/cli/src/session/handoff/metadata/localSessionHandoffMetadataStore.ts` owns the record:

- path `<activeServerDir>/session-handoff/agent-native-resume/<hash>.json`, where `<hash>` is
  SHA-256 over a domain-separated tuple (`happier.local-agent-native-resume.v1`, Session id, Agent
  id). Filenames therefore disclose neither the Session nor the Agent, and the plaintext keys inside
  the record are re-verified against the request before it is used;
- written and read through `writeProtectedLocalStateFileAtomic` /
  `readProtectedLocalStateFile` (`apps/cli/src/utils/fs/protectedLocalState.ts`): directories `0700`,
  files `0600`, forbidden bits `0077`, and an atomic tmp+rename replace whose verification is of the
  path's permissions, not a content read-back. `writeAgentNativeResumeRecord` returns `void`: every
  read `safeParse`s, so a partial file already reads as absent and a read-back could only restate
  that;
- a corrupt or unreadable record resolves to `null` and the target Agent starts fresh. It is never
  silently rewritten;
- the record is **not** discarded when the target Agent starts. A discard was not observable and was
  not garbage collection either, since nothing sweeps the directory; a later departure overwrites the
  record instead. Orphaned records after Session deletion are a disclosed residual — no Session-delete
  signal reaches this store.

This is file protection on one machine, in the same sense as device-local sealing above: it is not
Account material, it is not portable to another device, it is never uploaded, and it confers no
account-scoped confidentiality. It is distinct from device-local *sealing* — the record's contents
are not encrypted with the device-local key; its protection is filesystem permissions plus a
non-identifying filename. Do not promote it to an Account-scoped identity or reuse it as a recovery
mechanism.

`../0.2` has the same device-local record in
`apps/cli/src/session/handoff/metadata/localAgentNativeResumeRecordStore.ts`. Its dedicated module
and dev's combined metadata store are a file-layout difference only: both use the same protected
path/strict stored shape and byte-compatible record. The record never crosses the wire, so a return
on a different machine still starts fresh with full bounded context.

## Overview

```mermaid
graph TB
    subgraph "Client (CLI/Mobile)"
        Plain[Domain Data]
        Mode{Persisted mode}
        ClientEnc[Client E2EE]
        PlainEnvelope["{t:'plain',v}"]
        B64[Base64 Encoded]
    end

    subgraph "Transport"
        Wire[HTTP / WebSocket]
    end

    subgraph "Server"
        Store[(Postgres)]
        ServerEnc[Server Encryption]
        Tokens[Service Tokens]
    end

    Plain --> Mode
    Mode -->|e2ee| ClientEnc --> B64 --> Wire --> Store
    Mode -->|plain| PlainEnvelope --> Wire --> Store
    Tokens --> ServerEnc --> Store

    style Plain fill:#e8f5e9
    style B64 fill:#fff3e0
    style Store fill:#e3f2fd
```

## Design goals
- Keep the server blind to E2EE content.
- Keep plaintext accounts genuinely keyless and server-readable by explicit user/server
  policy.
- Use explicit, stable binary layouts so clients can interoperate across versions.
- Prefer simple, consistent base64 encoding on the wire.
- Keep account, Session, server-at-rest, device-local, and transport key ownership
  separate.

## Encryption variants

```mermaid
graph LR
    subgraph "Variant Selection"
        Check{Has dataKey?}
        Check --> |No| Legacy[Legacy NaCl]
        Check --> |Yes| DataKey[DataKey AES-GCM]
    end

    subgraph "Legacy"
        L1[XSalsa20-Poly1305]
        L2[32-byte shared secret]
    end

    subgraph "DataKey"
        D1[AES-256-GCM]
        D2[Per-session/machine key]
    end

    Legacy --> L1 & L2
    DataKey --> D1 & D2
```

E2EE branches currently use one of two encryption variants. Plain branches do not
choose either variant and do not enter the Account cipher.

### 1) legacy (NaCl secretbox)
Used when the client only has a shared secret key.

**Algorithm**: `tweetnacl.secretbox` (XSalsa20-Poly1305)
- **Nonce length**: 24 bytes
- **Key length**: 32 bytes

**Binary layout** (plaintext JSON -> bytes):
```
[ nonce (24) | ciphertext+auth (secretbox output) ]
```

```mermaid
packet-beta
  0-23: "nonce (24 bytes)"
  24-55: "ciphertext + auth tag"
```

### 2) dataKey (AES-256-GCM)
Used when the client supports per-session/per-machine data keys.

**Algorithm**: AES-256-GCM
- **Nonce length**: 12 bytes
- **Auth tag**: 16 bytes
- **Key length**: 32 bytes

**Binary layout**:
```
[ version (1) | nonce (12) | ciphertext (...) | authTag (16) ]
```

```mermaid
packet-beta
  0-0: "ver"
  1-12: "nonce (12 bytes)"
  13-44: "ciphertext (...)"
  45-60: "authTag (16 bytes)"
```

- Historical and generic non-message writers use version `0`; framed SessionMessage writers use version `1` as described below.

In current development source,
`packages/protocol/src/crypto/sessionDataKeyBundleV0.ts` owns AES bundle
framing for versions 0 and 1, the 12-byte nonce and 16-byte tag boundaries, and
the existing serialized JSON value format. `packages/protocol/src/crypto/sessionDataKeyBundleWebCrypto.ts`
owns the shared browser WebCrypto seal/open implementation. This extraction leaves
the version-0 wire bytes unchanged.

The UI's `AES256Encryption` and browser AES wrappers consume those owners while
retaining the generic native string-cipher adapter and native-worker batching
path. New SessionMessage encryption uses the native byte-AES path described
below. The CLI's data-key adapter retains synchronous Node AES-GCM and delegates framing and
serialization to Protocol. These are platform adapters, not separate bundle
formats; the shared open result distinguishes authenticated content, unsupported
framing, authentication failure, and authenticated invalid JSON. This describes
development implementation ownership, not released SDK availability.

### SessionMessage content bytes (0.3 development)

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
in its original format when copied into SessionMessage. Pending and other
content domains will adopt new writes in later batches. This describes
unreleased 0.3 development; 0.2-created data remains readable in 0.3, while old
binaries reading newly written version-1 data are not a supported coexistence
or rollback direction.

### Other stored-content bytes (0.3 development)

The server's `storage/storedContent.ts` owns lossless physical encoding for
SessionMessage and Session System Record envelopes, Session metadata and Agent
state, Machine metadata and daemon state, Automation Run results and Workflow
checkpoints, and Account settings snapshots. Canonical ciphertext is stored in
nullable byte siblings; read owners reconstruct the original domain envelope or
text before projecting it to clients. This does not decrypt content or add
server-side compression. Plain content and noncanonical historical spellings
retain their original representation.

JSON envelopes with only the ordinary encrypted discriminator and ciphertext
use JSON null alongside the bytes. Additional envelope fields, canonical text
serialization, and the Workflow cipher prefix remain in the original column as
a representation shell. Bare ciphertext text uses an empty text shell. Writers
clear the byte sibling when replacing byte-backed content with plain or
noncanonical text. The additive migrations do not rewrite historical rows.

Provider Account Usage History stores complete records with nested sealed
payloads, rather than root encrypted envelopes. Its payload remains unchanged;
it does not use a table-specific variant of the storage codec. The 0.2 upgrade
converter remains separately owned and consumes the same storage encoder for
the domains it converts. Old server binaries reading new byte-backed rows are
not a supported rollback direction.

## Live-stream frame and input transport (0.3 development)

Live-stream socket payloads follow Account mode explicitly. Pixels are represented as
`{ t: 'plain', v: <base64> }` or `{ t: 'encrypted', c: <base64 ciphertext> }`; input
sidebands wrap the complete typed control object instead of exposing text, coordinates,
event or lease details on E2EE paths. No key is generated, fabricated or consulted for
a plain Account.

`machines/peer/mediation/stream/payloadV1.ts` in Protocol owns seal/open and validation,
using the incumbent Machine content cipher (`MachineContentCodec` in the daemon,
`MachineEncryption` in the UI), with its existing legacy/data-key framing. The authenticated
content contains the purpose `machine_live_stream_v1` and the decoded envelope. Opening
reconstructs and compares all clear routing/frame headers, so changing the source, target,
viewer socket, stream or sequence cannot redirect authenticated content. Missing keys,
mode mismatch, wrong keys and binding mismatch return typed failures before disclosure
or input dispatch; neither encrypted failure nor an absent mode becomes plaintext.

The server admits against persisted `Account.encryptionMode`, meters actual transport bytes
(including cipher overhead), and never opens frame/input ciphertext. Capture and player
objects remain decoded only inside their processes. The former advisory `encryption`
metadata is not a security contract and has been replaced by mandatory payload envelopes.
This describes current development source, not published-release or live-certification
evidence. See [Peer mediation](peer-mediation.md#live-stream-payload-privacy-03-development).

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

A supported historical import may submit a comparison digest of the original normalized
inline envelope through its authorized write transaction. Plain envelopes use canonical
JSON and ciphertext uses the original encoded string. A matching existing inline
row keeps its prior content and sequence. The digest is used only for the comparison.
This describes the development format under review. Deployment activation and the
loaded reconnect journey have separate gates.

## Daemon speech stream payloads (0.3 development)

Daemon Voice STT audio follows Account mode, the same way Session content and the RPC
compatibility path do. Owner ruling 2026-10-31 "Voice relay audio encryption".

- **E2EE Accounts.** The daemon issues a random 32-byte stream key in the
  `daemon.voiceInference.stt.stream.start` response. It does so exactly when the content
  admitted for that call is E2EE (`RpcHandlerContext.contentMode`, the codec its reply is
  sealed with). The key therefore leaves only inside that sealed, call-bound RPC response.
  A call admitted without content is refused, never treated as plain.
- **UI mode decision.** The UI takes plain or sealed from the content mode the Machine RPC
  owner reports for the start call (`onContentMode`), never from key presence. A keyless
  start under E2EE fails typed and cancels the stream before any frame is sent.
- **Frame sealing.** Each tunnel data payload is AES-256-GCM under that key. The nonce
  derives from direction and the stream's strictly contiguous sequence. The AAD binds
  `streamId` and `generation` once.
- **Daemon admission.** The daemon authenticates the next tunnel frame with the stream
  key and seals its reply with that key. Compatibility chunks and replies travel
  inside the E2EE Machine RPC envelope, or on the confidential loopback-direct or
  peer-direct route, where the audio never reaches the server. The stream manager
  admits those chunks by the admitted content mode of each authenticated RPC and
  reorders them before contiguous PCM intake. It refuses
  plaintext PCM for a keyed stream before native intake. The transcript-bearing finish
  travels on the E2EE control RPC.
- **Plain Accounts.** No key is issued and frames are plain PCM, as on the RPC
  compatibility path.
- **Owners.** `machines/peer/mediation/stream/payloadV1.ts` owns the nonce, AAD and key
  shape. The relay authorization still binds the exact Voice attempt. The relay routes
  opaque bytes and never classifies them. The former Voice-only
  `peerApplicationEncryptionV1` envelope (per-stream X25519 install/confirm, JSON frames) is
  removed. This describes development source, not released or live-certified behavior.

## Data encryption key (dataKey variant)

Unreleased 0.3 Protocol derives a 32-byte content root and a separate 32-byte
Account signing seed from the existing recovery secret. The content root derives
distinct keys for each SELF envelope purpose, each Account-scoped ciphertext
kind, and the Account's X-Wing recipient seed. The two initial branches use
distinct derivation labels `Happier Content Root` and `Happier Account Signing`
with path `v2`.

### 0.3 release claim limits

Initial enrollment uses the existing recovery secret `S`. A recorder who later
breaks a 0.2 classical account-link or legacy terminal exchange that carried `S`
can recover it and derive the new content root, recipient keys and Account signing
keys. Hardened pairing protects later exchanges under its own requirements.
Earlier recordings and retained copies of old pairing responses keep their original
exposure. A voluntary recovery-key rotation is planned to derive future keys from
a fresh secret while retaining access to historical content.

Existing Session data keys, predecessor lookup tags derived from `L`, and already
issued content credentials keep the protection they had when issued. Retained
keys can still open content encrypted under them. The 0.3 design keeps predecessor
readers and re-seals only the supported active secrets when the Account write policy
switches. Already-issued bearers follow the existing expiry and revocation policy.

The CLI Account KV writer selects the ciphertext format from admitted Home
Account currentness. When that policy switches, it writes the current Account
envelope. A re-paired terminal can read retained predecessor Account KV rows
with its current content root and the Home's authenticated, signed recovery
history. The reader checks the Account, Home, recovery locator, and current
recipient binding before borrowing those keys for the read.
Native recovery-key sign-in stores the original content key and the current
root, and registers its Machine with that stored credential, so every later
start claims the same content key. When that credential has no locator, the reader verifies the signed
history's locator against authenticated Account currentness.
Retained predecessor custody cannot seal a new raw KV row or a nested
Account ciphertext. Both entry points use the admitted Account write policy.

Transport protection applies separately to each hop that negotiates hybrid key
exchange. Application content protection depends on the loaded client, the Account
write policy and the format actually used for that content. Release claims remain
conditional on composed validation and independent security review.

### DEK envelope formats

The fixed DEK suite table allocates tag `00` and 105 bytes for predecessor NaCl
boxes, tag `01` and 73 bytes for purpose-bound SELF secretboxes, and tag `02`
and 1169 bytes for recipient OTHER X-Wing draft-11 envelopes. Tag `00` is
reserved for predecessor reads in the new profile. The existing box format
below describes the predecessor profile. Sealers require an explicit purpose.
The shared Session and Machine owner sealer uses the caller's admitted content
root for SELF or the admitted predecessor public key for BOX. The predecessor
encoding keeps its historical bytes. The current suites use the purpose to bind the key to its
intended use.

Protocol wire schemas use the same fixed tag and byte-length checks as the
envelope codec. The Session grant schema also requires a recipient key
fingerprint alongside an OTHER envelope.

The shared resource census can carry the signed Account X-Wing recipient with
its independently admitted Ed25519 locator. The Home projects the locator from
the Account record after qualifying the resource audience, including self or
custodian. For another Account, a sealer checks the proof against that locator
and the captured Home and Account IDs. An original `v: 1` proof carries the
locator's Ed25519 signature. A rotated `v: 2` proof does not: the Home verifies
the locator's key-challenge signature and `previousBindingDigest` when it admits
the rotation, but it stores and serves only the new binding and its ML-DSA
possession signature. For a rotated recipient this check therefore trusts the
Home. The caller's own row is pinned to local custody instead, as described for
currentness above. The fenced resource commit rechecks live access, the envelope
suite and the recipient's current binding fingerprint. The predecessor wrap
can still serve an admitted reader with matching predecessor custody. A
predecessor wrap does not satisfy a current receipt or owed-census check after
activation.

```mermaid
flowchart LR
    subgraph "Key Wrapping"
        DEK[Data Encryption Key]
        Eph[Ephemeral Keypair]
        Box[tweetnacl.box]
        Bundle[Key Bundle]
    end

    DEK --> Box
    Eph --> Box
    Box --> Bundle

    subgraph "Content Encryption"
        Plain[Plaintext]
        AES[AES-256-GCM]
        Cipher[Ciphertext]
    end

    DEK --> AES
    Plain --> AES --> Cipher
```

When `dataKey` is used, the actual content key is encrypted for storage/transport.

**Algorithm**: `tweetnacl.box` with an ephemeral keypair.
- **Ephemeral public key**: 32 bytes
- **Nonce**: 24 bytes

**Binary layout**:
```
[ ephPublicKey (32) | nonce (24) | ciphertext (...) ]
```

```mermaid
packet-beta
  0-31: "ephPublicKey (32 bytes)"
  32-55: "nonce (24 bytes)"
  56-87: "ciphertext (...)"
```

This blob is then wrapped with a version byte before being sent/stored:
```
[ version (1 = 0) | boxBundle (...) ]
```

The resulting bytes are base64-encoded and placed in fields such as `dataEncryptionKey` for sessions/machines/artifacts.

The fixed data-key envelope is exactly 105 bytes — version `0`, a 32-byte ephemeral
public key, a 24-byte nonce, a 16-byte tag, and the wrapped 32-byte data key — which is
140 characters of padded Base64. `crypto/encryptedDataKeyEnvelopeV1.ts` is the sole
codec for it; `crypto/boxBundle.ts` stays a generic variable-length box and never
acquires 32-byte semantics.

In 0.3 development, the UI's web crypto adapter opens these envelopes in a Web
Worker using that same Protocol codec. The existing source-asset build prepares
`public/happier-crypto-worker.js`, so this also works with a single Expo bundle.
The adapter module reuses one Worker across Encryption instances and queue
dispatches, serializing concurrent scopes on that transport. Each dispatch transfers
owned input buffers and receives transferred key buffers; the Worker wipes
recipient keys after each request.
Errors and active caller cancellation terminate the Worker; a later dispatch
creates its replacement. Cancelling a queued caller leaves active work intact.
The router admits fixed-size envelope opens to available web and native workers
even when the batch contains only one envelope. JSON-content operations retain
their generic payload and batch-size floors.
Web envelope inventories drain the existing queue without the native bridge's
aggregate deadline: queue wait, worker script loading and renderer scheduling can
outlast that budget while every envelope remains valid. Native routing retains its
existing deadline. Ordinary runtime routing uses the same canonical main-thread
implementation for that call when a Worker is unavailable or fails, cancelling
the failed call's remaining queue before fallback. Later calls retry the Worker;
diagnostic `require` mode retains its errors. JSON-content operations
retain their existing implementation and native adapters retain their own routing.

In 0.3 development, repeated Session-list parsing reuses structural owner-metadata ciphertext
validation from a canonically parsed envelope. The Protocol envelope schema carries
that proof with the parsed object and its exact ciphertext, borrowing it only
during each synchronous parse. Server readmission carries the parsed envelope
instead of stringifying and reparsing it. New objects or changed bytes still pass
the canonical validator; object structure and Account-mode agreement are checked
on every read. This proof does not authorize access, open content, or replace
Account-mode admission. Canonical Account ciphertext admission validates Base64
and reads its domain header in one pass without decoding the payload.

Those sizes are owned by pure format leaves that import no crypto implementation:
`crypto/boxBundleFormat.ts`, `crypto/encryptedDataKeyEnvelopeFormatV1.ts`, and
`crypto/accountContentKeyBindingFormatV1.ts`. Wire schemas admit an envelope or a
transported content-key binding by importing those constants, so a schema reachable
from the public SDK's browser surface does not pull the seal/open codec's
Node-reachable dependency graph in behind it. The codecs consume and re-export the same
constants, so a producer and a validator cannot disagree about a released size.

### Encrypted push content (unreleased 0.3)

Owner: `packages/protocol/src/push/encryptedPushContentV1.ts`, applied by the CLI push
sender at `apps/cli/src/api/pushContentProtection.ts`.

- **Shape.** A push keeps routing ids (`serverId`, `accountId`, `sessionId`, `requestId`,
  `turnId`, `runId`, `kind`, `type`, `topic`), navigation-only facts (`url`, `page`,
  `machineId`, `artifactId`, `permissionId`, `primarySessionId`, `updateKind`,
  `pluginNotification`, `activityEvent`), the action `categoryId`, `mutableContent` and generic
  visible text in clear. The fields a tap routes from also stay clear: for `account_notice`,
  `plugin_session` and `guard_stop_warning` pushes, every key of that topic's schema in the
  tap route table (`packages/protocol/src/push/pushTapRouteDataV1.ts`), so a phone that never
  opens the content (the default `status_only` ceiling) still opens the right screen and
  runs the right action. Route schemas therefore name things by id, never by a label the
  person chose: a terminal Guard warning routes, keeps running and dismisses by `terminalId`,
  and its push carries no terminal label at all (only webhook payloads keep it). Every other
  data field, plus the title, body and subtitle, moves into `data.encryptedContentV1`.
- **Keys.** `{v:1,key:'account_notice',envelope,payload}` carries a fresh 32-byte data key
  wrapped SELF (tag `01`) under the Account-notice purpose (`ACCOUNT_NOTICE_DATA_KEY_PURPOSE`). Only Account devices hold that
  purpose key, so the inline envelope cannot be forged. Readers reject any other envelope
  tag. `{v:1,key:'session',payload}` uses the Session data key, for senders without the
  content root. `payload` is base64 of `iv12 || AES-256-GCM ciphertext+tag16`.
- **Binding.** The additional data is `happier:<domain>:v1` followed by one
  `key=value` line per routing id, in the order above, with missing or non-string values
  left empty. For `push-content`, append `homeServerIdentityId`, `registrationId` and
  `serverUrl` in that order. The CLI uses the identity from its authenticated Home
  and seals for each existing recipient registration. Native custody selects the
  exact Home, Account and registration before opening. The URL is a delivery hint.
  The separate `live-activity-content` domain keeps the original routing id lines.
- **Fallback.** Content the sender cannot encrypt is sent as today, unless the Account's
  `attentionDeliveryPolicyV1.privacy.encryptedContentOnly` is on, in which case it is
  generic. Readers that fail to open the field show generic text. The notification
  extension and Android service prepare the derived Account-notice purpose key
  from ordinary push consent. Following disclosure and remote-alert opt-in apply
  to the separate Session and Machine remote alerts. The existing prepared context
  excludes the content root and Account X-Wing key. For Session-key pushes the
  native reader checks Account currentness and fetches the key envelope through the
  authenticated Home's existing Session access projection. Both readers enforce the
  device preview ceiling and restore answer data only with a full preview.
- **Prepared preview custody (0.3 source).** The native prepared context uses
  version 2. Enrollment rebuilds earlier contexts. Ordinary notice enrollment
  supplies the Account-notice purpose key without Session keys. A device opted
  into Session previews can receive the Session SELF wrapping key. Only a
  predecessor Account's Session preview can also receive the legacy Session
  envelope opener. A rotated Account's context never contains that opener.
  For a selected own Machine's offline alert, the app opens its metadata and
  prepares its display name in device-protected storage. The native reader
  checks the exact Home, Account and current Machine access before presenting
  the saved name. A rename takes effect at the next enrollment. This purpose
  uses no Machine key or content root.
  On Android, the prepared JSON omits the Home authentication token.
  `TokenStorage` mirrors the committed token for the exact Home and Account
  and clears the copy for the affected Account or Home when credentials are
  withdrawn. The native process needs the prepared context and the matching
  token to show a protected preview. If either is unavailable, including on a
  cold start, it shows the generic notification. Ordinary enrollment can
  restore the token copy from a retained sign-in.
- **Prepared context backups (0.3 source).** iOS marks the App Group context
  for backup exclusion after each write, including rewrites that remove one
  Home. It uses Class B file protection. If the device is locked and the
  extension cannot open the context, the generic notification is used.
  Android's cloud and device-transfer rules exclude the context and its staging
  file while preserving the SecureStore exclusion. The separate token copy is
  encrypted with an Android Keystore key and stored under `noBackupFilesDir`.
- **Live Activities.** ActivityKit cannot decrypt, so by default remote updates send
  plaintext state to the Home, as before. With `encryptedContentOnly`, the update uses the
  background wake. Its `contentState` is the status-only projection, and
  `encryptedContentStateV1` (domain `live-activity-content`, bound to
  `serverId`/`sessionId`/`requestId`/`type`) carries the full state, which the app opens
  with the Account-notice purpose key. The Home forwards the sealed state only to
  targets whose preview ceiling is `include_preview`.
- **Golden vectors.** The Protocol test and the Swift and Kotlin reader tests
  consume `packages/protocol/src/push/fixtures/encryptedPushContentV1.json`.
  Live Activity vectors live in `liveActivityEncryptedContent.test.ts`.

### Account recipient bindings (development)

`crypto/accountContentKeyBindingV1.ts` owns the shared Protocol signer and verifier.
It preserves the existing signed bytes: UTF-8 `Happy content key v1`, one NUL byte,
then the raw content public key. Verification rejects malformed or low-order content
keys and invalid signatures, returns copied binding bytes, and uses the existing
content-public-key fingerprint owner. Server admission still owns initialization,
immutability, persistence, and Account encryption currentness.

A verified signature binds the content key to the supplied Account signing key.
It does not independently authenticate that signing key when an unpinned Home lookup
can substitute the whole binding. This preserves the existing Account trust boundary;
it does not establish cross-user key transparency or out-of-band verification.
The same boundary applies to another Account's rotated PQ recipient. Its `v: 2`
proof is signed only by the key it names, so a Home can substitute it. Sealing to
the caller's own Account is the exception, because it is pinned to the locally
derived X-Wing key.
The granter's client seals the Telemetry collector's `installationKeyFingerprint` into the Source grant, and Source-only readers trust the opened pin under this Account boundary.

That distinction is why a Runner Machine envelope is never authenticated by an
unpinned Home lookup alone. Protected SDK delivery to a restricted Runner is
implemented on exactly that footing: the independently authenticated producer is
the creator-generated activation signing identity, and the SDK verifies the
published binding against the Home, creator Account and Machine taken from its
own locally pinned credential before it seals anything. The Machine-targeted
carrier is described under "Machine metadata + daemon state" below. Session-targeted
protected calls also resolve the Session's exact Machine and verify its
creator-authenticated activation binding before sealing the request; they do not
treat a Home-returned Machine envelope as an independent authenticity proof.
This describes the implemented transport contract, not certification of the
complete Runner activation and runtime journey.

The development server's `accountRecipientEnvelopeReadiness.ts` derives recipient
readiness from that Account currentness owner. Healthy Plain Accounts remain unavailable
for recipient wrapping even with a retained public binding. A valid E2EE signing anchor
with both content-binding fields absent needs encryption setup; partial or invalid
bindings need repair. Complete verified E2EE bindings are available for wrapping.
Account status and Session access must be checked separately before disclosing this
projection. These owners alone do not establish completion of the Session-envelope
persistence or sharing-flow cutover.

For new direct Session key delivery, the 0.3 Home returns the admitted signed
current recipient binding or a typed unavailable reason. The App and CLI can
save the grant without a wrap when a recipient is unavailable. An eligible
recipient without enrollment reports `encryption_setup_required`, including
when they have a signed classical content key. The grant transaction checks
the same current recipient before writing any new wrap. Existing stored
classical envelopes still use the Session read path.

Access revocation cannot recall a disclosed content key. Retained keys can open any
ciphertext subsequently obtained under those keys, including content the former member
had not previously opened. Current authorization must therefore gate future retrieval;
removing access is not cryptographic revocation.

### Machine installation binding (unreleased 0.3)

`machines/identity/machineInstallationBindingV1.ts` owns one Account-signed fact per
Machine installation: `{v:1, homeId, accountId, machineId, installationId,
installationEd25519Pk, installationXWingPk}`, signed with the Account ML-DSA-65 key
over `J({domain:"happier:machine-installation-binding:v1",binding})`. It extends the
Runner's creator-signed binding to persistent Machines, so a Home that substitutes its
own receiving key cannot pass a sealer's check.

For a newly acquired hosted guest, native bootstrap can read the same persistent public
installation facts with `happier machine installation-public-key --format=installation`.
The response contains the installation ID and the Ed25519 and X-Wing public keys.
Restricted bootstrap rejects a guest that returns only its Ed25519 key. The Home gets
these facts from the exact resource admitted by the provider. Account authorization
still requires a verified Account-signed installation binding.

- **Transcript.** The terminal sends its installation facts with `POST /v1/auth/request`
  as `installationBindingCandidate`, tagged with HMAC-SHA256 under the out-of-band pairing
  secret and bound to the terminal's ephemeral key. The Home stores the candidate and
  returns it on the status read, but it never sees the pairing secret, so it cannot alter it.
  The terminal chooses its Machine id per Account only after sign-in. The candidate
  therefore offers the id kept for the Account it last used on this Home, keyed by an
  Account digest, and the id it will use for any other Account.
- **Signing.** The approving app (`approveTerminalPairing`) verifies the tag and signs
  with no prompt, but only when it holds the active recovery key. Any other approver (a
  CLI, or a browser without the recovery key) pairs the Machine as Full.
  `POST /v1/auth/response` accepts `installationBinding` only when it verifies under
  `Account.pqSigningPublicKey` for exactly the stored candidate and the approving Account
  (`installation_binding_invalid` otherwise). Before the Account has post-quantum keys
  nothing can be restricted: the Home stores no binding and the pairing completes Full.
  The approval receipt carries `installationBinding: "stored"` only when the Home stored
  one. The claim returns the binding to the terminal, which keeps it in its Machine
  registration file (`installationBindingByMachineId`) until it registers.
- **Storage.** `POST /v1/machines` admits `installationBinding` only for the installation
  keys the same registration proved (`machine_installation_binding_invalid` otherwise). It
  is stored as `Machine.installationBinding`, beside `installationXWingPublicKey`. An
  authenticated personal terminal that proves the incumbent installation can register
  Full after Account-key rotation. The Home clears the matching retired binding and
  returns `installationBindingStatus: "installation_binding_stale"` so the terminal
  discards its cached copy. A pairing claim without a binding drops the terminal's
  previous copy for that Machine, Home, and Account. A later
  registration that replaces the installation without a new signature clears it, so a
  binding for the old keys is never served again. Re-pairing writes the new one.
- **Readers.** The prepared-birth Machine projection and the `session.spawn_new`
  installation carry the stored binding. A sealer to an installation key verifies it with
  `verifyMachineInstallationBindingV1` against the Account ML-DSA-65 key from its own
  verified Account binding, never against a key taken from the Machine row. The sealers
  for Restricted delivery adopt this check as they land; no current sealer requires it yet.
- **Unsigned Machines.** Machines paired before this change, or paired by an approver
  without the recovery key, have no binding. They stay Full and are signed at their next
  pairing. There is no prompt and no migration job.

Restricted Machines require this binding. Signing becomes reachable only once the
Account has enrolled its post-quantum keys.

An ordinary own-Account E2EE Machine also publishes an Account-root SELF binding on
registration. The current binding authenticates a length-delimited digest of the
version, Home, Account, Machine, installation, Ed25519 public key and canonical
X-Wing public key. An identity-only reader accepts the earlier Ed25519-only digest
or the current digest with its matching published X-Wing key. To seal to the
recipient, a reader needs the current binding for the exact published key or a
verified Account-signed pairing binding.

Home includes the stored recipient in the exact own-Machine detail and the own
Action bootstrap projection. If the recipient or proof is unavailable, update and
restart the Machine's daemon. Its normal registration refreshes the binding.

### Installation-sealed data keys (unreleased 0.3)

A Restricted Machine holds no Account content material. It receives the data keys it
needs sealed to its own installation X-Wing key, and opens nothing else.

- **Format.** `machines/identity/machineInstallationDataKeyV1.ts` owns the envelope. It is
  the existing OTHER suite (tag 2) with purpose `session` or `machine`. Its context is
  `J({domain:"happier:machine-installation-data-key:v1", purpose, homeId, accountId,
  machineId, installationId, sessionId?})`, the exact tuple the Account signed in the
  installation binding, plus the Session for Session keys. The sealer re-verifies the
  binding against the Account ML-DSA-65 key from its own trusted scope and seals only to
  the signed `installationXWingPk`. The opener uses the daemon's own Home, Account,
  Machine and installation, so an envelope sealed for any other tuple returns null.
- **Session keys.** `AccessKey.machineEnvelope` holds one envelope per Account, Machine
  and Session. It is written at creation or by `PUT
  /v1/access-keys/:sessionId/:machineId/machine-envelope`, and is read on `GET
  /v1/access-keys/:sessionId/:machineId`.
- **Machine data key.** `Machine.installationDataEncryptionKey` holds the Machine data
  key beside the Account seal in `dataEncryptionKey`. The custodian Account reads it
  with `GET /v1/machines/:id/installation-data-key` and writes it with `PUT` on that route.
  A registered Restricted bearer can read its own Machine's detail (`GET /v1/machines/:id`)
  and installation-sealed key. Home matches the route Machine ID to the verified
  registration. Other Machine IDs and Account-wide lists are outside this authority.
- **Admission.** Both writers accept only an OTHER envelope for a Machine that
  `readMachineInstallationRecipientInTx` (the Machine arm of the recipient owner) admits:
  current, not revoked or replaced, with a stored binding that names exactly its stored
  installation keys. Each envelope is set once per installation, so a credential cannot
  replace a working envelope with one that does not open. While the post-quantum writer
  switch is off, the arm refuses every write.
- **Staleness.** When the installation identity owner writes a new installation
  recipient, the same transaction clears that Machine's envelopes. A trusted device then
  delivers them again.

Session secret grants (`machineSessionSecretGrantV1`) also bind the Home and the issuing
Account into their X-Wing context, and so do their Account refresh envelopes. One
installation key is shared by every Home and Account on a CLI install, so a grant
issued under one of them cannot open under another.

The Session owner issues selected Saved Secret revisions and connected credentials
through the Session grant endpoint using a signed-in app credential. Home checks
the current Session placement and the Account-signed recipient binding of its
Restricted installation. A Team member with effective Restricted access on a Full
Machine can publish through the same endpoint for an exact, signed Restricted
Session birth. The proof binds the Session and current installation. The
installation's custodian receives only the resources selected by the Session
owner. A Machine read must prove possession of the exact admitted installation
key. A cross-Account read also requires the Session-scoped invocation authority.

A connected-account grant on another person's Machine needs a signed start that
carries `sessionCredentialGrants: true`. Home adds that field itself, only when the
Machine and the person's access are both Full, and refuses a caller who supplies it.
Without the field Home accepts Saved Secret grants only. The read checks the class
again: once either side is Restricted, it returns only Saved Secrets.

The person's device opens the picked account and seals only what
`projectConnectedAccountLendableMaterialV1` returns, the same owner that limits Team
delivery. An `accessOnlyExport` mode gives its access token, expiry and declared
public metadata, never its refresh credential. A `directExport` mode gives its key as
saved. Any other mode, and an expired sign-in, is refused before the Session is
created. The daemon reads the account only from the Session's grant
(`apps/cli/src/daemon/connectedServices/sessionGrants/sessionGrantConnectedAccounts.ts`).
It reads no Account for it, never falls back to the Machine owner's account, and never
refreshes it.

The daemon launches that Session with its granted values only. The installed
Account carries the requests and supplies nothing else: no Settings, Agent
sign-in, connected account, Provider, launch profile or Custom ACP definition
(`apps/cli/src/daemon/spawn/scopedSessionLaunch.ts`). A start without a credential
for its Agent is refused with `agent_signed_out` before the Session is created.
A Custom ACP Agent declares no credential, so it starts with what it was given and
reports its own missing sign-in. Reopening follows the same rule. The values are not
kept after the start, so a reopening that lacks them is refused.

Every launch without the Machine owner's native sign-in, Restricted or admitted,
gets an environment built up from its own values and host facts such as the path,
language and temporary folder
(`apps/cli/src/daemon/spawn/withheldHostEnvironment.ts`). Any other variable the
owner exported is withheld, whether or not an Agent declares it. The Agent's private
home is named by the Session, kept for reopening and removed with the Session. The
Agent still runs as the Machine's operating-system user, so a program that
deliberately looks for the owner's real home can find it. Agent isolation on the
Machine is what prevents that.

The Restricted Workflow alpha uses a separate arming grant on the existing Automation
definition. An author seals the selected credentials to the Account's current signed
X-Wing public key. The context binds the Home, Account, Automation, armed revision and
a fresh arming ID. Home stores the ciphertext privately with the exact resource
revisions. Disarming withdraws it. An advanced definition revision, new Account key or credential epoch
or changed resource revision requires a new arm.

The unreleased Team controller arm uses the same Automation definition write. The
authoring device seals the Workflow definition, launch facts and Run recipient
projection to the current Full controller installation's verified X-Wing key.
That installation attests its per-arm delegate key with its enrolled Ed25519 key.
The Account signs the exact delegation, including a digest of the sealed content.
The scoped Account client checks the arm's Home, Account, Automation revision,
resources and expiry, then verifies any installation attestation against that
arm's admitted installation before signing. The Account signing callback stays
on the authoring client. The paired computer attests with its installation key.
Home checks the current Workflow-purpose Machine grant and selected resource
consent. The pinned opener checks both installation keys and the current Account
recipient before releasing the scoped material.

Private trigger evidence can also carry one optional copy for that installation.
The writer uses the same X-Wing recipient-envelope codec as the arm. The Account's
current ML-DSA signing key binds the copy to the signed arm, exact trigger revision
and occurrence, and installation fingerprint. The installed reader checks current
admission and verifies the Account signature before opening the copy. The copy
carries the trigger's approval-profile selection. A verified omitted selection
allows normal Workflow precedence. An explicit null suppresses the fallback for the trigger source.
Missing or unverifiable evidence requires rearming. Account rejoin continues to
use the original Account ciphertext. The delegated enrollment and first claim
are required to complete the Team cold-start path.

For the first cold Run, the user's Full controller verifies the guest's installation
keys over its pinned native provider connection and opens the grant with its existing
Account custody. It re-seals only that selection to the installation and signs the
exact Run, arm and delivered ciphertext. The Home-managed provider worker has no role
in this alpha handoff. For a selected resource shared by another Account, arming
requires automation consent on the applicable Saved Secret share or the pinned
brokered Team Credential share. Home rechecks that consent before the next start.

For the personal and Team device arming alpha, the captured Account client
reads its current recipient proof and verifies the X-Wing key against local
custody. The Home returns the selected controller's signed installation and
current public Account proof only after Workflow-purpose admission. The Account
client verifies that binding, seals the arm to the exact installation, and asks
the installed daemon to attest the ciphertext digest. The Account client signs
the per-arm delegation only after verifying that attestation. The Home stores
the device arm as ciphertext. The paired computer runs the armed Workflow with
its installation keys. The signed Workflow arm stays current until disarm or
a change to the Automation revision, requester binding, or a scoped
credential revision. The Home checks those bindings when admitting a Run.
The captured Account client classifies device arms after it verifies the
controller installation. The same Account on both sides yields personal
device custody, including for a Team-owned Workflow. The arming UI receives
that classification alongside the signed grant.

The planned **Held by Happier** option sends scoped arm material to the Home,
protected by TLS in transit. The server can read this material and seals it with
its keyring at rest. The Home opens it for the current arm's exact preset, named
resource revisions and first Run. Restricted installation and Run proofs still
bind the exact guest keys for verification by the guest and other clients.
The Account's server-readable Automation setting defaults to off, including
when the Account has a retained arm. Enabling it allows controllerless arming
and start admission. An arm sealed for the private broker counts as **Held by
Happier** too: it needs this setting and the person's Allow, the device reads
both before it asks for the enrollment package, and opt-out withdraws it with
its queued occurrence. Happier Cloud uses `hosted_secret_delegation` Terms
acceptance. A self-hosted Home skips that legal confirmation. Both check the
selected resources' `hostedWorkerConsents`. Account opt-out, sign-out
everywhere (which recovery-key rotation and disabling an Account include) and
retirement delete the arm this Home holds and fail its queued starts through the
queued-start owner. For a private Broker arm the Home deletes its own record and
no longer asks the Broker to start it; the Broker's stored copy stays. After a
disabled Account is enabled again, these arms must be saved again. The arming
device requires
two records before it opens the preset, and reads both each time: this setting,
through `GET /v3/automations/settings/hosted-escrow`, and the person's own Allow,
`hostedWorkflowCustodyAllowed` in the encrypted Account settings. The Home
can't write the second one, so its word alone never releases content. When
either is off the save refuses with `automation_hosted_escrow_not_enabled`;
when either cannot be read or opened it refuses with
`automation_hosted_escrow_unavailable`. It sends no Workflow or preset content.
An encrypted settings copy doesn't prove it is the newest one: a Home could
answer with an older copy from while the person had it on.

`account.encryption.hostedWorkflows.set` changes both. The Allow is written
after the Home's setting and cleared before it. If only one write succeeds, the
app says the change is half saved, refuses new arms and offers both answers
again. Only the signed-in
person in the app can run it: agents, MCP, the CLI and plugins have no binding
for it, and the Home refuses a Machine's sign-in. The app asks before each change
and, on Happier Cloud, records the Terms acceptance before it turns the setting
on. Turning it off is a `DELETE`, which withdraws every hosted arm, including
scheduled delivery arms.

Definition details and trigger sets carry an optional `arming` summary, so the
app can say who keeps a saved set's access. It holds only the arm's kind
(`hosted` or `device`) and scope (own or Team). A private broker's arm reads
back as `hosted`. The arming owner derives it from ids; the read returns no
grant or sealed bytes.

For a funded private provision Run, Home reads the exact armed occurrence's tier
and maximum duration from the authenticated Broker operation endpoint. Home
reserves Sandbox credits before allocating. The Broker caps the allocation at
the earlier of Home's lease expiry and the operator grant's deadline. Customer
metering begins after the Broker confirms guest setup. Managed Machines Stop
and plan lapse suspend the sandbox through the Broker. After confirmed cleanup,
the ledger records measured provider spend even if setup failed. A failed setup
releases the hold without debiting customer credits.

Account erasure sends the retained exact cleanup request from Home with the
retired Account identity. After the Broker confirms cleanup, it records the
acknowledgement in the existing operation and clears the sealed arm once all its
admitted operations are cleaned. Retries read that acknowledgement without
opening the arm or calling the provider. A Broker that does not recognize this
request leaves the existing Home erasure step pending until a compatible Broker
can acknowledge it.

Scheduled hosted Data View delivery (`hostedDelivery`) is exempt from the
Account's hosted escrow setting and uses the View's delivery consent. Opting
out also withdraws existing scheduled delivery arms. Current View consent can
authorize a new scheduled delivery arm while the setting stays off.

On the arming device, managed preset custody opens the exact selected revision
with the current Account key. The source preset data
key stays on the device. Trigger add and update accept the custody choice and
any applicable Terms acceptance. After resolving the final Workflow definition
and next template version, the Action requests a scoped arm before sealing the
definition. Managed preset custody generates a fresh key for the arm's
encrypted copy and uses the captured Account to authorize the grant. The Home uses that copy key to verify opaque placement
and to open the retained snapshot for teardown. The cleanup owner erases it with
the terminal record.

For a controllerless Restricted guest, native registration delivers the
installation binding and its scoped sign-in. When that installation is ready,
the Home seals the retained Workflow material to the guest's X-Wing key and
signs the box with the current arm's delegation. The bind and the signed first
claim verify the same installation. Only that claim returns the box. A stale
arm or a mismatched installation requires rearming.

For a linked cloud wake credential, the owning device opens the selected
Connected Account and includes the provider token in the TLS-held arm.
Home checks the Saved Secret's cloud wake consent and exact revision,
the linked login's revision, and the allocation's current arm before
handing the token to the provider worker. Replacing or withdrawing those
inputs requires a new arm. The original E2EE preset and login stay encrypted.

For planned scheduled Telegram delivery, the hosted View publication records
consent for the exact View revision, destination and owned Saved Secret revision.
The Home validates the delivery material against that consent and seals it under
its keyring with a server-generated seed for the custody row. Home rechecks the
active Cloud Run lease, the View consent, the arm and the current connection
revision before opening custody or using the credential. Withdrawal stops further
acquisitions, and a new View revision requires fresh consent.

The delivery uses the Channels supervisor's ordinary Account Collection. For
E2EE, Home derives only the key for the exact scheduled custody row. The first
write commits that row and a wrap to the current Account recipient together.
Re-arming changes the key, leaving rows from previous arms readable by the
Account. The Account content key and conversation rows stay outside the arm.
Home can read the scheduled content it is authorized to deliver. Plain Accounts
use the same adapter and the Plain collection codec. In both Account modes the
requested destination must match the consent digest.

Terminal pairings that advertise support in the authenticated installation candidate can
receive an Account ML-DSA-65 public key inside the sealed terminal provisioning response.
The terminal keeps that pin only with the matching Account-signed installation binding.
A Restricted Machine uses the pin to verify the Account's X-Wing recipient proof before
refreshing a connected service. The write-back signs the Home, Account, Session grant
subject, recipient fingerprint, and sealed payload with the installation's Ed25519 key.
The Account authorizes refresh at issuance with a separate ML-DSA-65 signature over the
exact Home, Account, Session, Machine, installation, service, connected Account, authentication
mode and credential revision. The Machine carries the authorization through re-seal and
write-back. The Account importer verifies the installation signature, the grant authorization,
and the installation's currency from trusted Account state before writing the refreshed
credential. The staged refresh owner requires a fresh proof read using the paired installation before it
contacts the provider. The Home must refuse revoked installations. Restricted Machines
must re-pair after recovery rotation. A Home colluding with a holder of the retired
Account root can still present the old proof to a Machine that has not re-paired;
the current Account importer refuses that generation. Wiring the trusted installation currency
source and activating refresh import are pending.

Restricted terminal provisioning has a terminal-v3 `HPM4` frame with plaintext tag
`3` and the 32-byte SHA-256 digest of the current Account PQ binding signing input.
The authenticated frame contains no Account secret. The claiming terminal must opt in
to open it. Before saving Restricted custody, it verifies the digest against the public
Account binding proof, verifies that proof, and checks the signed Machine installation
against the verified Account signing key. Issuance remains pending.

### Restricted Machine Action admission (unreleased 0.3)

The signed Environment telemetry collector codec carries scoped Action material.
It refuses requester Account credentials. Home rechecks the requester's Source
access when relaying Queries reads, including for readers whose Machine access
class is unresolved. Unresolved Machine access continues to withhold Account
credentials.

For a foreign Session read, the originating Session host evaluates the qualified
Action policy and completes any required Ask before it sends the sealed read.
Home verifies the originating installation's signature over the relay body and
includes the source Machine, installation, request ID and envelope digest in the
authenticated daemon dispatch. The receiving collector uses that projection to
accept the decision carried by the codec. It retains custody of the selected
Environment and read effect. If an older Home omits the source projection, the
collector returns `approval_context_unavailable` before executing the read.

A Home-signed delegated preset acquire can use its foreign controller's
installation codec without a Machine grant. The controller receives the scoped
acquisition material and the admitted invocation. The requester Account bearer
and encryption keys stay with the requester.

Home admits a Restricted installation's foreign `session.spawn_new` relay when
the enrolled installation bearer and the existing signed Action root name the
same Home, custodian, Machine and installation. The signed proof also binds the
Action, request ID and request envelope. The relay uses the requester's identity
with `account_automation` authority. A missing or mismatched installation on a
signed relay receives `credential_scope_denied`. The installation bearer also
authorizes enrollment and reads of its registered Machine detail and key
envelope. The existing signed currentness check for
the exact Action returns status. Live use requires a Restricted daemon consumer
that presents the installation bearer alongside the signed Action proof.
Its Machine connection also publishes that Machine's own capabilities and can
deliver the signed first message of a guest's Start. Home refuses every other
Session message on that connection.

For the first foreign native Session, the same signed spawn authorizes one
originless layout-1 birth. The Session's creation tag is derived from the exact
signed spawn. Home uses that tag and the requester Account to bind the
Home-assigned Session ID to the invocation. The birth transaction commits that
installation as the Session's runtime placement using the publisher's placement
writer. A replay returns the same active Session. The trusted requester then
writes the AccessKey and issues any selected grants. The enrolled installation
can then read only that Session's placement
key envelope or selected grants. The grant read also proves the exact request
body under the installation key. The Home checks current placement for both
reads. The installed transport exposes neither the Account's AccessKey data
nor grant writes. The daemon must present both authorities for all three calls.

Before an E2EE foreign Restricted spawn, the requester’s Account executor
evaluates its Before-Action rules and sends the selected Automation, trigger
and trigger revision to Home. An empty list records an evaluated selection.
Home verifies the selected references and signs them with the exact spawn
authorization. The requester’s Account executor still settles its Before runs.

The requester then seals the new Session's key, its owner metadata and the key
that opens the first request to the installation's X-Wing key
(`sealManagedControllerActionCodecV1`, purpose `requester-bootstrap`). The box
context is the signed authorization's token and binding, so a packet can't move
to another start. The daemon opens it once with its installation seed, at
admission, and later launch steps read that result. The sealing owner throws
without an X-Wing recipient, and the opening owner returns null for an X25519
packet on this root. The packet never holds the requester's bearer, content
root, recovery locator or a secret value.

For first attach, the installed daemon signs `GET /v2/sessions/:sessionId`
with the same spawn authorization and its installed bearer. Home binds the
Session's creation tag, requester Account and current committed placement to
that spawn. The response carries `restrictedRuntimeAdmission: { v: 1 }` and
the installation envelope for an E2EE Session. The first Socket.IO connection
signs the separate bodyless logical GET `/socket.io/restricted-sessions/{sessionId}`.
Home checks the same tagged placement and the existing Session-bound publisher
tuple before admitting Session rooms and runtime packets. The installed
credential's sign-in stays the revocation authority for the live connection.

An enrolled Restricted installation can read an existing Session at
`GET /v2/sessions/:sessionId` after publisher registration when the committed
placement matches the same Home, Machine and installation. This read uses the
installed bearer and the persisted placement. It returns Session runtime detail with
`session.dataEncryptionKey` set to null and a top-level
`accessKey.machineEnvelope` containing the Session key sealed to the installation,
or null when no installation envelope exists. Another placement receives
`403 credential_scope_denied`. The Account currentness read continues to return
`403 present_user_required`. The CLI uses that typed refusal together with
successful Session detail to open this installation's envelope. It shows
“Continue on a trusted device” when the Session lacks an installation envelope.
Cold attach also requires the stored continuation metadata. The installation
envelope does not open layout-1 owner-private metadata.

For a Run pinned by an armed Always-On Automation enrollment, the installation
can sign a Workflow claim, resolve the accepted snapshot, and initialize that
Run at attempt one. All three requests carry the same sealed Run grant. Home
matches the grant to the registered Home, Machine, installation and managed
enrollment, then verifies the installation signature over the request body.
The queued notification reaches the Machine after the assignment commits. The
Run transaction checks current arming, assignment and lease, and initializes
only at the committed snapshot revision. The installed transport admits only
the Account recipient envelope for that snapshot. Other operations receive
`present_user_required`.

An enrolled bearer can open a Machine-scoped daemon socket after proving the
exact registered installation. It receives RPCs and realtime events addressed
to its own Machine, can publish only that Machine's state, and can report
terminal state for Sessions placed on that installation. Account-wide updates
and RPCs are refused.

### Account signing enrollment storage (unreleased 0.3)

The PostgreSQL, MySQL and SQLite schemas reserve five nullable Account fields
for the ML-DSA-65 signing key, draft-11 X-Wing recipient, two proofs and the
signed predecessor installation cohort. Existing Accounts start with all five
fields unset. The incumbent Ed25519 public key remains the Account locator.
The internal admission owner verifies the incumbent and possession signatures
against the exact Home, Account and cohort under the Account mutation fence.
Noble supplies pure, hedged ML-DSA-65 and loads on demand. Public enrollment
and the Account write switch stay closed in this development slice.

The Account recipient-readiness owner exposes the signed PQ binding to
operation-scoped OTHER callers for an admitted E2EE Account. Recipients verify
the binding against their independently admitted Home, Account and locator.
Ordinary list projections keep their existing readiness fields.

### Recovery rotation backup and history format (unreleased 0.3)

The rotation candidate uses `HAP-RK1:<new secret>:<original Account locator>`.
Each field is 32 bytes in the existing grouped Base32 display encoding. The locator
carries the original public Ed25519 bytes across repeated rotations. Untagged Base32,
Base64, and Base64url backups keep their existing interpretation. Backup disclosure and
the backup parser preserve both tagged fields. A sign-in reader that can only derive its
locator from the recovery secret rejects the tagged profile before sending a proof.

The candidate history capsule is a 24-byte nonce followed by a secretbox sealed with
`D(current C2, "Happier Recovery History", ["v1", homeId, accountId, locator])`, where
`locator` is the canonical unpadded Base64url of the original public bytes. Its version-1
plaintext contains a one-byte version marker, the original 32-byte content key, a nested
72-byte secretbox, and at least one 32-byte predecessor content root. The nested box
starts with its own 24-byte nonce and authenticates the 32-byte legacy secretbox content
key using `D(current recovery secret, "Happier Recovery History", ["v1",
"legacy-secretbox", homeId, accountId, locator])`. Opening with content-only custody
returns the original content key and predecessor roots. The separate recovery-only
opener supplies the raw key to the legacy secretbox content reader.

Rotation in Account Security requires explicit confirmation and asks the user to
save the candidate backup before submitting the mutation. The ordinary Home Account
and its current ML-DSA-65 key authorize the exact replacement. If the Account has a
password, Home verifies the current password through the existing derived-key verifier
before issuing the challenge for that replacement, and records that confirmation on
the challenge it issues. The commit step owns the rule: it accepts only a challenge
that carries the confirmation for the Account's current password, and otherwise
returns `rotation_password_required`. A challenge for the same replacement from the
public Key Challenge issuer carries no confirmation, so it cannot replace the key of
a password-backed Account. Accounts with only a recovery key can rotate with that key. The successor signs its own binding. A successful mutation
keeps the original locator, advances the current signing and content binding, and
retires earlier sign-ins and Account API tokens, including delegated children. For
password-backed Accounts, it rewraps the recovery secret and preserves the existing
password verifier. Automation that uses the revoked tokens needs new tokens, and
terminals must be paired again. A concurrent password change or a stale binding
rejects the mutation.

In unreleased 0.3, the Account Security control submits the client-placed
`account.recoveryKey.rotate` Action. The confirming app handles the password or
device unlock and asks the person to save the new backup locally. The Action
carries the target Home and Account and returns `rotated`, `cancelled`, or a typed
refusal. Password proof and backup text stay inside the confirming app.

The recovery key remains the Account’s root credential and can still recover a
forgotten password. Someone with a copy of the key can use password recovery before
rotating. Rotation protects against a copy of the previous key when the owner completes
rotation first.
The same Account transaction records the Account-scoped write-policy transition.
The Settings transaction checks the signed credential epoch under the Account
fence. A request authenticated before rotation cannot commit under its retired
epoch, even when the Settings version still matches. Composed Settings writes
use the same check.

After rotation, explicit browser password and recovery-key sign-in use the
ordinary Home token to verify and open the signed recovery history. The client
retains its original Account content key for existing identifiers and Directory
labels. The successor X-Wing
binding remains current for protected writes. With the protected writer active,
Session grants, Discussion creation grants and shared resource envelope commits
reject new classical envelopes addressed to a rotated Account.
Recovery rotation persists the proof and encrypted history capsule together.
If stored history survives without its proof, direct Machine registration and
classical terminal and Home QR provisioning refuse with HTTP 409
`recipient_key_unavailable` and reason `encryption_inconsistent`. Use the
existing re-pair or re-link guidance with the current Account. A Home whose
stored proof is damaged needs consistent Account recovery data before either
issuance path can proceed.
The retained content key cannot seal new Account-scoped blobs or Settings
secret strings. These writes use the current Account content root and its
committed write policy.

Historical content uses the on-demand Account encryption history reader for its
exact Home and Account. An explicitly opened historical Session borrows its
predecessor keys for the exact envelope or transcript read. Recovery-bearing UI
credentials may open the raw SecretBox fields of a released keyless Session.
The borrowed material serves read-only history and yields no metadata mutation
snapshot. The mounted Session offers Continue, which creates a new Session.
Background list and snapshot reads and key delivery cannot acquire
historical custody. The CLI uses ordinary Home sign-in during explicit tagged
backup recovery to open original Directory label material. The UI and CLI
retain the original label key and the current Account content root in their
existing local Directory credential stores. The current root opens X-Wing envelopes for
`private-label`. Existing credentials without that root can still open classical
labels. Sign in again to restore the current opener. Directory requests carry
only the restricted bearer. The development writer remains behind the coordinated
Account PQ activation, and pre-existing labels retain their ciphertext.

Explicit CLI password and tagged recovery-key sign-in obtain the original
content key from the signed history using the ordinary Home bearer. Identifiers
keep the original content-key derivation after the signing secret advances.

### Optional API credential content material (development)

The development Protocol implements `wrapApiTokenEncryptionAccessV1` and
`openApiTokenEncryptionAccessV1` in `packages/protocol/src/crypto/apiTokenEncryptionAccess.ts`.
Trusted UI and CLI issuance consume those byte owners through the existing
API-token lifecycle, and the public SDK consumes the resulting compound
credential through whole-Action protected transport. This is development-source
behavior; a loaded SDK journey through direct-daemon and Home-relay origins has
not yet been certified, and release validation remains separate evidence.

The wrapper encrypts exactly the Account's 32-byte content private key, using a separate
32-byte local wrapping secret. The existing `deriveKey` owner binds the wrapping key to
`Happier API token content wrap` and the ordered path
`[v1, serverIdentityId, accountId, tokenId, contentPublicKey]`. The stored Base64url payload
contains a 24-byte nonce followed by the authenticated secretbox ciphertext: 72 bytes total.
It uses the strict record in `auth/accountApiTokens.ts`, not the Session recipient-box format.

Opening requires locally pinned Home, Account, token, and content-public-key context.
After authenticated decryption, the existing Account material validator checks the recovered
private/public pair. Invalid records, mismatched context, wrong secrets, and failed key-pair
validation return no material. Issuance owns Account mode/currentness checks; these crypto
helpers neither authorize a caller nor initialize keys for a Plain Account.

The recovered key is Account-wide content capability, even though its wrapper is token-bound.
It does not export the recovery/signing secret or make recovery-secret-only historical
ciphertext readable. Token revocation cannot recall a content key already opened by a client;
it stops authorized token use rather than cryptographically revoking retained material.
Whole-Action request/result protection is a separate transport consumer of this material;
successful wrapping alone proves neither private transit nor SDK integration.
The current SDK path retrieves only the authenticated token's wrapper, validates
the pinned Home, Account, token and content public key, and encrypts the complete
Action request and complete result/error/approval envelope without a plaintext
fallback. It clears opened material when the client closes.
A token call that does not prove this material gets none of the Machine's. On an
encrypted Account, the daemon runs a token's call without the installed sign-in's
Account keys unless the call's admission proved same-token content custody
(`projectInstalledCredentialsForCall`). That fact is recorded once at admission, so
work the call admitted keeps it after the call returns. Readers and writers then
return `client_required`, and calls that open no encrypted content still answer.
When the Action spec's input alone already declares content demand, the executor
refuses with that `client_required` before it files an approval card, at the same
owner that refuses keyless Saved Secret and external link effects
(`readRequesterActionCredentialRefusal`). Demand derived only from a Machine target
delegates custody, so it does not refuse there. On a Machine another person owns, the
daemon's packet handler refuses an ordinary token call before it opens the request,
with `requester_account_context_unavailable` (`rpc/handlers/externalAction.ts`).
Home still accepts a plain v1 envelope from a token on an encrypted Account, so
its metadata calls keep working. Session- and Workflow-origin token roots, and the
steps of an accepted Workflow Run (`acceptedWorkflowRunAuthorization.ts`, registered
by `buildWorkflowActionContext`), keep the installed keys. The accepted Run's stored
root carries no requester custody by design, and a token that may start a Session or
Workflow already runs code on that Machine, which holds the keys. That is the named
residual: such a token reaches what that work reads, even without Encryption access.
These are observed source mechanics and focused-test results, not proof of the
still-unrun composed live journey.

A fresh top-level full-content token issued with explicit content-access consent
after the Account has switched can open direct SDK SELF records. Its local
compound credential pins the Home, Account and both recipient public keys.
Scope, expiry and revocation still apply. For a tagged recovery credential
after rotation, explicit CLI reissue reads the signed recovery-history capsule
for that Home, Account and original locator. The trusted app uses the scoped
Account recovery-history reader, which also admits paired current custody with
verified history. Both issuers wrap the original Account content key and the
current content root and verify both public recipient pins. Current-root-only
terminal custody continues to permit exact historical opens.

A full PAT credential supplies its own wrapped Account encryption access in the
existing protected V2 request only when the operation consumes requester Account
content. For v2 token access, the SDK includes the wrapping secret only in a
current Account frame sealed with the token Account's root. Opening that frame
requires the receiving Machine to already hold that root.
Limited grants retain predecessor v1 access. For both versions, token content access goes
only to the token's own Account (`allowsApiTokenContentDelegation`). The SDK sends it only
in a request sealed with that Account's own material, which another Account's Machine
cannot open even if Home misreports who owns the Machine. Requests protected by
independent Machine or Runner keys carry none. The daemon also drops access received from
an older client when the signed root names another custodian, at ingress and again when an
approval replays the stored request.
Each reading Action declares the host-private
`requesterAccountContentDemandForInput(input, ctx)` on its spec. The protocol's
public-schema-checked predicate derives demand only from that declaration,
including input and target conditions; omission delegates no content access.
SDK sealing, receiver ingress and approval replay use the same declaration.
Provider connection descriptions, model lists and picker reads on the selected
Machine use the requesting Account's encrypted catalog. Such Actions declare
`own-account` instead of `true`: they use the content when it arrives and are not
refused up front without it. Local CLI admission and approval replay keep
their existing content-proof requirements.
Plain selected transport carries no token content access and skips the Account
encryption-access round trip. Deploy, template Copy/Update and reviewed setup Apply consume content, as
do the Artifact-backed template, deployment and Workflow operations that read or
write it. Pending reset-start Set also consumes content: it reads the encrypted quota
record and its history witness before writing the hold. Pending reset-start Cancel
carries none. Roots whose content use depends on stored configuration retain their
content capability; the sender does not read Home state to make this classification.
Native setup Plan, membership-only Workflow reads, plugin-only template previews,
Session input, runtime deployment logs and spawn without software carry no Account
content access, including when addressed to another person's Machine. Malformed inputs
carry none. The requester
projection opens a consuming root's token access through signed requests to Home.
The same material serves the root's Artifact and Workflow Run writes; the installed
daemon's Account content keys are not a substitute for that root's access. An admitted
Worker opens its Run and reviewed consent through the existing Run-bound crypto
reader, which checks the Run/caller, storage access and recipient census before
opening its accepted snapshot. The Action grant and ordinary Machine setup approval
still decide authority.

A remote MCP connection gets no E2EE Account content unless the person allows it.
Without that consent its signed `homeMcp` root can perform metadata operations,
but the requester projection carries no Account content keys. An existing
encrypted Artifact read returns the typed `e2ee_machine_required` refusal,
unchanged through nested plugin Actions, daemon HTTP dispatch and the MCP
presenter. Missing Artifacts still return null, and plain Account content remains
readable through the same signed path.

Installed Machine keys are not used to turn such a request into a plaintext relay.
One rule decides it from the signed root (`readRemoteAssistantContentRefusal`), and
the daemon runs the call with its installed sign-in without that sign-in's keys
(`projectInstalledCredentialsForCall`). Session content, Account documents,
memory, detached Runs, external Sessions and sealed sends then return the same
`e2ee_machine_required`. The person's open app holds its own keys, so the daemon's
client port refuses such a call before it reaches the app
(`requireAccountKeysForClientActions`); only command and file Actions
(`isClientCommandOrFileActionId`), which act on a computer and answer without
Account content, still go there. A plugin is code with readers of its own, so such a
call never starts a plugin Action or a plugin's options
(`refusePluginCallWithoutAccountKeys`), nor does a built-in Action that would start
one itself, such as `wait` (`createCliActionExecutor`); finding the Action still
works. On another person's Machine the daemon's packet handler refuses the call
first with `target_not_local`, with or without the consent.

**Encrypted-content consent.** The connection's grant records the person's choice
as `oauth.encryptedContent: 'via_home'`. Two present-person controls write it:
Connect (`encrypted_content` on `POST /oauth/mcp/authorize`) and Manage
(`oauthEncryptedContent` on the API-token update route). A caller-supplied grant
that carries it is refused at creation, for child tokens and on update. A grant
update keeps the stored OAuth binding and consent. `isApiTokenGrantWithinV1`
treats the consent as added authority, so a child can't gain it. A signed root
minted before withdrawal stops being current when the consent is withdrawn.

Home can't grant the consent itself. With it, the person's app sends
`oauth.encryptedContentProof` (`encrypted_content_proof` and the `token_id` it chose on
Connect, `oauthEncryptedContentProof` on Manage): a MAC over the server identity,
Account, token id and `'via_home'`, keyed from the Account content root under its own
label (`deriveRemoteAssistantConsentKeyV1`, `remoteAssistantConsentProof.ts`). Home stores
and forwards it without being able to check it, and accepts the consent only with
both the proof and the token id. The daemon recomputes it with its own copy of the
root before it copies any key (`hasRemoteAssistantContentConsent`); a missing or
wrong proof, including one written for another token, gets `e2ee_machine_required`.
Residuals: a content-root rotation retires every proof, so the person allows the
connection again; and a dishonest Home can keep presenting an old proof after the
person turns the consent off, until the token is revoked.

With the consent, on an encrypted Account, the same rule lifts the refusal only
when all three hold: the signed grant carries the consent, the root's Account owns
the Machine, and the call holds token content custody. A consented call gets that
custody only after the daemon proves its own sign-in is that Account
(`openOwnAccountEncryptionForConsentedMcp`): Home confirms the daemon's sign-in and
the server identity matches. The daemon then uses a copy of its installed Account
keys, wiped after the call; every HTTP effect still uses the connection's own
signed authorization, never the daemon's bearer. Without that proof, content and
plugin calls stay `e2ee_machine_required` and other calls still answer. A call
that names no target and that Home would otherwise refuse runs on one of the
person's own online, unrestricted Machines within the grant's Machine list; if none
is online, it returns `e2ee_machine_required`. Work that a Session or Workflow
started for the connection gets no Account content keys through it.

What Home can read: the assistant's request already reaches Home readable, as it
does for every remote MCP call. With the consent, the answer passes through Home
readable too, and so does Redis when a Home runs several servers, because they
pass the call between them by publish/subscribe. Home doesn't write either to its
database, its logs, its caches or the retained Redis stream, and the response is
`no-store`. Other Accounts on the Home and Machine owners see nothing new.

Approval rules still apply: a held Action is sealed for its person with the
installed sign-in, and a deferred replay runs under that person's own decision. An
Action that waits inside the call can read and settle only the Ask it created.
Without the consent the call still has no keys after approval, so an effect that
reads or writes encrypted content then refuses with the same cause. Home still
refuses to store a readable approval for an encrypted Account. Replay opens
content through the same projection, so approving a request after the consent was
withdrawn opens nothing.
Signed SDK and remote MCP metadata Actions still receive the requester's Account
identity and persisted mode, without opening token content access. This includes
Local History status with `includeTotals:false`; Project admission consumes that
projection without treating the installed Machine custodian as the requester.

Deferred approval retains the existing signed-bound private request ciphertext.
Only the original receiver reopens it to restore the same PAT content access.
Public approval reads omit that ciphertext, settlement removes it, and the
invocation disposes the opened key material. This uses the existing request and
approval formats without an additional credential carrier. An E2EE operation
that needs content refuses with `content_unavailable` when its PAT cannot supply
that access; preparation reports this before a card when it already knows the
content requirement. Plain Accounts require no encryption material.

Managed-machine development origination also consumes whole-Action protection
with a genuine ordinary Account credential, not a fabricated API Token or grant.
The existing signed Machine relay binds that credential's epoch and authentication
evidence, and the issuer derives `accountEncryptionMode` from the Account row.
The verifier rereads mode and current authority before allowing effects. Plain
Accounts use the legitimate V1 carrier without content keys; E2EE requests and
results stay in V2 and never fall back to Plain. A sealed managed acquire exposes
only its strict compute admission projection and whether a continuation exists;
the receiver checks that projection against the opened request before effects.
Agent text and guest startup instructions remain protected. An offline admission
receipt contains only the durable managed id, not a manufactured encrypted Action
result. Exact enrolled-guest continuation uses the same signed dispatcher with
current creation and guest authority checks. These are source contracts; the
composed ordinary-client/controller/guest journey remains unverified.

### Native password credential (0.3 development)

Native email/password authentication adds one server-persisted credential row per
Account (`AccountPasswordCredential`) beside the existing identity and encryption
owners. It never replaces them:

- `Account.encryptionMode` stays the sole Plain/E2EE authority, and every reader and
  writer parses the credential through one mode-qualified strict union
  (`packages/protocol/src/auth/accountPasswordCredential.ts`). A credential whose kind
  does not match the persisted mode fails closed before disclosure or mutation; it is
  never reinterpreted.
- A **Plain** Account keeps the credential `plain_password_hash`: a server-side scrypt
  record over the accepted password bytes within the OWASP-ladder parameter window.
  Plain Accounts remain genuinely keyless — the hash grants login, never encryption
  material, and no client or server may fabricate Account keys for them.
- An **E2EE** password is a local convenience wrapper around the *existing* 32-byte
  recovery secret. The client derives one password root with Argon2id13. The current
  development writer and reader admit the one implemented profile represented in
  code: three passes over a 64 MiB working set; no released or predecessor envelope
  requires a wider speculative range. The client derives domain-separated wrap and
  authentication keys from that root, seals the
  recovery secret with AES-256-GCM under canonical AAD that binds the envelope version,
  purpose, Account signing public key, and exact KDF/cipher parameters, and uploads only
  the envelope plus a one-way scrypt verifier over the derived authentication key.
  The Home never receives the password, the password root, or the wrap key.
- Login proves possession without disclosure: public prelogin returns only bounded KDF
  routing facts (a per-mailbox decoy drawn from the real writer-profile distribution, so
  absent Accounts stay indistinguishable); a rate-limited unlock boundary verifies the
  derived authentication key before releasing the real envelope and expected Account;
  authentication then reuses the existing Key Challenge V2 owner and the existing
  `{ token, secret }` credential shape.
- Native-password currentness binds the existing `AccountIdentity.id` and credential
  revision together. Removing and re-enrolling the same email creates a new identity
  lifetime, so revision reuse cannot revive an old reset, first-key proof, verified
  login snapshot, or delayed password provenance. Sign-in-email verification also
  binds that identity lifetime and its expected address. These checks reuse the
  identity lifecycle; they add no credential generation or history table.
- Password creation, change, reset, removal, and mode transitions mutate only the
  credential row (and the mode bit where applicable). They never re-encrypt Session or
  Account content, never alter signing or content keys, and never introduce a second
  recovery secret, recovery format, or disclosure surface. The recovery key remains the
  E2EE recovery authority; email alone cannot restore lost E2EE data.
- The live Account-mode transition remains the incumbent one-shot migration owner. When
  a password credential exists, its request carries the prepared target credential and
  exact source revision, never a raw password. Plain-to-E2EE consumes the current Plain
  password through the existing `email_password` external-auth proof carrier. E2EE-to-Plain
  consumes the existing password-mutation Key Challenge bound to both the target verifier
  and canonical migration digest. The finalizer replaces the credential and flips
  `Account.encryptionMode` in the same transaction; passwordless transitions keep their
  existing request. The independently gated staged V5 routes remain disabled.
- In 0.3 development, conversion refuses Accounts with live plugin Collection data
  (`plugin_collections_not_empty`). Collection row ids can be derived from the
  encryption mode and Account key material; conversion cannot yet relocate them.
  The refusal leaves the current mode and data unchanged, with nothing lost. Keep
  using the current mode until plugin data conversion is supported.
- In 0.3 development, whole-Account conversion enters `settings.invoke` at
  `account.encryptionMode` with `account_encryption_mode_convert` and the target
  mode. Settings and Agent calls share
  `apps/ui/sources/sync/ops/account/convertAccountEncryptionMode.ts` for inventory,
  proofs, upload custody and that one-shot transition. Declaration-owned
  Ask-first approval precedes preparation; Action inputs contain no credentials,
  keys or prepared migration payload.
- Both branches share one password-text acceptance contract: well-formed Unicode scalars
  only (unpaired surrogates rejected), a 15-scalar minimum, a 1024-UTF-8-byte ceiling,
  and no silent normalization, so every platform hashes the exact entered bytes.
- Trusted UI and CLI Account Security consumers share the Protocol-owned E2EE mutation
  builders. Each independently supplies the authenticated Account id and selected Home
  audience, verifies the prepared envelope and exact operation digest, and signs only
  after those checks. A mutation always runs inside an authenticated
  session on an already established Home, so that audience check is identity-bound: a
  challenge issued by a different `serverIdentityId` is refused, while a different issued
  origin is accepted, so one Home stays usable through every address it is reached at.
  First-contact login is stricter — see the key-challenge audience trust model in
  `docs/api.md`. The CLI owns only its platform KDF/HTTP adapter; it does not carry
  a second envelope, verifier, proof, or approval-bypass implementation.

## Where storage mode is applied

```mermaid
graph TB
    subgraph "Mode-aware persisted fields"
        direction TB
        S1[Session metadata]
        S2[Session agent state]
        S3[Session messages]
        M1[Machine metadata]
        M2[Daemon state]
        A1[Artifact header]
        A2[Artifact body]
        K1[KV store values]
        AK[Access keys]
    end

    subgraph "Server Storage"
        DB[(Postgres)]
    end

    S1 & S2 & S3 --> |plain or opaque E2EE| DB
    M1 & M2 --> |plain or opaque E2EE| DB
    A1 & A2 --> |plain or opaque E2EE| DB
    K1 --> |domain-owned opaque bytes| DB
    AK --> |opaque encrypted value| DB

    style S1 fill:#e1f5fe
    style S2 fill:#e1f5fe
    style S3 fill:#e1f5fe
    style M1 fill:#e1f5fe
    style M2 fill:#e1f5fe
    style A1 fill:#e1f5fe
    style A2 fill:#e1f5fe
    style K1 fill:#e1f5fe
    style AK fill:#e1f5fe
```

These fields are mode-aware. E2EE branches remain opaque ciphertext to the server.
Plain branches carry a strict stored-content envelope and may be sealed only inside the
server persistence layer.

### Session metadata + agent state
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

#### Non-content query hints and Artifact kinds (development)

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

#### Bot roster selector disclosure (development, pending implementation)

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

### Session System Records in the UI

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

#### Scoped pull-request triggers (0.3 development)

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

#### Shared Board records (development)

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

#### Home Discussions (development)

The in-progress first-class Discussion refactor retains the strict stored-content
outer envelope: Plain Discussions accept only `{t:'plain',v}` and E2EE Discussions
accept only `{t:'encrypted',c}`. Independently keyed Discussions own their
persisted mode, DEK and access, including those with a Session anchor. An
[internal Task comment thread](#internal-task-comment-keys-03-development)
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
holds the current Discussion DEK. After actually opening that DEK, a client invokes
the preparer only when the fact is true, so repeated fully prepared detail refreshes
issue no recipient-census request. A demanded repair reads the current admitted
census and commits only missing or stale tuples; list projection, rendering and
timers never trigger wrapping, and a client that cannot open the DEK performs no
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
refuses resources left in the wrong mode; the legacy empty-only PATCH requires
the canonical migration for Accounts with Discussions.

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
thread in the signed-in App, the keyholder prepares recipient envelopes from
the Doc's admitted audience. Home validates those envelopes against the initial
Discussion grants and commits them with the first message. Later grants and
key repair use the Discussion's existing census and envelope owner. Exact and paged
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

### Session messages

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

#### Private accepted-delivery and human-completion facts (0.3 development)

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
complete Session history. The existing accounting disclosure contract above is
unchanged.

#### Server-visible Usage timing bounds (unreleased 0.3)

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

### 0.2 legacy-secret Account recovery

Some 0.2 E2EE Accounts have a signing public-key anchor but no signed Account
content-key binding. The current Home keeps these Accounts behind the E2EE
currentness fence; a bearer token alone cannot make their ciphertext readable.
An existing-Account secret-key sign-in can repair exactly this missing-binding
state. The client proves possession of the retained 0.2 recovery secret through
the key challenge and signs the content public key derived from that same secret.
The Home verifies both proofs, records the binding, and rechecks currentness
before admitting the Account. CLI recovery-key login and the shared web, desktop,
and mobile secret-key sign-in flow use this same server admission path, including
ordinary v2 sign-in when content-key sharing is off. Without
the secret or a valid signature, recovery fails closed; neither the Home nor a
client fabricates key material or reinterprets encrypted data as plain.
When a 0.3 CLI/daemon or focused UI client reads currentness with a retained 0.2
`{ token, secret }` credential, it automatically uses that secret for the same
verified existing-Account key challenge, checks that the repaired token names
the stored Account, then retries currentness with the original bearer. A bearer
without retained secret material cannot perform this repair. The CLI's explicit
`happier auth recovery-key login --key <recovery-key>` and the UI's Secret Key
restore remain available when the device has no usable retained secret; the
UI's existing recovery result links to restore even when Account encryption
opt-out is disabled.

A person with a recovery key for a Plain Account can also sign in to the CLI.
The Home verifies the signing key against the existing Account. The CLI
registers the Machine with a token-only credential and keeps any already
acknowledged historical keys for that Account. If this computer still treats
its keys as active, run `happier auth keep-encryption-keys` to acknowledge the
change to Plain before continuing.

An installed Restricted Machine credential makes CLI recovery-key sign-in
return `restricted_machine_recovery_key_login_unavailable` before requesting a
challenge. The refusal covers `auth recovery-key login`, `auth login --key`,
and Account Service key sign-in from `setup` or `auth service use`. The
installed credential stays in place.

### Native file sharing and recovery-key backups (v0.3 development)

Native file exports share through one cache owner. Downloads, artifact and diagnostics
exports, workflow and theme documents, usage exports, voice history, runner packages,
and recovery-key backups write unique files under the app's private `happier-downloads`
cache. Captured usage images are copied there before sharing, then the original capture
is released. The owner grants the chosen recipient read access and reports whether the
shared file must remain readable: Android retains it after chooser handoff because
chooser completion does not establish that the recipient finished reading; iOS removes
it after the share sheet finishes. Failed, canceled, or unavailable handoffs attempt
cleanup; sharing and cleanup failures remain visible in the app logs.

An explicit recovery-key **Share** writes a plaintext backup. Clearing an in-memory
recovery key does not erase a backup already handed to a recipient or retained in
Android's private cache. Android recipient completion and subsequent cache reclamation
remain unresolved; these sharing paths have no time-based expiry or automatic
reclamation policy.

### Encrypted socket RPC routing (v0.3 development)

The shared `packages/sync-client/src/rpc/socketRpcCodec.ts` binds every E2EE
socket RPC request to its complete target-prefixed method and a caller-generated
128-bit random call id. Its encrypted plaintext is
`{ v: 2, k: 'req', m: '<targetId>:<method>', c: '<call id>', p: params }`.
Responders verify the direction and dispatched method before invoking a handler.
Responses encrypt `{ v: 2, k: 'res', c: '<same call id>', r: result }`;
callers verify the direction and their call id before accepting the result.
The call id is independent of the relay-owned transport request id.

For an E2EE SCM status snapshot, commit diff, log list, or file read over
Socket.IO, the caller can offer response content version 1. Home forwards that
offer to the admitted responder. Successful results then use the shared
content-byte frame before encryption, selecting gzip only when it is smaller
than raw bytes. The AES bundle version is 1. Secretbox identifies the content
frame inside its authenticated bytes. Both forms retain the existing RPC call-id
binding and ciphertext carrier. Missing or unknown offers use the historical
unframed writer. Stored content and requests retain their own writers.

Structured plugin Action requests additionally project the target Machine,
invocation kind and distinct referenced Session IDs into content-free
`structuredMessageRouting`. This includes an Action-read nested in Resource watch
open. Home selects the existing `action.invoke` Manage policy for mounted/client
binding claims and retains Use for host-presented Composer/Message kinds. It
authorizes the Machine role and Session selectors once and copies the projection
into its existing `machineAdmission`;
after decrypting, the daemon compares the admitted projection with the actual
request before dispatch. Changing or omitting a selector or invocation kind cannot
authorize a different Session or a lower Machine role. Action input, message IDs and Composer contents stay inside
the encrypted payload. Ordinary Resource watches keep their existing behavior.
Direct peer ingress separately admits only the verified Machine custodian with
Manage and Home verification; it does not admit shared Machine callers.

This protects against a relay redirecting authentic ciphertext to a different
method or target, substituting another call's response, or reflecting a request
as a response. It does not prevent replay of a request to the same method and
target. Replay protection is deferred; there are no replay caches or timestamps.
The 0.2 RPC contract trusts the relay for routing; this binding starts at v0.3.

Unbound, malformed, or mismatched encrypted envelopes fail closed with
`RPC_UPDATE_REQUIRED`. Before a responder authenticates a request and obtains its
call id, it can return only a plain typed refusal. Such a refusal conveys no
authenticated success; a relay can already deny delivery. After authentication,
handler results and errors use the bound encrypted response. Plain-mode RPC and
reserved server-origin Session start, Action API, Automation reply-handoff,
Machine access-loss, and Local Services preview admission methods retain their
existing plain transport and inner-envelope contracts.

Canonical `PluginError` handler failures carry only the public identity, code,
redacted message, retryability, and validated code-only `failureCause`. Author
payloads such as details, remediation and diagnostics are excluded. The shared
codec restores this exception after opening the authenticated response (or after
plain-mode decoding), so every Session and Machine caller receives the typed
failure. A decoded handler rejection does not become a transport-uncertain result.
Error-shaped business values without the canonical serialized identity remain values.

Current 0.3 development also permits Home-origin Machine reads through the closed
`machine.read.serverOrigin` authorization context. The Protocol-owned
`SOCKET_RPC_SERVER_ORIGIN_MACHINE_READ_METHODS` list covers Provider connection
description, model projection, Team-credential request-policy support, resource
test candidates and broker eligibility, plus broker Run-authority and Follow
Run-frontier reads. `createServerRpcForwarder` stamps only these exact
Machine-prefixed methods with the target Account and Machine. The daemon's single
server-origin family table admits their plain request/response transport only
at the local Machine scope with an installed authorization callback;
`authorizeMachineRpcRequest` checks the stamp against that Machine's current
custodian Account before handler execution. Resource, source and Run inputs
remain validated by their existing owners. This is not a generic plaintext RPC
option: client `CALL` cannot supply the stamp, other methods remain encrypted,
and these dual-use reads still accept ordinary bound E2EE client calls. Missing
or retired RPC material remains a refusal, including for server-origin reads.

The Follow Run-frontier and clear Session Run-update schemas share one projection
of retained runtime issues to non-content recovery metadata in both modes:
typed identifiers, lifecycle/source, timestamps,
quota reset/retry facts and closed failure causes. Native previews, provider prose,
native turn identifiers, plan labels and recovery URLs are excluded. Free-form Run
error fields are excluded from clear Session Run updates too. Ordinary Run
GET and private worker updates can carry the issue's host-authored recovery
text and typed cause. Their mode owners select bound E2EE transport or keyless
Plain transport. Current writers omit native provider prose in both modes.
The frontier does not infer Account mode from keys or create encryption material.

### Finite Machine transfers

Transfer setup selects the envelope format under the existing PQC writer
seam. The prepared operation or admitted carrier carries that choice through
the byte phases. The existing prepared recipient and manifest encodings
identify the format on the wire. Exported file-review Undo uses the admitted
workspace download and retains the preimage locally before offering Undo.

The 0.3 finite transfer profile puts one X-Wing draft-11 envelope for the
stream key in the authenticated start record. Direct carriers bind the Iroh
grant from the admitted handshake. Routed Machine RPC binds the existing
operation ID. The key envelope and each AES-256-GCM chunk also bind the Home,
Account, transfer ID and direction. Chunks authenticate their sequence and
whether they end the transfer. Resume retains the same admitted manifest and
stream key. Restart uses a new transfer context and key.

With the protected writer profile active, the daemon serves direct and
routed prepared export manifests and chunks only through an admitted finite
carrier. The CLI reports `machine_carrier_unavailable` before opening a local
destination when the download lacks finite admission. The filesystem
publication remains releasable when admission fails.

With the protected writer profile active, the prepared filesystem upload
owner advertises a finite recipient for the Action's staged import, including
native filesystem custody. An admitted carrier is required to send data and
finalize the import, including empty uploads. The CLI acquires finite admission
before opening a local source to calculate its digest.

With the protected writer profile active, Session handoff returns
`transport_unavailable` when the admitted carrier cannot open. The admitted
direct carrier serves that format for the agent bundle and managed seed.
Same-Account classical relay and per-chunk envelope readers remain available
under the predecessor profile.

The headless filesystem client requires finite admission for downloads and
copy source reads when the protected writer profile is active. It reports the
refusal and uses the existing completion path to release the prepared export.

The UI uses the same finite admission for remote prepared filesystem
uploads, copy destinations, Composer media and Session attachments while
the protected writer profile is active. If admission is unavailable, the UI
aborts the staged import before reading or sending data.

### Machine metadata + daemon state

The 0.3 Machine data-key reader dispatches by the exact stored envelope tag
and byte length. It opens released NaCl-box envelopes (tag `00`, 105 bytes),
Machine-purpose SELF envelopes under the Account content root (tag `01`, 73
bytes), and admitted X-Wing draft-11 recipient envelopes (tag `02`, 1169
bytes). OTHER uses the pinned Noble 0.7.1 provider and a purpose-bound
secretbox. A present envelope that fails to open leaves the Machine key
unavailable. The released absent-envelope history read continues. Protected
writes require the enrolled Account and the applicable recipient custody gate.

The protected explicit Machine content-key conversion uses the signed current
Account recipient from the custodian snapshot. The proposal names that
binding’s fingerprint. Home checks it and the exact installation’s root
acknowledgement before committing the new envelope and ciphertext together.

When protected writes are enabled, a Machine key holder verifies each
recipient's signed Account binding against the captured Home. The existing
Machine commit fence rechecks the audience, holder envelope, content versions
and current recipient fingerprint before writing the X-Wing envelope.
Authorized reads continue to accept retained classical envelopes and check an
X-Wing envelope against the Account's current signed binding.

An Account's first post-quantum enrollment makes the Machine keys owed to it
deliverable. After that write commits, `publishMachineRecipientReadinessWake` publishes
the existing recipient-access change to the people who manage each Machine another
person shares with that Account. Their daemons then prepare the key as they do after an
access change. Until then, a Session start there is refused with
`recipient_key_pending`.

An encrypted Account's Full Machine works only under the key on its own record.
`installedMachineKey.ts` keeps a fingerprint of that key per Account and Machine in the
Home profile's folder (`installed-machine-keys.json`). A new Machine records its key before
it registers. When the published row carries another key, for example after another of the
owner's devices changed it, the daemon makes one new key through the existing content-key
transition and records it. Until that succeeds, or when the row changes again in the same
run, remote calls are refused with `machine_key_unconfirmed`. A row that names another
owner than the stored sign-in's Account is refused the same way. Restarting Happier on that
computer allows one more replacement. Restricted Machines take their key from enrollment.

With the protected writer profile active, the Home refuses classical recipient
key writes after Account recovery rotation. Machine grants, signed-in Artifact
links and Workflow Runs use the same Account check. Task and Collection
promotion check the owner envelope before saving the promoted body or grant.
Task, Collection and Discussion mode conversion validate the complete recipient
set before replacing content or key envelopes. Retained envelopes remain
readable under the released custody rules.

Account notices and plugin webhook deliveries use
`readAccountSealRecipientInTx` to select plain content, LEGACY to the classical binding before
the Account write switch (refused if a recovery rotation proof exists without
the switch), or OTHER to the current signed X-Wing binding once
`accountScopedWriteV2At` is set. Account notices wrap their key with purpose
`account-notice` under the Account content fence. Only the Home notice writer
may use an OTHER owner key for `account_notice.v1`, and the Inbox opens it
with that purpose. Plugin webhook
deliveries store `{ t: 'encrypted-other', c }`, an X-Wing box with purpose
`webhook-delivery` bounded at 36,701,297 bytes; `{ t: 'encrypted' }` stays the
BOX bundle to the classical key. Admission re-reads the recipient under the
Account content fence and refuses an envelope whose kind or key fingerprint no
longer matches. A pending webhook sealed to the classical binding can reach
`content_unavailable` after the worker re-pairs with the rotated Account and
loses access to that binding. The sender can submit a new delivery after the
worker re-pairs.

In 0.3 development source, new E2EE Machines use the verified Account resource
recipient as soon as the Account enrolls. Ordinary Full Machines with the
admitted local Account root seal their new key with Machine-purpose SELF.
A new Full Machine with only a classical key after enrollment must re-link
from a trusted device that holds the current Account content key.
The Home seals new hosted Machine keys with Machine-purpose OTHER to the
same Account recipient. Restricted Machine enrollment uses OTHER for both the
Account and the explicitly bound installation. The existing classical Machine
registration is available for genuinely unenrolled E2EE Accounts. A pending
Account settings and KV write switch still allows enrolled Machine registration.

At the unreleased 0.3 cutover, a legacy Home bearer can reconnect an existing
Machine with its stored installation identity. It cannot register a Machine,
attach or replace an installation key, or retire a different Machine through
registration. Ordinary contemporary registration installs or changes a key
with its verified current sign-in bound in the same transaction. An offline
0.2 E2EE Machine with an unchanged registered key can enter the predecessor
cohort. The migration records predecessor installation provenance once.
Registration and key changes establish current provenance, which replacement
and undo preserve. A later upgrade request requires a current legacy sign-in
of the same Account and a signature from that installation. A retained 0.2 Machine
without an installation key requires re-pairing.

- In unreleased 0.3 source, an Account-authenticated registration with a valid
  installation signature may rebind that Account's existing Machine id to a
  different installation id or public key. Registration preserves the incumbent
  metadata, daemon state and content-key envelope; content-key compatibility
  checks still apply. Reconnect uses the exact stored recipient fingerprint,
  including an absent fingerprint. A deliberate re-pair after recovery-key
  rotation uses the current fingerprint. Replacement between different Machine
  IDs can follow the same Account's verified initial classical-to-X-Wing
  enrollment. A different Account cannot claim the Machine id. Controller-bound
  managed resources retain their Machine id and follow its new installation in
  the same transaction, so the owner can admit Stop or Delete again.
  Existing Machine sockets close after commit. A displaced installation receives
  `410 machine_revoked` at its next authenticated socket connection. The CLI
  rotates its local Machine id without making the rebound Machine a replacement
  candidate, then uses normal daemon restart/registration (or the next manual
  daemon start). No installation history is retained: a later explicit, valid
  same-Account registration with the current bound sign-in can rebind again. Missing/invalid legacy socket proof
  remains unverified and cannot authorize installation-bound RPCs.
- The Kept local-history review date travels in the existing Machine metadata
  content. The daemon writes it through the Account-mode Machine codec and the
  same share-wide content admission as the former daemon-state date. Only
  the already-authorized Machine content audience receives it. Home uses the
  date to demand history individually when due, and Machine Storage can read
  the retained daemon-state date for a legacy row. There is no separate clear
  index, history record, or route.
- In unreleased 0.3 source, the existing Machine census, exact GET and
  read-batch projection carry the requester's effective `accessClass` (`full`
  or `restricted`) when the reader sends `X-Happier-Machine-Access-Class: 1`.
  Clients send the header when that Home reports `machines.accessClassRead`
  enabled. Older Homes continue to return their ordinary Machine rows.
- A sharer sets the default class for a direct, Team, or Group Machine grant.
  Existing grants without a class default to Full. A recipient can restrict
  their own access through a grant or return to its default. Any applicable
  Restricted grant, recipient preference, or Restricted Machine takes
  precedence over Full.
  Full allows the requester's Account credentials to be sealed to the receiving
  installation. Restricted uses the scoped Session birth path where available.
  An Action that needs Account material on a Restricted installation returns
  `requester_account_material_unavailable` before sending it. A daemon with
  retained Automation custody rechecks the class at Home before using it again.
- In unreleased 0.3 source, approving an Account, Terminal, or Home device pairing
  requires an interactive sign-in with present-user authority. A sign-in bound to
  a current Full Machine can approve. A Restricted Machine receives the typed
  `present_user_required` refusal, as do calls made with automation authority.
- Account Security changes such as recovery-key rotation, password changes and
  encryption migration require a current unbound Account app sign-in with
  present-user authority. Home returns `present_user_required` for Machine-bound,
  terminal, legacy and automation credentials on those writes. In 0.3
  development, direct API-token creation also accepts an ordinary recorded
  terminal sign-in. A Machine-bound terminal needs current Full custody on the
  authenticated Account. The v2 content-key wrapper requires direct execution.
  PQ enrollment preparation (`prepare_pq_enrollment`), PQ enrollment (`enroll_pq`),
  and Account-scoped reseal completion (`reseal/complete`) instead accept any
  person-class credential (CLI and daemon included), because the incumbent-key
  enrollment proof and server-verified reseal state are the barrier; mode changes
  and the other Account Security writes keep the unbound app sign-in requirement.
- An unbound Account app sign-in can read or save `cloudMachineDefaultAccess`
  using `GET` or `PUT /v1/account/cloud-machine-default-access`. The stored
  preference starts at Full and applies to eligible newly enrolled cloud
  Machines. With the PQC writer active, users can choose Restricted in Machine
  defaults and eligible first-person daemon acquisitions read the preference
  during enrollment. A Restricted Machine never holds the Account key. Its runs
  use scoped grants. For Restricted enrollment, the Full controller signs the
  new guest's Ed25519 and X-Wing keys from the pinned bootstrap. Home issues an exact
  installation credential, and the guest registers one Machine data key sealed
  for the Account and for the installation. Missing current signing custody
  yields `no_trusted_machine_online`. An armed Workflow also carries its
  separately authenticated Run box over the same bootstrap.
  Happier-operated infrastructure requires Restricted access.
  Unavailable or concealed Machines stay absent. The projection confers no
  installation or key-transfer authority.
- In unreleased 0.3 source, the existing Machine census and exact-row projection
  carry `recipientWorkPending` and `recipientWorkCursor` for current encrypted
  Manage holders. The access owner derives pending work through the same
  verified-binding/envelope predicate as the `action_required` recipient page,
  using one set query per portable database bind chunk. The cursor is the
  existing `machineRecipientAccess` Account change cursor, not a new queue or
  durable progress marker. UI refreshes prepare only pending work or an advanced
  recipient cursor; the per-Machine pass still rechecks its first page and every
  conditional key write still verifies current access, binding and content
  versions. These scheduling facts confer no key-transfer authority.
- In 0.3 development source, `machines/machinePublishedContentV1.ts` owns one
  share-wide opened-content shape for the custodian and recipients. CLI registration,
  daemon publication, and UI metadata, policy, Runner and Account-conversion
  writers consume its write admission before serialization. It
  permits declared host identity/version, OS-home and installation-root facts,
  host-maintenance diagnostics, capability/readiness, nonsecret endpoint facts, and
  Local Services count/readiness. Private Sync relationship ids, controllers, paths
  and status, foreign work ids/commands/content, and undeclared peer/transfer native
  bags are not part of that projection. This is producer-side admission, not
  recipient-specific UI redaction, and does not claim an arbitrary path-free blob.
  Plain socket updates validate the incoming metadata or daemon-state field
  against its published shape. A read by another Account still requires both
  retained fields to satisfy the share-wide content contract.
- The development machine-resources contracts admit `metadata.resourcesPolicyV1`
  and `daemonState.resources` through that same share-wide content owner and
  Machine-mode encoding. The resources policy, including its Storage section, and
  the resources projection are visible to admitted Machine recipients, not private custodian
  overlays. Resources contain host/reporting facts, attention reasons (including
  volume labels), and typed automatic-action facts such as counts and bytes;
  they exclude session titles, raw samples, chart series and retained history.
  A reporting summary requires observed host facts; typed unavailable summaries
  include host facts only when previously observed, including on first-read failure.
  Live sampled metrics and history remain at the daemon and are disclosed through
  admitted Machine RPC reads, not written into server-published Machine content.
  Storage scan/index paths, category items, suggestions, per-Account Pile refs and
  Trash manifests likewise leave the daemon only through admitted Machine RPC:
  E2EE for encrypted Accounts and the explicit plain envelope for plain Accounts.
  They are not Machine metadata or daemon-state projections. The user's
  `storage.protectedFolders` list is the intentional exception: it is synced in
  the share-wide resources policy using the existing Machine-mode codec and CAS
  writer, not a private custodian overlay. Whole-disk reads and protected-folder
  mutations remain custodian-only even though that policy is share-wide.
  These are development-source contracts, not released feature availability.
- The development C1 `service_health` source uses the same private Account
  Artifact codec and audience admission. Service conditions retain the service
  owner's canonical identity and `machine_service` page. Platform, deployment,
  aggregate, backup and Domain conditions use a matching Environment page;
  a platform target needs no fabricated Machine. Fixed condition tuples keep
  Domain availability separate from certificate renewal and each backup check
  separate from the others. A configured check uses its subject and check id,
  independent of observation host. Receipt ids, configuration revisions, actors
  and observation times do not enter the notice key. Header and body must agree on
  that source, target and `healthPhase`. Recovery updates the same Artifact as
  an unread `update`; the private Inbox acknowledgement may settle only that
  recovered content, with its revision check intact. It cannot edit the service,
  target or evidence, or resolve an active failure. Plain Accounts remain
  keyless and E2EE Accounts retain the normal Account-key checks. The deployed
  service adapter admits Source access once per attachment, then passes an
  acknowledged Production opening to the existing dispatcher on that admitted
  controller. A remote controller hop carries only Machine/Home ids, Artifact
  id and revision. The receiver admits the same-Account installed target once,
  opens the exact private committed notice once, and derives delivery content
  from that notice. Destination HTTP requests do not repeat Home admission or
  reopen the Environment. Source-access withdrawal takes effect at the next
  deploy or teardown; admitted observations on the user's Machine continue.
  Cancellation and Account-scoped settings custody
  remain in force throughout the bounded delivery.
  Equal retries, evidence-only changes and recovery do not admit another default
  push. Remote delivery uses the existing channel dispatcher and never falls
  back to the target or discovers another Account's channel credentials. A trusted
  plugin's exact `artifact.get` may read private owned notice evidence in its
  host-admitted Account. This read grants no notice creation, acknowledgement,
  deletion, sharing or export authority; foreign/shared/mismatched evidence and
  external credentials remain refused. This describes
  the development storage contract, not released deployment-monitoring availability.
- Development machine-vitals alert delivery uses the existing Account notification
  and Artifact owners. The strict `resource_limit` notice includes machine/volume
  identity and witnessed condition evidence, not Session titles or command lines.
  Current writes use the private `account_notice.v1` Artifact kind with an
  admitted host topic; retained `usage_notice.v1` records remain readable through
  their existing codec. Both use the same Account-mode Artifact owner and are
  excluded from sharing and the ordinary browser. This creates no second notice
  store or share-wide Machine metadata. Push preview policy remains independent of the
  private Inbox body, and unavailable live-work counts are omitted rather than
  fabricated. The Account's keyed machine-offline opt-in is consent, not a
  per-machine resources-policy field. In development source,
  `settings.set` at `notifications.machineOffline` changes one Machine id in
  `machineOfflineAlertsV1.machineIds` through the Account settings mutation owner.
  Its derived `accountRemoteAlertPolicy.machineOffline` discloses the opted-in
  ids to the Home, bound to the Account settings version; it does not grant
  remote Session-alert consent. The separate strict `MachineRemoteAlertV1`
  payload carries Home, Account and Machine ids, an offline/recovered phase and
  preview policy, never Machine names, metadata or encryption keys. Device
  enrichment retains the existing authenticated Account-mode custody checks:
  exact admitted Machine identity, current custodian, revocation/replacement,
  current Account encryption state and matching Machine storage mode. Optional
  names are opened through the incumbent plain-envelope or AES-GCM Machine
  codec, not the Session payload codec. The server payload stays content-free.
  Recovery dismisses only strict matching Home/Account/Machine notices; the
  JavaScript background owner re-admits that scope before each outward OS
  dismissal. Consent is default-off per Machine, with no historical-working
  eligibility or additional presence flag. Delivery remains custodian-only;
  shared recipients cannot enroll the custodian through their own preference.
  The existing presence-timeout transition supplies the server sender, which
  rechecks current custody and settings-version-bound Account consent before
  applying existing Account/device policy. Admitted Machine alive normally
  submits quiet, content-free recovery through the same push owner. An opt-in
  written while the Machine is offline records a one-shot return request in
  the remote-alert owner's existing server storage. Recovery consumes that
  request and may carry generic visible "back online" copy under the same
  delivery policy, without changing the strict payload or disclosing a name.
  Opt-out clears the request; ordinary enrollment keeps quiet recovery. No
  Session history or private metadata enters eligibility. These development-source contracts do
  not claim released offline-alert availability or physical push certification.
- Machine Sync publication carries only engine/carrier readiness. Its existing
  daemon-state version advance invalidates demanded private status/conflict reads
  for the exact Home and controller. Those reads remain at the admitted relationship
  owner; the existing UI status store and conflict paging owner preserve last-known
  values and reject responses begun before invalidation. No private status is
  hydrated from the Machine channel.
- Tolerant stored readers can discard retired fields, but their output is not proof
  that retained bytes are safe to disclose. Recipient preparation must open both
  entire current blobs and consume `isMachinePublishedContentSafeV1` before sealing;
  delivery commits bind the checked metadata/state versions. Retained unsafe
  ciphertext still requires an authorized custodian publication that commits
  rewritten content. The content-key conversion preserves the opened content and
  does not establish this privacy transition. A projected cache, a valid key alone,
  or a metadata-only Manage write cannot establish that transition. These are
  development-source contracts, not certification of a loaded or released runtime.
- Development Machine access-loss effects compare the canonical effective-access
  union before the mutation and after its final state. The Team membership wrapper
  captures Machine and Session impacts together around the enclosing transaction;
  a surviving grant prevents intermediate loss from becoming final revocation.
  Final loss publishes Account invalidation and, after commit, disconnects the
  actor's exact Machine/AccessKey-bound Session sockets. Session history and
  AccessKey bytes remain intact. A final Manage→Use downgrade uses the same
  custody cleanup dispatch, carrying Home's remaining Use role: the terminal
  owner closes only that actor's Machine-custody interactive terminals, preserving
  Project/Session terminals, member identity and already-admitted finite work.
  It does not disconnect the still-entitled Project/Session sockets.
  Reconnect recovery unions those historical subjects
  with exact requester attribution from the daemon's existing live-work inventory,
  revalidates current access and closes open-ended interactive access. Already
  admitted finite Session, Action and Service work retains its existing settlement
  and explicit Stop; withdrawal refuses subsequent requests rather than cancelling
  that work. Unknown inventory coverage or unavailable cleanup is reported
  incomplete; socket invalidation alone never proves process cancellation.
  Private managed-Service previews are open-ended interactive access: the same
  access-loss push reaches every API process and retires viewer credentials and
  streams. Their runtime also retires in-flight viewer/starter mint attempts begun
  before admission. Public-exposure creation joins that same attempt owner, so a
  late URL, native credential or public exposure cannot survive the sweep.
  This request lifetime ends on completion and does not block a fresh admission
  after access is restored.
  The UI consumes `machineRecipientAccess` as an invalidation, then withdraws
  persistent Machines omitted from the complete access-filtered census even when
  `Machine.revokedAt` is null. The census owner checks its existing pre-request
  Machine snapshot and revisions, including omitted rows, before replacing either
  inventory or display membership; an older read merges instead. Exact Session-bound
  Machines remain outside ordinary discovery membership.
- Physical Account erasure in 0.3 development source admits the current direct,
  Team and Group recipients of its owned Machines and authored grants before
  lifecycle locking. It captures access before deleting those Machines or grants,
  then reuses the same `machineRecipientAccess` publisher after their removal.
  Recipients refresh the census after commit; Home/Team directory changes alone
  do not invalidate Machine discovery. The Account-erasure owner still removes
  AccessKey tuples and owned Machines while retaining foreign requester Session
  history; ordinary grant withdrawal retains its existing AccessKey behavior.
- The development access projection preserves each audience member's compatibility
  and key recoverability. Current Manage authority permits Team/Group level edits
  independently of a member's readiness. Incompatible Plain members are explained
  without offering a futile key Retry; initial preparation and Retry consume the
  same canonical `canPrepareKeys` fact for recoverable members.
- In 0.3 development source, stored Plain Machine envelopes are opened through
  the canonical stored-read projection: extra envelope fields are dropped,
  required `{ t: 'plain', v }` content remains validated, and re-encoding emits
  only the canonical envelope. Encoded metadata/state mutation admission stays
  strict; tolerant reads never reinterpret encrypted or malformed content as Plain.
  A recipient cannot read retained unsafe Plain content before actual safe
  custodian publication. That refusal is `content_unpublished`, not a pending
  encryption key: Plain Accounts neither fabricate keys nor retry key delivery.
  The optional closed Machine `access.reason` preserves that cause for clients;
  it is presentation evidence, not additional access authority.
- E2EE Machines retain the client-encrypted per-Machine branch. In current development
  source, a present `dataEncryptionKey` envelope selects the exact Machine content key
  for metadata and RPC. Account content material opens that envelope, including the
  existing content-key derivation for recovery-secret credentials; it does not replace
  the selected key. Only a genuinely absent/null envelope retains the historical
  credential-specific Account-key or legacy-secret reader, and only for the
  authenticated custodian. An admitted recipient uses the Machine access projection's
  resource mode and its own envelope; pending, refused or malformed access cannot
  reach the historical fallback. The persisted custodian Account mode is the storage
  authority, not possession of keys or the viewer's Account mode.
- New persistent E2EE registrations use a random 32-byte Machine content key for
  both credential forms. Registration adopts the returned winning envelope before
  opening content. Repeated or losing proposals cannot replace existing metadata,
  daemon state or envelope through registration. Plain registration remains keyless.
- CLI `ApiClient.prepareMachineContentKey` and UI `Encryption.prepareMachineContentKey`
  consume the same Protocol `prepareMachineContentKeyV1` owner lifecycle and
  `createMachineDataEncryptionKeyV1` resource-key producer. With the protected writers active
  the proposal is SELF under the caller's admitted Account content root (CLI:
  `resolveCliAccountScopedCryptoMaterial`; UI: the rotated or paired root, which is
  the whole material of a rotated-only Account); without a root it fails with
  `encryption_material_unavailable` instead of sealing LEGACY. A SELF proposal also
  names `accountXWingPk`, the Account X-Wing key derived from the sealing root. Under
  the Account fence the Home admits it only when that key is the current binding's and
  the Machine's installation has acknowledged that binding, so a proposal sealed under
  an earlier generation stays refused after rotation and re-acknowledgement. They prepare historical owner content through
  `POST /v1/machines/:id/content-key/transition`. The transaction compares the exact
  existing owner envelope and both content revisions, then commits the matching new
  envelope and opaque metadata/state together, advancing both revisions even for
  null state. The server never opens content. A lost acknowledgement is resolved
  only by observing that exact proposed post-state; it does not replay the write.
  Conversion preserves the entire opened blobs, including display name and finite
  policy, and does not itself authorize wider disclosure. In current 0.3 development
  source, the same owner also recovers an encrypted predecessor Machine whose
  custodian Account is already plain. Its authenticated custodian-only
  `GET /v1/machines/:id/content-key/transition` returns the raw stored snapshot that
  ordinary mode-aware readers keep locked. Upgrading or restarting the CLI on the
  computer retaining the old key triggers recovery before Machine registration.
  That client must open both blobs with genuine retained historical material before
  submitting a plain marker and plain
  envelopes through the existing whole-content CAS. The persisted Account mode
  chooses the target; a missing key, failed opening or stale basis leaves the row
  untouched. Recovery clears the obsolete content-key fingerprint and reuses the
  normal Machine invalidation and daemon content-context refresh lifecycle.
  Subsequent registration keeps a physically plain Machine fingerprint null, even
  when the installation retains a historical key. The server verifies the original
  installation proof before normalizing the stored pin; encrypted predecessor rows
  keep their existing pin until the complete content conversion commits.
  Account-mode migration uses that same whole-content CAS. Each Machine directive
  includes the observed `expectedDataEncryptionKey` alongside both content versions;
  a different envelope at unchanged versions refuses the complete inventory before
  any replacement. Conversion validates known metadata/state fields while preserving
  the entire opened JSON blobs in both directions, including predecessor extensions.
  Machine recipient preparation captures the Home/Account transport. The shared
  preparation owner observes the authenticated Machine and runs this custodian
  conversion before requesting the strict current-key-holder recipient census,
  so a genuinely envelope-less predecessor Machine can complete its first share.
  After recovery-key rotation, an owner using current Account custody can open
  an envelope-less E2EE Machine with the authenticated recovery history for that
  Home and Account. The conversion releases the borrowed history before returning
  the independently wrapped Machine key. Account mode conversion uses the
  same scoped reader for exact owned Machine rows before transforming the
  retained metadata and daemon state. It preserves the observed wrapper
  and revisions for the conversion’s compare-and-swap.
  Foreign Manage holders cannot convert custodian content; they use their current
  delivered key tuple. Preparation refetches the
  current worklist after conversion, and checks the exact owner fingerprint, caller
  wrapping and both content revisions. The entire raw metadata/state must satisfy
  the published-content safety predicate before sealing; retained private bytes
  remain pending until actual safe custodian publication. Current Manage holders
  service later recipient changes through the existing AccountChange feed. The
  canonical Machine access owner publishes the focused
  `machineRecipientAccess` kind for the affected Machine; clients refresh that
  Machine and advance recipient preparation only from this fact. Generic
  `machine` content changes, including metadata and daemon-state revisions, do
  not imply recipient demand. Owner-envelope, access and mode changes remain
  direct preparation inputs. The client reuses the Session preparation pass
  rather than creating a separate queue.
  Background preparation excludes published revoked or replaced Machines even
  when their retained access projection still says Manage/ready. The shared
  preparation owner also rejects an observed retired row before custodian
  conversion or recipient census. Historical display reads are unchanged;
  current Machines still retry unavailable recipient preparation through the
  existing invalidation lifecycle.
- Encoded Machine metadata/state writers carry `expectedDataEncryptionKey` with
  their expected content revision. `keyBasis` projects that owner-envelope identity
  separately from the caller-openable `dataEncryptionKey` recipient wrapping.
  A retired-envelope writer fails even with current content revisions. Ordinary
  update carriers project committed basis revisions; conversion also changes the
  opening envelope. Only affected Machine caches and contexts retire. Results begun
  under a retired context cannot install it again; an already-issued RPC retains
  its captured reply codec without effect replay or a universal process drain.
  Exact Machine reads may admit that context before the fleet store hydrates its
  presence-only row. Socket hints compare with the encryption owner's admitted
  context, using stored facts only when none exists. An unchanged hint retains
  the cipher. Omitted patch fields retain that admitted envelope, owner basis,
  mode and access; explicitly malformed, null or changed fields do not. A changed
  key, mode or access context still retires it through the
  same encryption owner before content can be reused.
- A malformed or unopenable present Machine envelope fails closed. UI hydration locks
  the Machine and retires its previous cipher and decrypted Machine cache; a later
  valid envelope can hydrate it again. The CLI's
  `callExactMachineRpc` accepts `expectedEncryptionMode: 'e2ee'` captured from verified
  context. It rejects a substituted plain marker before payload emission and never
  follows Machine replacement redirects. Ordinary
  `callMachineRpc` retains its existing replacement behavior.
- In 0.3 development, `POST /v1/machines/read-batch` transports selected exact
  reads through the same access/opening owner as `GET /v1/machines/:id`, including
  ephemeral runners. Absence and unavailable access remain indistinguishable.
  This does not turn the ordinary persistent-Machine census into an exact lookup.
  UI readers share only pending parsed observations for the same captured
  Home/credential and demand; each borrower keeps its key/access/currentness
  checks. Fresh maintenance, custody and mutation-confirmation witnesses do not
  borrow an earlier ordinary read.
  Projection and Action-schema readers admit each borrower through the canonical
  Machine RPC owner before joining a server acquisition or reusing a retained
  declaration. Joins require the exact captured credentials, material, carrier,
  Machine context and question revision; a predecessor's successful admission
  cannot admit a replacement borrower. Each borrower can retire independently;
  only the final departure cancels the shared physical read.
- In 0.3 development, the normal Machine census can publish pending display shells
  before fresh keys open. Activity-ordered hydration uses the existing concurrency
  owner and releases the JavaScript thread between cohorts. After publishing
  shells, the same admission and hydration owner finishes currently online
  content before offline background cohorts, so those cohorts cannot hold its
  key or content batch; exact reads still await key admission.
  Retained opened content is re-admitted before reuse. Pending
  shells grant no decrypted-content or RPC authority. The
  Account encryption owner shares exact envelope openings within its captured
  Home/Account generation as described under UI material-opening ownership above.
  Each caller's currentness is rechecked before returning its result. Machine key, access and
  creator-trust admission still precede decrypted publication.
  An opted-in census may carry only the facts of a revoked Machine. Those
  rows do not admit a content key or supply recipient repair input. Visible
  historical labels open content through the exact reader. See
  [compact revoked Machine census rows](compatibility.md#compact-revoked-machine-census-rows-unreleased-03).
  A current scoped row with admitted content can qualify for exact execution while
  unrelated rows are still hydrating; whole-list settlement still joins all jobs.
  Retained display content awaiting newer versions does not carry that readiness.
  When the socket opens newer content under the same key/access context, list
  hydration can finish the other field and preserves each newer opened version.
  A newer key-basis hint keeps execution pending until its versions open; current
  opened display fields may finish independently. Content-only socket patches
  retain the unchanged capability projection rather than replacing its identity.
- Successful opening and the expected-mode check do not authenticate the provenance
  of a published scoped key, so scoped Machine-content keys for a Temporary computer
  carry their own signed binding. In current development source the creator seals the
  Runner runtime bootstrap and the Runner opens it with
  `openVerifiedRunnerRuntimeBootstrap` (`apps/cli/src/ephemeralRunner/runtimeBootstrap.ts`):
  the bootstrap must name the exact Home identity, activation, creator Account, Session,
  Machine, installation and launch-manifest commitment, its binding must equal the one
  the creator already reviewed, and `verifyRunnerMachineContentKeyBindingV1` must verify
  the `happier.ephemeral-runner.machine-content-key` payload — including the content-key
  fingerprint — against the creator's activation signing key. That activation key is the
  proof root: it is derived locally from this Runner's own activation package and
  recorded by the Home when the creator created the activation, never taken from a
  relayed field, so a DataKey-only or token-only creator needs no Account signing
  authority. Any mismatch zeroizes the key material and fails closed with
  `runner_runtime_bootstrap_binding_invalid`. The server verifies the same binding
  before review (`activationProgress.ts`) and before materialization
  (`materializeEphemeralRunner.ts`), and persists it as the Machine's
  `runnerContentKeyBinding`; a Plain endpoint must carry no binding at all. The feature
  remains unreleased, and its composed release checks do not make this implemented path
  absent.
- Runner endpoint facts are sealed to the creating Account's signed current X-Wing
  recipient when available. The immutable activation binding selects the tagged
  X-Wing box or the retained classical bundle. The X-Wing context is the exact
  activation binding. Home admits the recipient from the same Account census used
  for resource envelopes. A rotated Account cannot create a classical activation.
- The protected Runner birth writes both the Session owner envelope and the Machine
  envelope to that Account's current signed recipient. The creator signs the two
  exact envelopes and reserved identities with the activation key. Home verifies
  this proof under the publication fence and writes the creator's owner tuple in
  the same transaction as the paired resources. The sealed Machine verifier fact
  follows the Account's admitted write policy. Readers open either Account frame
  and require the exact activation and Machine identities.
- Which branch a published Machine key takes is never decided by the Home's own `kind`.
  `resolvePublishedMachineDataEncryptionKeyV1` classifies a Machine as a Runner when the
  reader supplies a Home-independent `trustedMachineKind` — creator-device custody,
  resolved for *every* Machine by
  `apps/ui/sources/sync/domains/machines/runnerMachineContentKeyTrust.ts` rather than only
  for rows the Home labels a Runner — **or** when the row carries a
  `runnerContentKeyBinding` at all, the field the server writes only at Runner
  materialization. Either fact makes the released absent-envelope Account-key fallback
  unreachable, so relabelling a Runner `persistent`, or omitting `kind` entirely, fails
  closed instead of disclosing a Home-chosen key. A genuinely persistent Machine keeps
  both released behaviours. Every reader shares that one decision owner: UI Machine sync,
  the `new-machine` socket hint, the server-scoped exact-Machine RPC pool, the CLI daemon
  reader and the SDK. None of them keeps a local "is this a Runner?" rule of its own.
  The development UI awaits durable creator custody before selecting E2EE Machine
  semantics, including after a cold start. Failed or corrupt custody is unavailable,
  never cached absence; a later read can retry. The scoped RPC cache shares the
  published row and opened envelope, then verifies each caller's current trust through
  the same resolver, including callers joining an in-flight lookup. Unavailable
  resolution retires the previous Machine cipher and rejects with
  `MACHINE_ENCRYPTION_UNAVAILABLE` before socket creation or payload emission.
  A scoped call whose Home, Account and credential are exactly Sync's applied active
  runtime reads no row: it uses Sync's push-maintained Machine projection and cipher
  (`apiSocket.captureBoundMachineRpcContent`, the same selection and currentness as
  `apiSocket.machineRPC`) and re-asserts that binding immediately before emission. A
  locked projection (including a downgrade-pin lock or non-ready access) refuses with
  `MACHINE_ENCRYPTION_UNAVAILABLE` and never falls back to the row read; only an absent
  Machine, a Runner row or a key Sync has not opened reads the row. Secondary and
  scoped-only Homes read the row on each call. Only
  an explicitly resolved legacy Machine uses the released absent-envelope fallback.
- **Accepted residual (ruled 2026-09-23): a device that did not create the Runner inherits
  the released persistent-Machine trust level.** Such a device holds no device-local
  creator custody, so it supplies no `trustedMachineKind`; it can open the creator-sealed
  `runner_machine_content_key_verifier` fact with Account material, but that fact
  identifies nothing until a binding names it. If a malicious Home strips **both** `kind`
  and `runnerContentKeyBinding` from the row, that device sees an ordinary persistent
  Machine and accepts an envelope the Home sealed to the Account content public key it
  already publishes. The root cause is not Runner-specific: released
  `encryptedDataKeyEnvelopeFormatV1` is one version byte plus a box bundle around exactly
  one 32-byte key, with **no AAD and no `machineId`**, so nothing inside an opened
  envelope says which Machine it was written for. Every Account-sealed per-Machine key has
  this property. Blast radius: that one device would read and write that Machine's content
  under a key the Home chose, which discloses what it sends for that Machine and lets the
  Home forge what it reads. It does not reach the Runner or the creating device — the
  Runner uses the key from its binding-verified bootstrap, the creating device classifies
  from its own custody, and the server verifies the same binding before review and
  materialization — so substituted key material cannot be laundered back into the
  Runner's own content. The SDK degrades further to Account sealing on such a row
  (denial of service, not disclosure), because its Runner path requires the row's kind.
  The settled Home-independent verifier fact does not close this: it travels only as
  `creatorVerifierFactCiphertext` on the same strippable `runnerContentKeyBinding`, so a
  Home that strips the binding strips the fact with it, and a non-creating device has no
  `trustedMachineKind` of its own. The only change that closes it is binding released
  `encryptedDataKeyEnvelopeFormatV1` to its `machineId` — a released-format change for
  every Machine, not a Runner change — and that is why the residual is accepted.
  (0.3 is a one-way upgrade, so old-writer erasure of a replicated map is not the
  reason.) This residual is only the doubly-stripped non-creating-device case; it does
  not cover Session→Runner correspondence for protected SDK requests, described next.
- A protected external Action can target that Runner. The API Token-authenticated
  `GET /v1/machines` bootstrap projection names a Runner Machine with its kind, winning
  installation, Account-sealed `dataEncryptionKey` envelope, that same
  `runnerContentKeyBinding` and the activation's persisted `runnerClaim`
  (`RunnerClaimV1`, the endpoint's activation-signed claim, which carries public keys
  and signatures only, never a credential); a persistent Machine keeps the released
  content-free projection. The SDK opens the envelope with its Account
  `{ type: 'dataKey', machineKey }` material and resolves the key through
  `resolvePublishedMachineDataEncryptionKeyV1`. The Home identity and creator Account
  come from the SDK's own locally pinned credential (`encryption.pins`). A `machine`
  target names the Machine directly. A `session` target selects the Runner only
  through its claim (`packages/sdk/src/machines.ts#resolveMachineProtectedActionMaterial`):
  the resolver opens the verifier fact, verifies the claim under that same activation
  signing key, and accepts the key only when the claim's `activationId`, `machineId`,
  `sessionId`, Home, creator Account and installation equal the verified binding, the
  selected row and the requested Session. The Machine-key binding signs no Session, so
  an authentic key for Runner B is not proof that B holds Session A; without this check
  a request for A sealed to B's key would be disclosed to B's key holder even though an
  honest B refuses the foreign Session before opening it. A Home that rewrites the claim
  breaks its signature; two rows claiming one Session fail closed; a Session no Runner
  claims keeps the released Account sealing, which a Runner cannot open (denial of
  service, not disclosure). The SDK then seals the V2 request with the resolved Runner
  content key. A substituted binding,
  verifier fact, envelope or Machine fails closed with `invalid_encrypted_envelope`;
  the SDK never downgrades a Runner target to plaintext or to Account-only sealing. The
  Runner opens the request with the same key it received in its verified bootstrap and
  executes only inside its own Session, so the Home relays bytes it cannot read in either
  direction.
  An endpoint that serves no bootstrap projection at all — a daemon-hosted Action API —
  keeps the released Account sealing, which discloses nothing and simply cannot be
  opened by a Runner.
- Plain Machines carry base64-encoded `{ t:'plain', v }` metadata/state and use the
  corresponding plain marker in `dataEncryptionKey`.
- Machine RPC uses the persisted Machine row mode. Token-only callers never enter the
  account-cipher path.
- Used in:
  - `POST /v1/machines`
  - WebSocket `machine-update-metadata` / `machine-update-state`
  - `update-machine` events

### Personal Machine Pool administration (0.3 development)

Personal Machine Pool names and optional descriptions follow the [private-label
contract](#private-labels-and-server-readable-exceptions-03-development). New labels
for an E2EE Account are sealed for that Account. Plain Accounts write plain
envelopes, and pre-envelope labels remain readable until an ordinary save. The Home
can read member Machine IDs, priority tiers, enabled bits, revisions, timestamps,
and the availability projection to validate membership, apply optimistic
concurrency, observe generic Machine presence, and resolve an exact Machine.

That boundary does not change Machine or Session content encryption. Pool membership
does not disclose encrypted Machine metadata or daemon state, grant Machine RPC or
Session access, carry credentials, or widen Account authority. After selection, the
client binds the returned Machine ID to its captured Home and the existing exact
Machine and Session encryption checks apply.

Pool change notifications preserve that boundary: `AccountChange` carries only the
Pool ID as an invalidation, and an authenticated client rereads the definition from
the same Home. The optional Session `placementOrigin` carries only the Pool ID. Pool
names, descriptions, member IDs, tiers, availability observations, request keys, and
candidate lists are never copied into shared Session content as placement metadata.

A personal Machine Pool also has no relationship to a Connected Service Pool. The
latter selects a credential source; the former selects an execution location. Pool
membership grants neither credential access nor broker authority. Current development
source can use a personal Machine Pool as a Team credential resource's broker
location, but the Pool is resolved server-side to one source-eligible exact Machine.
Only a content-free eligibility result crosses the daemon RPC boundary; source
settings, credentials, endpoint material, and the private Pool roster do not become
recipient-visible. The exact Machine then uses the existing encrypted carrier and
resource admission path.

### Access-only Team subscription delivery (0.3 development contract)

A subscription authentication mode can explicitly declare an access-only Direct
export. The existing custodian snapshot owner projects only its access token,
finite future expiry and declared non-secret metadata before recipient encryption.
Configuration secrets, refresh tokens and the custodian's inference key are not
part of this projection. Existing Direct consent, recipient Account encryption,
Home admission and withdrawal apply without a separate transport or credential
store. Withdrawn Direct material is deleted by the existing reconciliation path.

Muse's device-login declaration uses this contract. Its member-side materializer
writes access-only `muse/auth.json` into the Happier-managed isolated native home;
native Muse acquires its own inference key. Missing or expired access-token
expiry refuses acquisition. Reacquisition uses the next launch or existing
acquisition after authentication failure, with no timer. A long-running Session
that outlives the token may require Resume. Startup was characterized against
Muse 1.4.15; authenticated inference remains a loaded-runtime check.

### Vendor-native Team credential disclosure (0.3 development contract)

Vendor-native delivery is explicit custodian consent to disclose an admitted
inference key to the selected supporting Machine's cloud provider. In the first
Vercel vertical, lawful company-controller source custody and cloud-operation
authority remain separate; the member's guest receives only a random placeholder.
The actual header material is transient in the admitted controller/provisioner
invocation and in the opted-in vendor's live/saved policy. It must not appear in
Happier Action inputs/results, retained operations, logs or guest materialization.
The development source contract does not certify the composed guest isolation or
real vendor behavior.

Account `encryptionMode` remains authoritative. This route creates no new Account
mode, key hierarchy, personal-key relay or inference vault. Existing source
readers still enforce Plain/E2EE envelope and custody rules before disclosure.
Native selection does not remove a recipient's separately granted Direct rights.

Ordinary spawn Ask authorizes only its exact already custodian-authorized native
binding. The installed guest signs the child after approval; Home remints it
through the existing Action issuer for the exact controller. The private birth
association constrains identity and replay, not consent. Owning-Session terminal
release only removes access and does not borrow an ended ingress or disclose key
material to the guest. These rules apply equally to Plain and E2EE Accounts.
Vendor-disclosure review remains required; experimental Team Agent/model pairings
are informational and require no additional compatibility confirmation.

An installed vendor rule may continue serving requests while its controller is
offline. Disabling the resource or requesting removal does not prove vendor
withdrawal, and removing a rule cannot erase key bytes already disclosed to the
vendor. **Upstream key rotation/revocation is the hard stop; controller-offline
policy removal is not guaranteed.** Unknown or partially acknowledged live/saved
updates remain unconfirmed, including after local cancellation.

A placeholder permits use of its sandbox binding. Until per-member OS users and
private execution material are implemented and verified, co-members sharing one
Agent OS user can read each other's placeholders. API projection privacy alone
does not provide that isolation; same-Account Sessions and privileged owners are
not hostile isolation boundaries. See [Provider delivery](providers.md#vendor-native-team-delivery-development-contract).

### Artifacts
- E2EE Artifact `header` and `body` are encrypted bytes encoded as base64.
- Protected Artifact creation refuses a legacy owner content-key envelope after
  the owning Account rotates. Current SELF owner envelopes remain admissible.
- With the protected writer active, Artifact creation and Account encryption
  conversion require an owner key envelope whose tag and length match the
  Protocol format table. This validates framing at Home. The key holder still
  authenticates the envelope when opening it.
- In 0.3 development, `Artifact.kind` is plaintext coarse metadata visible to
  the Home (the kinds in `artifacts/artifactKindV1.ts`, including the separate
  widget layout, definition and saved-group families). The Protocol
  `deriveArtifactCoarseKindV1` function derives it from the header at the writer.
  It is an inventory search hint, not content or access authority. Names,
  bodies, and other E2EE header fields remain encrypted. Plain Accounts retain
  their existing explicit Plain envelopes.
- Historical rows may have null kind. The client inventory writer backfills
  only headers it already opened, through an authorized metadata-only update
  fenced by the current header version; header/body bytes and their versions
  stay unchanged. Filtered listings report unclassified rows; inventories with
  predecessor content use the full inventory until classification is complete. The inventory writer also
  repairs a stored kind that no longer matches its header (for example a Board
  stored as `other` before `work_board` existed). Board listing requests
  `work_board`, using the shared full-inventory fallback while unclassified rows
  remain. An opaque header edit
  without a kind invalidates the previous hint, including edits from old clients.
- Shared folders store their server-readable name, placement and People grants
  separately from the private Artifact organization catalog. Parent-folder grants
  contribute access at most at `edit`, with `comment` allowing Discussion posts.
  The server applies the Protocol People-sharing policy to the exact persisted
  kind. A missing or coarse kind suspends inherited access without dropping the
  placement or any direct grant. The existing header-version-fenced kind repair
  restores eligible inheritance through the Artifact grant and recipient owners.
  Recipients use existing Artifact key envelopes and the later-member repair path.
- Widget inventories request only their specific coarse kind, before opening
  any keys or headers. These families originate in the one-way 0.3 cut, so
  unrelated null-kind predecessor rows do not trigger a widget-wide fallback
  scan. Existing pre-cut development widget rows stored as `other` need the
  canonical inventory writer's classification repair before filtered discovery.
  The coarse hint never substitutes for opened header, ownership or mode checks.
- Plain Artifact values are base64-encoded `{ t:'plain', v }` envelopes with the
  canonical plain data-key marker.
- Stored as `Bytes` in the DB.
- Emitted in `new-artifact` / `update-artifact` events as base64 strings.

In 0.3 development, Bot templates use the existing Account-mode-aware Artifact
codec. A private authoring Artifact and a separate released Artifact share the
`bot_template.v1` kind. Only the reviewed release can be shared through the
template adapter; private autosaves and revision provenance stay in the draft.
Released writes explicitly omit saved-by provenance. Portable bytes contain no
source Session, private draft address or connection binding; channel provenance
is supplied separately by the admitted reader. Generic document browsing omits
templates, while explicit typed selection remains available.

The template kind's grant-inspection policy is owner-only. The existing server
Artifact access owner returns the full roster only to the owner and projects
nonowner census/envelope and grant reads to the caller. Team access does not
disclose the Team roster. Nonowner envelope commits accept only the caller's own
recipient tuple, so their result cannot reveal another recipient's current grant.
Content authorization and the Account-mode/envelope
owners remain unchanged; Can copy grants only view access to the released
Artifact, never access to its source Session.

Instantiation reads the admitted release through that same transport and stores
the recipient's accepted base as an owner-private released `bot_template.v1`
Artifact. Its address and minimal lineage live in the recipient Session's
owner-private `work.templateInstance` binding. Neither the portable content nor
the binding carries source connection credentials or link-opening secrets.
Normal grant-backed copies retain follow; applying updates is a later operation.

Template birth preserves ordinary initial access, manager, primary Team and Team
credential bindings. Its optional signed initial-access admission carries only
selected recipient references and roles. Before birth it authorizes public-key
reads only for selected direct Account recipients; after birth, envelope reads
and commits require the birth-reissued root bound to the actual Session ID,
creation tag and Account. The existing Session access owner still authorizes
the audience and envelope tuples. E2EE envelope preparation uses the new Session
key and settles before copied content and the first Pending input.

Setup selections contain the recipient's Connected Account and saved-secret
references. Secret inputs use the existing Connect/ValueRef acquisition path;
the portable release supplies declarations and reviewed literals, not the
author's resolved credentials. Software setup travels through the existing
immutable birth/resume recipe and admitted requester context, separately from
the private template-instance binding. Update review reads the retained accepted
base and the recipient's bound instructions/skills at the keyholding host; it
does not read or merge learned Memory. Chosen writes keep their owner revisions,
and the accepted base/version changes only after their successful settlement.

An E2EE signed-in template opened by a Plain Account returns the existing
`recipient_key_unavailable` failure with reason `plain_account`. It offers no
copy or durable grant. The UI explains that updates and copies need an encrypted
Account and asks the recipient to have the author publish to the Store, which
serves recipients in either Account mode.

After a successful direct copy or accepted update, the recipient makes a best-effort
accepted-version report through the Artifact access owner. The server records the
source Artifact, authenticated recipient Account, existing private copy routing,
accepted SemVer and report time; it reads no recipient Session or content. Only the
template owner receives version/count/time summaries on existing direct Account
grant rows. Empty summaries mean no report, not non-adoption; several copies may
report different versions. Team/group rows have no inferred aggregate. Recipients
receive no summaries or audience roster. Store templates send no report.
Reports describe last-reported acceptance and do not track
offered versions, skipped versions or following preferences.
Pending birth acceptance does not report completion. Deferred activation reports
after successful runner start with the already loaded private instance and the
resumed requester's credentials.

The 0.3 development UI keeps a header-only device inventory and its Account-change
cursor through `warmCachePersistence`, written by `syncArtifacts.ts`. It uses the
incumbent encrypted native MMKV store; web and Tauri retain the existing plaintext
browser-cache policy, where credentials already live in local storage. Home,
Account and a digest of the current credential identity and content material bind the cache;
sign-out removes that Home's inventory. It contains opened headers and structural
row metadata, never bodies, content keys, key envelopes or private revision provenance.
Hydration publishes last-known rows without complete/current coverage. The writer
captures the existing Account cursor as its read frontier and revalidates changed
rows through authenticated Artifact reads before admitting the inventory as current.
It does not wait for unrelated Account writes to stop. An unknown or expired cursor
requires a full listing.

Development Inbox notices use this same Account Artifact custody. The host stamps
a plugin notice's source from its admitted plugin id and stable item id; the
per-send request id is not its persisted identity. The Account codec derives
private item identity, and updates use Artifact revisions while preserving the
person's dismissal and read state. Plugin resolution changes that same notice.
Stored readers may drop retired presentation fields, but source identity and
plugin page routing remain closed schemas in both header and body. These
notices cannot be shared or published, and their mode is never inferred from
key presence. Plugin item types feed the shared attention delivery decision;
preview formatting remains the existing source/channel contract rather than a
generic redaction of arbitrary plugin payloads.

The 0.3 development Home layout is an Account-owned `home-hub-layout.v1`
Artifact. Its body contains built-in order/visibility, setup dismissals and
independently configured widget instances with width/frame overrides. The
semantic owner is `packages/protocol/src/home/homeHubArtifactV1.ts`; UI and CLI
use the existing Account-mode-aware Artifact transports. Rendering defaults
does not create the record; the first real edit materializes them. After Account,
mode and Artifact-kind admission, the shared reader normalizes missing layout
arrays to empty arrays, drops unknown layout presentation fields, and uses
unpersisted defaults for invalid layout content. Transport and ownership
refusals remain errors. The retired
0.3 `homeHubLayoutV1` Settings document has no reader, writer or migration.
The 0.3 development UI keeps a device-local copy of the last verified Home
layout and its Artifact revisions in `home-hub-layout-warm-cache-v1`. The cache
key binds the Home and Account. Native uses the existing encrypted warm-cache
store and can paint the layout while Account and Artifact admission are pending.
Web stores the serialized projection in IndexedDB and waits for live admission
before displaying the layout. Editing and widget activation require their live
owners. Sign-out, credential rejection, and revocation retire the
affected Home cache, and switching Accounts retires the previous Account's
record. Switching Homes withdraws the previous preview.

Qualified instance refs identify placements, not access grants. Session Board
content remains Session-owned, while direct Companion instances stay in existing
device-local preferences. Viewer connection choices use Connect's existing
purpose selection, not a per-widget selection store.

Reusable 0.3 development widget definitions are Account-owned
`widget-definition.v1` Artifacts. Their declaration bodies use the same plain/E2EE
Artifact codec; widget code does not derive mode from keys or introduce another
envelope. Captured Account ownership and currentness are checked before opening
or mutating a definition. Explicit publication copies the opened declaration
into Session Board content before approval, without exposing the private
Artifact reference or Connected Account selections. Frozen snapshots use the
existing Session Board record encryption and upsert owner; their inert preview
and as-of/provenance metadata are shared content, not credential material.

Shared Project dashboards carry widget titles in the existing instance
`displayName` field inside the `widget-area-layout.v1` body. Sharing a dashboard
discloses those titles to its recipients, including when the referenced widget
definition remains private. The canonical layout writer materializes names when
sharing and when adding widgets to an already shared dashboard; instance renames
use that same writer. It copies no definition body, connection or credential.
Names retain the layout's existing Plain/E2EE Artifact protection and never
enter the coarse server-visible kind metadata.

These stored readers drop unknown fields after mode and ownership admission,
without weakening required identities, private-selection checks or strict write
admission. The [stored-reader policy](compatibility.md#widget-and-organization-stored-readers-03-development)
also covers the generic Artifact body and separately bound private-revision
envelope; stripping an obsolete body field never makes it private attribution.

The in-progress 0.3 binary extension keeps the opened body inside this same
envelope: it is either text/null or a strict `{ blobId, mime, sizeBytes, sha256 }`
reference. MIME and the plaintext integrity hash stay inside the document's
encryption boundary. The private storage owner holds the referenced bytes;
E2EE payloads use the existing per-Artifact key and AES-GCM byte framing, while
plain payloads use the existing server-managed at-rest policy. Neither path
uses the public uploaded-file URL owner. Authenticated blob reads recheck the
Artifact's current authority and Account mode, and key-holding clients check
the opened bytes against the reference before preview or download.

**In 0.3 development.** Machine-scheduled Social posts keep their Account-key
E2EE Collection row. A person who explicitly opts in to Cloud scheduling for a
Cloud-placed site allows Home to read a server-sealed copy of the approved post
and its publication receipt. The scheduled Run carries a wrapped Artifact key
bound to its media revision, requester, Team, post, time, provider and worker
recipient for E2EE Accounts. The Growth worker (`growth_worker`) opens that key
for the admitted attempt. Plain Accounts instead bind the same Artifact revision
without an Account key or worker recipient; Home opens its server-managed at-rest
blob only for the admitted Run. For Meta posts, the public API checks the delivery
grant against the active Run on each fetch and serves the pinned revision in memory.
The stored Artifact blob retains its Account-mode storage policy. A settled Run or revoked grant
returns 404. Home acquires only the explicitly selected, consented Cloud
credential for that requester; it cannot open an Account-key E2EE credential.

After post-quantum writer activation, Home publishes the configured Growth
worker X-Wing draft-11 public key to authenticated clients. The CLI and UI use
the shared OTHER envelope with the Artifact purpose, and Home admits the
current worker's key ID. The worker's seed stays on the worker. When the current
worker public key is unavailable, new E2EE media handoff preparation fails with
`growth_worker_recipient_unavailable`. The worker dispatches stored envelopes
by their parsed suite so occurrences queued before activation can still open
with the configured classical recipient.

The development API mounts `/v1/growth/media-delivery`. The issuer accepts an
admitted Artifact revision, its opened worker key, and the occurrence and attempt
cancel signals. The Growth worker's Social publishing helper issues the URL
for the admitted media and revokes it when publication settles. The
worker and API can run separately against the same database and server at-rest
key. The existing `RepeatKey` store holds the capability digest and expiry,
and server at-rest encryption seals the Artifact key and metadata. The
existing expiry retention removes expired rows.

Issuance requires a configured public HTTPS origin and explicit positive limits
in `HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES`,
`HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES`,
`HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES`, and
`HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT`. Request and memory budgets depend on
the vendor fetch pattern and the deployed worker's memory headroom.

Rejected private uploads retain their exact storage path in the existing
Account-owned `UploadedFile` custody with the `artifact-blob-rejected-v1:`
reuse-key namespace until private deletion succeeds. The next binary upload
retries cleanup; Account erasure also treats those paths as private objects,
including candidates whose Artifact was never created. The blob lifecycle
owner classifies this custody; it adds no cleanup timer or public URL.

Development writers validate candidate paths through the canonical private-key
owner before recording custody, so unsupported legacy Artifact ids cannot leave
undeletable cleanup records. Before a candidate's private write begins, they
capture a pending write in the same Account-owned custody under the Account fence and current
active-status admission. It stays pending until admission or terminal discard;
conversion stages become ready only after their private write completes.
Account erasure checks this custody under the same Account fence and refuses
retirement or physical deletion while any candidate is pending. The Account
stays active with its token epoch unchanged, so the writer can finish and the
owner can retry erasure with the same credentials. Pending state
is never cleared by an arbitrary expiry. Recovery after a process failure leaves
a write's terminal outcome unknown and remains an unresolved development
follow-up; this fail-closed phase does not claim complete crash recovery.

Development Account-mode conversion stages each distinct current/retained blob
privately before submitting the existing signed Account transition. A stage is
Account-owned `UploadedFile` custody in the `artifact-blob-conversion-v1:`
namespace, not a readable Artifact or a mode change. The signed directive binds
the source bytes' SHA-256, target stage identity, target bytes' SHA-256 and target
envelope kind; it carries no inline binary bytes and retains the owning signed
request's 8 MiB budget. The Account transaction rechecks source custody and the
complete retained set, then atomically replaces head/history, resource keys,
recipient wraps and private blob locators. Displaced files become rejected
cleanup custody in that transaction. Exact replay verifies target bytes as well
as the committed document versions; cancellation cannot delete an activated
stage. Account erasure treats both staged and rejected custody as private.
These development contracts do not certify a deployed binary-capable server.

The same development Account conversion refuses with the existing
`artifacts` / `migration_incomplete` result while an Artifact has an active
anonymous or signed-in link, or a retained Happier Cloud Design publication.
That publication stays encrypted after expiry because the owner can renew it.
The migration inventory carries the Artifact
sharing owner's retained-audience projection, so client preparation stops before
content encryption or private uploads; the transaction owner also refuses before
any Artifact write. A Plain link has no client data-key envelope, and the server
does not hold its URL fragment to wrap a replacement E2EE key. Existing E2EE link
envelopes likewise cannot open the conversion's replacement key. Refusal preserves
the content and links. Revoke the links through their existing sharing controls,
retry conversion, then issue new links. Already joined named grants keep their
independent lifecycle. Keeping previously issued URLs across an active-link
conversion requires a separately approved fragment-acquisition flow; it is not
supported by this development transition. An older inventory without the audience
projection is unavailable, rather than evidence that no links exist.

The owner-scoped Artifact conversion
inventory includes a data-key purpose derived from the stored Artifact kind.
The client opens a Home Account Notice with the `account-notice` purpose,
checks the opened header's kind and uses that purpose for the replacement key.
A mismatched purpose refuses conversion before the affected row is written.

Development ordinary Artifact body history uses `ArtifactRevision` rows keyed
by Artifact id and body version. Successful updates retain the displaced stored
body bytes in the same transaction; plain server-sealed history uses the same
Artifact/body at-rest key path, and E2EE history uses the document data key.
Revision reads and restores recheck current grants and the owner's persisted
Account mode. Restore atomically advances the current header and body versions,
using the key-holder's kind-owned header projection for the restored body,
and preserves historical rows subject to the operator's retention count
(default 10) and the [Project Design source pin policy](actions.md#ordinary-account-artifacts-development).

Development ordinary Artifact create/update/restore/retirement transactions use
ReadCommitted with the existing ordered Account publication locks acquired
before reading Account mode, the head or storage budgets. The owner is included
even for an unshared Artifact. Audience discovery is repeated after locking;
a newly observed recipient replays the transaction through `inTx` rather than
extending its lock order. These locks serialize Account quota and document
revision changes while avoiding Serializable conflicts with unrelated cursor
publications. SQLite retains its single-writer transaction boundary.

The development restore request may additionally carry a key-holder-sealed body
envelope for the selected revision. Omitting it retains the previous restore
contract. Plaintext replacements must preserve the selected body content; E2EE
replacements remain opaque to the Home. Both paths retain the selected blob
identity and use the existing grant, mode, quota and header/body CAS owner.
Development revision actor/restore metadata is stored separately from that
shared body: `Artifact.provenance` and retained `ArtifactRevision.provenance`
carry a versioned envelope bound to the Artifact id and body version. Writers
with an admitted actor stamp that person or Agent/session; restore records the
restoring actor and selected version. A generic update without an admitted actor
retains the existing private provenance when a skill creator is present, rather
than inventing a new revision actor. Missing metadata means unknown attribution,
not the last known actor. Header-only edits do not invent a new body save.

For newly written skill records in 0.3 development, optional
`ArtifactRevisionProvenanceV1.skillCreator` uses the existing `ArtifactSavedByV1`
shape to retain the admitted record creator independently of `savedBy`. The
key-holding Artifact create/update/restore owners initialize or preserve it;
editing and restoring never substitute the latest writer. Legacy absence stays
unknown. A new written copy uses its recipient-side admitted creator, rather
than inheriting the source's private attribution. Registry and plugin origins
keep their upstream source semantics.

Skills list/read and acknowledged create summaries expose this field as
`creator` through the same authorized private-metadata reader. It is absent
from bundle files, ZIP exports and template content. Knowing a creator Session
id grants no access to that Session. Creator attribution follows the private
provenance envelope and grant-key boundary below, including plain Account mode;
it adds no server-readable creator index or Account setting.

Prompt Library's development read adapters retain this opened revision actor.
`prompt_doc.get` discloses only `provenance.savedBy`, without workspace source
paths or restore details. Approved Action replay stamps the original admitted
author rather than relabeling the body as authored by the deciding UI. The
Instructions footer reads an approver separately from the existing executed
approval receipt matched to the exact Home, Artifact and body version; it does
not add an audit ledger or write approval metadata into shared document content.

The owner's persisted Account mode controls this private envelope. Plain mode
uses the ordinary plain stored-content envelope and the server's existing
at-rest sealing, without client key material. E2EE uses an independently generated
data key: `Artifact.provenanceDataEncryptionKey` wraps it for the owner and
`ArtifactKeyEnvelope.encryptedProvenanceDataKey` wraps it for authorized grants.
It is never derived from or wrapped by the publicly shared content key. Public
link responses contain neither the private envelope nor its key; owner/grant
reads and history open it through their existing authorization boundary.
If a grant has its content key but no delivered private key, the server omits
private metadata for that caller; ordinary content remains usable with unknown
attribution. Supplied but inconsistent private metadata fails closed.
Authenticated header-only inventories carry the current body version and the
same recipient-private envelope independently of whether document bodies are
requested. The Artifacts browser opens this metadata on a cold list refresh;
background Session and Inbox indexes defer attribution. Demanded skill headers
open private provenance without reading bodies: the CLI header port carries it
with the actual body version, and UI filtered skill and bundle reads open it
through the existing captured Action reader. Unfiltered background UI inventories
still defer attribution. Unreadable private metadata does not erase a readable
classification header. Body and exact reads retain private-metadata validation. Background body hydration
is limited to open approvals and private Account notices consumed by the Inbox;
settled approval bodies are demanded by their mounted transcript. Worker
failures propagate to the existing sync retry owner rather than publishing
locked replacements; completed cryptographic refusals still produce locked
rows. Background decrypt failures stay in developer diagnostics. Ordinary
document bodies remain lazy. Public-link inventory/content paths do not gain
this metadata or its key.

In 0.3 development UI source, an unchanged header refresh retains an already
opened body only when the header/body revisions, raw header, storage mode,
owner and caller access match. E2EE retention also requires the exact content
and private-metadata key envelopes that opened the row; missing custody or a
locked incoming row discards the opened body. This is an in-memory presentation
projection, not another persisted format or authorization source.
When a view needs a body or binary/HTML preview, one finite captured Home/Account
operation opens the head, performs the existing recipient preparation and reads
the preview content. Only that operation's opened row is reused for its blob or
isolated-shell read. Later downloads and retries obtain fresh authority; cached
presentation rows never replace those reads or their mode, access and integrity
checks. Account retirement and cancellation suppress unsettled results.

Live Artifact create/update events carry the same private envelope and the
recipient-qualified wrap projected by the existing access owner. An editing
grant's wrap is not substituted for the owner's. An incomplete update without
private metadata leaves an already-loaded attribution unchanged; a delivered
envelope for a newer body revision replaces it after authenticated opening.
Host-stamped workspace publication facts (Session, run, Machine, workspace path
and source hash) are part of the same private revision provenance. The shared
file-publication owner returns them separately from the public preview header;
UI and CLI key holders preserve them through rewrite, restore and Account-mode
conversion. The public header carries preview metadata such as title, kind,
MIME and byte size. The Artifacts browser reads source attribution from the
private envelope.
Workflow's kind-owned public-header projection removes historical `savedBy`
from new writes, restores and list results; private metadata alone owns saver
attribution. Workflow write admission rejects that undeployed header field;
stored readers discard it without making the remaining known header unreadable.
Earlier unfinished 0.3 writers placed attribution inside shared content.
The one-way 0.3 upgrade does not preserve or migrate these development
intermediates, and this change cannot recall bytes already disclosed.

The Account encryption transition carries every retained body and private
revision envelope through the same signed Artifact migration item, checking the
complete revision set and source bytes before replacing the head, independent
keys, recipient wraps and history atomically.
Older documents with no history supply an empty revision set. History is never
silently discarded or interpreted under the target mode without conversion.
The key-holding migration opens raw header metadata, not the Artifact viewer's
display-normalized header. Crypto conversion preserves arbitrary metadata except
the obsolete public Workflow saver field;
strictly admitted Workflow headers advance their embedded revision with the
physical head versions. Display defaults are not persisted by this migration.

The development Settings transition drains the Account-owned
`GET /v1/account/encryption/artifacts` inventory, rather than treating an ordinary
Artifact list page as the complete census. Its pages include raw head content and
every retained body, including archives linked to inactive retained Plugin UI and
Package Asset releases. Availability qualifies those rows against the exact
immutable release link and archive descriptor; the keyholding client verifies
opaque archive content after opening it. This transition-only reader does not
make protected archives visible through ordinary Artifact APIs or reactivate
hosting. The captured Home/Account producer rejects changed authority, mixed-mode
content and non-advancing pages. Blob preparation and the final complete-set,
version and source-byte checks remain with the existing signed Artifact migration
owner; paging is not a new inventory ceiling or a second commit authority.

Development document sharing uses `artifactAccessService.ts` as the common
HTTP, socket, write and audience authority. Direct Account, Team and Group grants
resolve against current membership; owners and admin grantees change grants,
while only the owner may assign admin. Other grantees may inspect them.
Grant mutations report the caller's resulting access. A committed self-revocation
that removes all access succeeds with `access: null` and an empty `grants` roster;
subsequent reads remain unauthorized. This mutation response is final; opening
the document and preparing recipient keys require remaining access. Grant-list
responses still require live access. This is an in-place development-only grant contract; the 0.2
predecessor has no document grant endpoint.
Shared documents retain the owner's Account encryption mode
and plain at-rest storage path. Grantee changes use content-free AccountChange
wakes and a fresh authorized read, not the owner's legacy Artifact payload event.

Plain documents require no client data key or recipient envelopes. E2EE documents
stay opaque on the server: a current key-holding client seals the same document
data key to each eligible recipient's verified content key. The recipient census
binds preparation to the caller's opened envelope; the separate envelope commit
rechecks the document key, live access and canonical
`content-public-key-sha256:<hex>` fingerprint. Reads project only that caller's
current envelope, never the owner's envelope to a grantee. Missing or rotated
recipient keys leave content unavailable, and the existing document encryption
transition invalidates old recipient envelopes. The development UI and CLI use
the same Artifact access Action owner and workflow, role and Launch Profile kind
adapters. The UI's captured Account context supplies the grant HTTP transport;
its Artifact sync opener runs recipient preparation on encrypted grant-aware
opens and after grant list/set/remove. Plain documents do no recipient-key work.
An exact read of a granted encrypted Artifact by a Plain Account returns
`recipient_key_unavailable` with reason `plain_account` when content cannot be
opened. Home classifies this from the persisted recipient Account mode after
grant admission. A Plain Account can read a granted Plain Artifact without
client key material.
A signed Session's grant set or remove carries the requesting Account through
the Artifact read, grant write and recipient-key preparation. Home checks the
requester's Artifact grant-management access and, for a Deployment Link, the
requester's current Environment management access.
A member who joins a granted Team or Group later gets their envelope from the
owner's app on the Team-change wake and reconnect that also repair Team labels,
Saved Secrets and Tasks, through the same owed loop
(`prepareOwedResourceRecipientKeysV1`). The app asks the owner-only owed census
(`GET /v1/artifacts/access/recipients/owed`). The server considers owned Artifacts
with direct grants and Deployment content that can inherit Project Source readers.
Source readers admitted as Accounts or Team members can open the full Deployment receipt history.
Group Guests can open receipts for a Link whose Artifact grants them access and for its successors after a relink or Move.
These Source scopes include receipts created before the grant. A Group share on an Environment Artifact also grants direct access to receipt Artifacts published for all of its Links.
A receipt outside the Guest’s scope returns 404. Revoking a Link grant ends inherited access on the next request and the next repair wake. Previously delivered keys cannot be retracted.
Home reads one candidate page per request and returns the continuation cursor
even when the page owes no envelopes. Each item is the owner census narrowed to
the recipients still owed envelopes, using live membership, Source attachment
and custody, and the stored envelope rows. The owner's app follows the cursor
and seals and fence-commits only the keys from returned censuses. A Plain Account
skips this repair. Until the owner's app is online, the member sees the Artifact
as locked.
The 0.3 development startup selected-detail batch returns exact authorized
content and the recipient census under one read-only capture. Its opener shares
the exact-read key-preparation owner: a changed caller envelope still fails
before detail publication, and any prepared keys still use the canonical fenced
commit. Header-only inventory reads and unopened document bodies retain their
existing lazy behavior; Plain batch results require no recipient census or
client encryption material.
The development Account-transition builder reads the recipient census through
its captured Home/Account request and wraps the replacement Artifact key even
for recipients whose old envelopes were current. The signed migration item
carries the required source owner-key token (the explicit plain marker for a plain
source) and required prepared subset, which may be empty. Under the existing
Account transition fence, the Artifact migration owner checks that token and
content revisions, replaces ciphertext and key, deletes old recipient envelopes,
and uses the same commit owner to insert only recipients with live access and
matching verified content-key fingerprints. Unprepared or changed recipients
remain locked until a later key-holder pass. Plain targets carry an explicit empty
recipient-envelope list. This is an in-place 0.3 development contract: requests
omitting either field are rejected, and the 0.2 transition had no Artifact directive.

Plugin Account-hosted UI and Package Asset archives use this same mode-aware
Artifact envelope, not a separate encryption format. The client requires explicit
Account hosting consent before publishing bytes; install and trust are not
consent. Package Asset publication seals the verified archive through
`activePluginAccountHostedArtifactRead.ts`, and its protected reader opens it
through `activePluginAccountPackageAssetRead.ts`. Release links and integrity
descriptors remain server-visible metadata in both modes. Availability owns the
qualified release link: disable-and-remove atomically removes the link and its
Artifact, while disabling hosting alone prevents later publication.
Current plain archive publication, immutable-slot rejoin and qualified reads do
not require an older component's stored-content declaration. The same Account
mode, access, hosting-consent and archive-integrity owners still admit them;
removing a component-version guard does not bypass those checks.

The release link keeps the contribution selection and generated `artifactId`
separate from the Account storage carrier's `accountArtifactId`. Byte providers
(daemon, packaged app, or Account hosting) are interchangeable sources for the
selected digest; none can admit a release or renderer. Clients verify the selected
digest before adoption, and persistent physical bytes are partitioned by server and
Account rather than by projection generation or app/runtime compatibility metadata.

In 0.3 development source, an E2EE web plugin frame reads its selected hosted UI
archive through `activePluginAccountHostedArtifactRead.ts`, opening the existing
encrypted envelope on the client before digest-qualified adoption. No decrypted
archive is sent to the server frame endpoint. The initial guest document receives
verified files and public mount bootstrap facts, never client keys or host
credentials. Those files enter the existing opaque HTML bundle frame under its
generated-only nonce profile intersected with its no-network CSP URL ceiling;
this permits sandbox-local runtime code creation through readable nonces and
`data:` modules, unlike the stricter plain server frame's `script-src 'self'`.
This accepted difference adds no frame, network or host-storage escape, and Host
API access remains limited to the plugin's own grants (see
[the plugin-frame security contract](plugin-platform.md)).
Account retirement, release withdrawal and disable
pushes revoke the same selected lease and remove the document. Plain Accounts
retain server-issued browser frames and require no client data-encryption key.
This adds neither another archive/encryption format nor a public share, and does
not broaden the general caller-authored HTML CSP.

### Access keys

For shared-Machine Workflows in unreleased 0.3, background execution retains the
starting Account's Settings and saved-secret operation context. Connected-service
materialization borrows that admitted Workflow's requester bootstrap only when
its Run, process generation, Home, Machine, installation and attribution match.
Capability preflight carries the same in-process Workflow Run identity.
It cannot substitute the custodian's credential, and an ordinary detached Run
cannot borrow another Account's Workflow custody. The runner-identity and
requester-context owners are `daemon/connectedServices/runs/runnerIdentity.ts`
and `requesterAccountContext.ts` under CLI source. This permits the requester's
own selected Agent credential on the admitted installation; it grants neither
new admission authority nor server read access to another person's private Runs.

A direct start on another Account's Machine requires the requester's confirmation
before Home mints the relayed authorization. Home binds the confirmation to the
Run ID and checks the Machine's custodian and the requester's effective access
class against the confirmation. For plain Accounts, Home also compares the
normalized start input against the confirmation. For E2EE Accounts, Home uses
the Run ID for the input binding and cannot compare the encrypted start input.
The receiver can still require its own review. Home rechecks the custodian and
class at admission, and the Run claim receipt prevents reuse even after deletion.
A direct start has no time limit of its own. A Restricted grant withholds the
requester's Account credentials.

- `AccessKey.data` is treated as an **opaque encrypted string**.
- The server does not decode it or inspect its contents.

The 0.3 development schema binds an AccessKey to the exact requester
`(accountId, machineId, sessionId)` tuple. Its Machine foreign key references
`Machine.id`, not the Machine custodian's Account: Session ownership and Machine
custody are separate. The schema transition preserves existing key bytes and
versions. This structural preparation does not admit foreign requesters by
itself; grant admission and a verified requester runtime channel must authorize
that flow before it can create or use a tuple.

Requester bootstrap remains development work. Its ordinary owner metadata is
sealed with the requester Account's crypto material, separately from the Session
DEK. Ordinary startup/model updates can change that owner projection; retaining
an unchanged owner envelope therefore does not make a Session-only key sufficient
for the full runtime. The selected documented D3 path prepares the ordinary
requester's credential in per-Session private custody, with truthful Account-wide
sign-in and OS-visibility disclosure before launch. It is not Session-scoped auth,
a failure-triggered credential upgrade, or permission to use the custodian's
sign-in. Plain Accounts remain token-only and never acquire fabricated E2EE keys.
This selection alone establishes neither reachable shared launch nor cleanup.

Browser-created Sessions in unreleased 0.3 retain the same installation-sealed
requester bootstrap on their admitted onboarding Pending record. The server
stores only the sealed box, excludes it from ordinary Session and Pending
projections, and exposes it only to the receipt's authenticated Machine
installation while that Pending row is queued and undelivered. Reconnect discovery uses
that existing Session–Machine binding, so the browser can close before the
daemon starts. The existing requester custody owner opens the box, verifies the
bound Session and requester admission, and persists its ordinary protected local
custody before acknowledging consumption. Consumption or Pending termination
clears the server copy; local custody keeps its existing lifetime. An unreadable
or conflicting local custody record cannot fall back to the capsule or the
installed owner's sign-in. Plain requesters carry their token without E2EE keys.

In unreleased 0.3 development, shared-Machine Workflows reuse this ordinary
requester context. A Machine `use` grant admits Workflows and schedules through
the same Machine access owner as requester Sessions. The requester's client seals
it to the selected installation. Trigger authoring delivers the sealed message with
`daemon.workflowRequesterCustody.v1`, carrying `scope: 'workflow_trigger'`,
the trigger id and its Automation id. Direct one-occurrence starts retain custody
under the Run id. The existing requester credential owner uses the same local at-rest handling as
Session custody. The full-sign-in disclosure states that trigger custody stays
on this Machine while the trigger exists. A direct Run retires at terminal;
disable/delete retires trigger custody after its admitted Runs finish. A
definite admission refusal retires newly introduced custody; an unknown reply
does not pretend admission failed.

An owner starting on their own Machine keeps the existing daemon credentials;
no requester context delivery is required. Ordinary Run Account operations keep
their existing Account authorization, including Start's lookup and encrypted
recipient census before a Run exists. The canonical storage operation classifier
applies the admitted-installation requirement only to execution. Signed Actions
still require their existing purpose and target authorization. The admitted
installation is execution authority, not a new human read grant.

The Automation association stays inside the sealed message and protected local
custody record. Existing guest Account-change and reconnect observation reads
the exact Automation inventory to retire deleted or disabled triggers after
admitted Runs drain. A new trigger's custody stays pending locally until its
enabled binding appears in that inventory. A read before publication preserves
the same protected requester context. The author still cleans up a confirmed
save refusal.

Each direct start and occurrence uses the existing Machine admission owner as
the requester. The accepted Run assignment retains its admitted installation.
Only that installation's daemon receives the content-free wake/cancel hint.
The verified Machine connection owner replays the same hint for active admitted
assignments on connect, including when a daemon reset has lost all requester
custody. Heartbeats do not repeat this inventory read. A missing context can
only fail that installation's admitted Run through the existing content-free
refusal; it grants no read, claim or execution authority. Existing terminal
outcomes remain unchanged, and unfinished child custody remains pending.
The daemon selects the custodied requester credential before claiming, so Run
ownership, accepted-snapshot Account binding and Account-recipient envelopes
remain unchanged. Executor storage calls bind the installed proof to that
assignment and the requester's active Run; they do not re-evaluate the human
grant per step. Session steps reuse ordinary requester bootstrap and the exact
Session–Machine access-key binding. Revocation refuses the next admission;
already-admitted Runs may finish.

Missing local custody is a visible, recoverable refusal:
`requester_custody_unavailable`. The same installed proof may settle only a Run
admitted to that installation into that terminal refusal. This power discloses
no Run content and grants neither claim nor execution authority. The person
re-saves the schedule, or starts again, on this Machine; no retry loop is added.
Machine custody never makes the custodian an API reader or key recipient for
the requester's private Runs, nor gives the requester access to the custodian's
private Runs. Guest Agent steps must select the guest's own Connected Account
credentials. A custodian-owned profile or native login is refused rather than
borrowed; a missing selected profile preserves the typed
`connected_service_auth_group_authority_active_profile_missing` cause and asks
the person to select a profile in their own Account and update the Workflow.
As with Session custody, people with local terminal or agent access can inspect
credentials deliberately delivered there.

Admitted requester Account effects use host-local ports on the existing
`ExternalActionExecutionAuthorizationV1` carrier: the requester's Project-row
cipher, qualified Artifact reader, captured-Home HTTP signer and fresh custody
checks. These ports are non-enumerable and are not part of its strict wire
schema, approvals or serialized outputs. They do not expose the custodian's
bearer or turn Machine access into private Session access. An original Session
Action additionally carries its installed source's Home-authenticated origin;
the receiving host retains that caller's permission ceiling and automation
authority rather than treating the ordinary Account credential as a present
user. Current source publisher, Session tuple, installation and grant checks
remain at their existing owners. This is development integration, not a claim
that every requester lifecycle or a loaded cross-account journey is verified.

Ordinary Action-driven Session creation reuses that admitted requester's full
encryption-currentness fact through a host-private input. If no admitted fact is
present, its existing signed requester reader supplies the observation; birth
and creation-key rejoin consume the same result. Plain requesters remain
token-only even on an encrypted custodian's Machine. The existing private-effect
authority owner refuses `template.instantiate` and `session.spawn_new` with
`requester_account_material_unavailable` when the admitted requester is E2EE and
the executor still holds another Account's credentials. A readable template
source supplies no requester encryption custody. Prepared requester executors
and ordinary own-Account E2EE creation retain their existing custody path.

In 0.3 development, a host process shares one encryption-currentness
observation across live requester custody and its authenticated Machine connection
for each exact Account and Home. The portable sync-client observation is the
single fact owner; CLI/UI wrappers translate transport and Settings/Follow events,
not a second settled mode cache. Each admission owner confirms the
credential's Account with the authenticated profile read before registering
that observation. The existing authenticated
`update-account` publication carries the committed mode and key fingerprints;
the HTTP currentness route uses the same server projector. A subscription or
reconnection reads that fact once, and a known connected observation avoids
recurring encryption reads. Disconnect, explicit withdrawal and a malformed
matching publication make the fact unknown and refuse existing private
decisions. A subsequent admission can re-read unknown state. Unrelated profile
updates and other Accounts do not change the observation. The last custody
holder releases the channel when its invocation, Session runtime or Machine client retires.
When the channel cannot be constructed, the existing fresh HTTP path remains.
Descriptive Account storage and daemon memory, connected-account, Project-row
and Machine-key readers can consume that encryption identity while a holder exists;
their content, credential, signed-request and native-effect admission remain
independent. Exact Account-cursor witnesses use fresh HTTP. The UI can scan
Settings history using the connected encryption witness and the independently
observed Settings head. A gap or unknown head requires a fresh read. History
rewrites confirm mode, key fingerprints, write format and Settings version
against fresh Account currentness before sealing. The existing CAS checks mode,
key fingerprints, Settings version, recorded content and transfer revision. An
encrypted replacement keeps its recorded storage mode and uses the admitted
Account write format. The Home checks that format under the Account write fence. A subscribed unknown/disconnected fact
refuses identity reads; it does not consult a settled mode TTL. Final private
disclosure and sealing phases retain fresh authority. Scopes without a holder
retain fresh HTTP. Workflow Trigger reads can open their saved content using the
captured Action Home's connected witness after the Action carrier is admitted.
The host still takes a fresh currentness witness before disclosing each result.
Workflow Definition lists summarize structural Automation trigger facts without
opening private Automation display labels.
Workflow Run display opens content using the same read owner and validates the
key fingerprint before opening sealed content. Overlapping HTTP fallback reads
with the same captured Home transport, credential scope and mode revision share
pending work. Each reader can cancel independently, and the last departure
cancels the request. An exact authority read starts a fresh request. Saved Secret
material reads use the same owner for their post-read mode check.
The Machine client registers only after its authenticated Profile matches the
credential subject; an initial missing currentness route releases its holder and
leaves the existing readers usable with older Homes. Transient initial failures
stay unknown and recover at the observation's next read or reconnect. This is a
development source contract, not evidence of a loaded daemon's idle traffic.

Requester Session custody distinguishes a rejected authorization from unavailable
Home evidence. Transient HTTP or transport failures during fresh Profile, Session
or Machine verification refuse the operation with
`project_requester_home_unavailable`; they do not retire the captured Saved Secret
snapshot. A subsequent operation must verify current authority again before using
that snapshot. An explicit denial or changed Account, Session or installation
still retires the captured material. The Machine verifier's existing boolean/null
adapters remain fail closed; requester custody uses its error-preserving reader.
Workspace Sync source and target custody make the same distinction. An
unavailable exact-credential Account observation preserves the private recovery
record without admitting execution; definite Machine access withdrawal still
retires it. Another valid credential's observation does not prove withdrawal.
Cold binding consumes its own fresh HTTP identity when it has no registered
holder. When it borrows a live observation, the observation owner keeps that
exact credential reference and identity current through the binding's other
reads; a surviving peer cannot extend a retired borrower's lifetime.
This is a development-source contract, not loaded-runtime certification.
Signed-root, Session, grant and installation checks remain at their existing
admission and effect owners; observing encryption currentness does not replace
those checks.

In development managed Machine preparation, bootstrap material and native
credential headers are acquired once for the admitted invocation. The file
materializer admits acquisition under its existing owner lock before writing
private bytes. Subsequent local steps preserve cancellation and private-material
cleanup without rechecking the same remote admission; a later invocation must
acquire authority again. Managed finite wake likewise admits the original
requester, signed root and exact guest once, then carries that admission through
local preparation. Every actual destination server request still authorizes its
own operation. These are source contracts, not loaded-runtime certification.

Installed external Action admission preserves the same typed unavailable-Home
failure for a retryable Account read. Its existing pre-open transport reports
`target_unavailable` before opening protected input or running an effect.
Authentication and envelope refusals retain their existing fail-closed results.
This applies to plain and E2EE Accounts without changing their envelope or key
requirements.

Requester identity reads consume the Account self-profile projection through
the existing profile HTTP owner. Unrelated connected-account catalogs and pool
policies do not participate in identity admission. The requester identity must
still match, and persisted Account-mode, encryption-currentness and material
checks remain at their existing owners. A profile parse failure reports
`internal_error` with a sanitized `requester.profile` Action failure cause before
protected input is opened. A validated HTTP 426 upgrade requirement retains its
`client-upgrade-required` cause; neither refusal is evidence of a ciphertext
failure or permission to reinterpret encrypted content as plain.

Installed Action custody separates its local installation and observed
encryption checks from fresh Home identity and signed-root verification. After admission, private
HTTP preparation consumes that same custody; Home still verifies each signed
request's exact effect, principal/grant and epoch at the destination. This does
not cache a Home authorization. Preparation retains the admitted exact Home
binding; fresh effect verification rechecks its live identity. The installed finite runtime carries the
admitted context through local preparation and explicitly revalidates Machine
and original-root authorization before worker-copy admission and native setup,
Script or Exec effects. A pushed mode/key change, disconnect or retired custody
refuses local preparation, including after an awaited native-tool probe; a
revoked root refuses the final native admission. Session bootstrap and the
distinct SOURCE/controller preparation proof retain their existing checks.

In 0.3 development, deployment health, drift and log reads carry a closed
`deploymentReadAdmission` projection in the existing Action envelope and signed
binding. It contains only the Action, Environment, receipt, target-link, Machine
and installation ids, plus drift revision or log kind. The binding remains the
sole Home authority; service names and full native operands stay inside the
Account-mode input envelope. The client opener and installed receiver compare
the projection with decoded input before acceptance. Each signed read or exact
root relay rechecks current Source authority and the selected stored references;
Artifact reads are limited to references derived from those records. Health and
drift require the active runtime receipt and installation. Historical log reads
retain the selected receipt after a builder change or Environment tombstone;
the native log owner must still prove captured placement and occurrence and
apply redaction before native I/O or disclosure. This binding is not evidence of
native health, drift or log availability.

Semantic database Actions in 0.3 development use that same signed read admission
for deployment credential custody. Its `databaseTarget` is the canonical
structural selection: Home, Project Source, Environment, target link and either
the native receipt/service/database or managed contribution/project/branch/database.
SQL and parameter values remain inside the Account-mode Action input. The opener
compares the selection with decoded input; Home admits Source access and the
executing installation once. Later signed reads and credential acquisition spend
that finite scope without rechecking requester membership. Native acquisition
must name the selected receipt and service; managed acquisition must name the
selected data link and its controller. Existing custody owners select the stored
content and grants. This projection adds no independent database permission or
Environment revision requirement.

In 0.3 development, the database connection Resource carries its semantic
describe input in the protected `resourceContinuation`. The surface launch
input must equal that original describe input. For an Environment, Home
checks the current Link and installation when a page opens a watch, including
for a Link-only Guest. The receiver binds the admitted target to the daemon's
current plugin occurrence. Pages for the same requester Account and exact
Environment database share one producer and receive matching own-write
invalidations through their existing subscriptions. The producer uses the
requester's admitted custody for deployment and secret access. Closing the
last subscription releases the producer and its connection.

The 0.3 development Publish and Prepare Actions use a separate closed
`deploymentPreparationAdmission` on that same envelope and binding. It projects
only the reviewed Source revision, optional existing Environment reference
(and Publish revision), Publish candidate Artifact reference and CAS, or Prepare
workspace-reference key. Repository identity, Compose content and workspace
paths remain in the Account-mode input; the signed binding alone supplies Home.
The opener and installed receiver compare these references with decoded input.
Home rechecks current Source access and captured revisions for the exact signed
preparation reads and root relay. This purpose permits only selected Source and
Environment reads, Publish's exact candidate and existing admitted Machine
inventory, Prepare's exact workspace row, and their Account codec reads. It
does not grant Source or Artifact mutation, a private census, native I/O or Run
storage authority; subsequent effects retain their own approved operation owner.

In 0.3 development source, `machines.setup.apply` uses this carrier to admit
every selected native Machine before the combined Run starts. Its `setup` arm
also projects reviewed app references: each exact Environment and runtime-link
revision, prepared candidate Artifact reference and CAS. Setup Plan carries
only its reviewed app references. Home checks requester Manage access once at
root admission. The receiver compares the projection with opened input; Compose
content stays in the Account-mode envelope. Preparation reads grant no
deployment mutation or Run storage authority.

Ordinary public development setup Apply requests, including Docker-only plans
without app children, retain their requester Account custody. An installed
Workflow's admitted finite Setup leaf instead carries a fresh invocation codec sealed to the selected receiver's
installation key, without the requester Account bearer or key. The publisher
signs the Workflow origin; Home binds the child to a Machine in the parent's
admitted target set and its current installation. Every child preparation operand
must be present in the signed parent scope; minting retains that narrowed scope
without evaluating requester grants again. Both paths preserve the signed
parent identity rather than substituting the publisher's credential kind.

The same installation-key encrypted requester box can carry a closed private
invocation for UI Account-machine Actions: caller provenance and permission/input
ceilings are retained independently of the credential. This is not a public
authority field or a new encryption mode. Missing required provenance fails
closed. Installed RPC signatures authenticate the exact encrypted box, not just
its root and purpose. Account and API-token root issuers capture the persisted
Account mode; neither infers it from keys. A verified API-token root can admit
finite Session effects with its own captured grant without creating Account
credential custody; see [the canonical Action admission owner](actions.md#canonical-owners).

Finite worker, reviewed Service Start and Service Move Sync preparation reuse that same box with a closed
`workspace_sync_prepare` purpose. It binds the exact controller installation and
source/target ref request while preserving the original Action root.
The shared Project preparation classification includes Script, Compute, Service
Start and Move; approval replay retains the original signed input for each.
Only the verified installed sender reseals its admitted requester custody to the
Home-proved controller. The receiving private owner requires the verified SOURCE
request to remain current; it cannot fall back to the controller's credentials.
Service Start also checks the source declaration and selected destination against
the original input before copying; native review still rejects changed effects.
Plain Accounts stay keyless, and protected original inputs are opened with the
requester's existing Account material. These are unreleased 0.3 contracts.

Move's exact incumbent snapshot/Stop and selected-destination status/Start reuse
the signed SOURCE packet and original envelope on the existing RPC carrier.
The root's target and installation stay unchanged. Its private `machine_rpc`
purpose binds the receiving Machine/installation together with the method and
input digest. The closed reviewed-child owner also admits the existing
second-opinion model-spawn child and a Section archive's exact member
`session.stop` child; this is not general cross-Machine execution authority.
The receiver rechecks the retained SOURCE proof and current requester access at Home, opens
the original input with requester material, and compares the exact child before
effects. Move additionally checks its current linked refs. A changed service,
Machine, effect or revoked grant cannot reuse that proof. Private native-preparation HTTP ports expose only
the original requester's required Project/metadata reads while that proof remains
current; they neither lend the custodian's credentials nor mint a new grant.
For Section archive, the unchanged root retains its captured member selection;
the signed child names that exact Session, and Home rechecks its Account and
destination-Machine relationship. Its recipient's read port permits only
encryption/currentness and exact-member detail observations. Ordinary Stop
policy and native admission still apply, followed by the ordinary archive
writer; no bulk writer or borrowed approval is introduced.
Account and paired-terminal requester custody retain their original provenance
and authority across the child carrier.
Plain Accounts remain keyless. This admission extension is development-only and
does not establish loaded-runtime or released verification for these flows.

These seals carry the requester’s Account-wide sign-in to the admitted
Machine installation. Home vouches for the receiving key. The 2026-11-23
owner rule allows the use of an admitted Machine held by another person without
a separate confirmation for sign-in delivery. The first-use notice called for
by that rule still needs verification across callers. Existing target, action
and Account custody checks continue to govern admission. The Machine’s
custodian can inspect sign-in material delivered there.

The installed terminal runtime consumes these same admitted original requester
ports for an accepted Project standalone shell and an exact own local Session
workspace. Current Machine Use and requester custody remain required for each
operation and reconnect; guessed or foreign terminal ids refuse. A read of a
terminal on another person's Machine is admitted once per terminal session:
its signed root binds the Account, Machine installation and terminal id instead
of one page. For each later page Home checks that root's signature and binding,
the request's own Account credential and token epoch, and runs one current
Machine access lookup (current grants, the same custodian and installation, and
the current role). It runs no new admission or mint, and a removed or narrowed
grant takes effect at the next page. A V2 read that opts into a session carries
the terminal id as a plaintext operand (`terminalId`, an opaque per-PTY id),
which receivers check against the sealed input. No app sender opts in until the
Machine-side continuation that consumes the root lands; envelopes without the
operand stay ordinary per-request reads that cannot bind or use a session root.
Writes keep per-request admission, and the
Machine refuses a session root for finite output, which then falls back to it.
This creates
neither an Agent nor a borrowed custodian credential. The original-caller refusal
at the signed finite Project-script ingress remains unchanged.

Cold delivery uses the nonsecret exact placement on the existing Session row,
committed by its admitted runtime publisher. This fact contains only Home,
requester Account, Session, Machine and installation identifiers; it contains no
key, bearer, prompt, title or native conversation content. Publisher close retains
it, and an admitted publisher move replaces it. Pending input and Workflow origin
delivery recheck the exact tuple and current Machine access before using it.
AccessKeys and encrypted metadata never choose cold placement, and a retired
placement cannot redirect delivery to another Machine or installation.

Development work-summary attribution also contains only the admitted Home,
Account, Machine and installation identifiers. Execution Run budget custody and
its existing markers/private lifecycle and terminal-delivery records retain that
tuple; Automation claim and Workflow coordinator custody retain their host's
admission. It is an observation fact, not a credential, Session disclosure grant,
execution authorization or replacement placement owner. Current public Run
projections and Agent launch options exclude the host-local field. Authored Run
requests cannot select it, and missing legacy attribution remains unknown.
Session-owned Run admission takes this fact from the same decoded protected
child credential object, paired with its exact Session, Home and token Account.
An ordinary daemon-launched Session can use its accepted marker only after the
current process generation and command hash match. Metadata and public Run
input never fill a missing or mismatched tuple; the private in-process Action
context can carry an already admitted Workflow tuple without serializing it.

### Key-value store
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
reserved null tombstones are not resealed. The legacy empty-only mode update
also refuses nonempty rule state. The UI captures the same Home/Account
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

## On-wire formats (mode-aware fields)

```mermaid
graph LR
    subgraph "Wire Format"
        JSON[JSON payload]
        B64["base64 strings<br/>(encrypted or encoded domain bytes)"]
        PlainEnvelope["plain envelopes<br/>{t:'plain',v}"]
        Plain["structural values<br/>(ids, versions, timestamps)"]
    end

    JSON --> B64
    JSON --> PlainEnvelope
    JSON --> Plain
```

Below are representative shapes. Exact domain routes may encode a plain envelope as
JSON or as base64-wrapped canonical JSON. A base64 string is an encoding, not proof
that the value is encrypted.

### Session creation
```http
POST /v1/sessions
```
```json
{
  "tag": "<string>",
  "encryptionMode": "e2ee | plain",
  "metadata": "<mode-compatible encoded value>",
  "agentState": "<mode-compatible encoded value or null>",
  "dataEncryptionKey": "<base64 data key bundle for e2ee; null for plain>"
}
```

### Session message (client -> server)
```
Socket emit: "message"
```
```json
{
  "sid": "<session id>",
  "message": { "t": "encrypted", "c": "<base64 encrypted>" }
}
```

For a plain Session, `message` is `{ "t": "plain", "v": <json> }`.

### Session message (server -> client)
```
update.body.t = "new-message"
```
```json
{
  "t": "encrypted",
  "c": "<base64 encrypted>"
}
```

or:

```json
{
  "t": "plain",
  "v": "<json>"
}
```

### Session metadata update (WebSocket)
```
Socket emit: "update-metadata"
```
```json
{
  "sid": "<session id>",
  "metadata": "<mode-compatible encoded value>",
  "expectedVersion": 3
}
```

### Machine update (WebSocket)
```
Socket emit: "machine-update-state"
```
```json
{
  "machineId": "<machine id>",
  "daemonState": "<base64 encrypted or base64 plain envelope>",
  "expectedVersion": 2
}
```

### Artifact create/update (HTTP)
```http
POST /v1/artifacts
```
```json
{
  "id": "<uuid>",
  "header": "<base64 encrypted or base64 plain envelope>",
  "body": "<base64 encrypted or base64 plain envelope>",
  "dataEncryptionKey": "<base64 data key bundle or canonical plain marker>"
}
```

### KV mutate (HTTP)
```http
POST /v1/kv
```
```json
{
  "mutations": [
    { "key": "todo.index", "value": "<base64 domain-owned envelope bytes>", "version": 2 },
    { "key": "prefs.legacy", "value": null, "version": 5 }
  ]
}
```

The development UI's `sync/encryption/accountStorageContext.ts` owns the shared
Account mode and content-key fingerprint admission for JSON KV readers and writers.
Todo operations delegate to that owner and preserve their Todo-specific typed
failures. `sync/ops/account/accountKvJsonTransport.ts` supplies opaque JSON reads and
per-key CAS writes through the caller's captured Home/Account request and lifetime;
workspace record parsing and reconciliation remain with the workspace owner.
Once the captured request delivers a successful CAS result, the JSON transport
preserves its key/version receipt even if the Account retires during settlement.
Retired reads and conflict records, including tombstones, remain unavailable;
the underlying request still enforces its own Home/Account admission.
It rejects mismatched envelopes before disclosure, missing or mismatched E2EE
material before KV access, and unreadable ciphertext rather than treating it as an
absent record. Plain Accounts need no Account cipher. Existing ciphertext-only
E2EE values remain accepted alongside explicit encrypted envelopes.
The mounted cipher and its `Sync.getCredentials()` binding are captured together
before the currentness read. E2EE access requires the canonical credential-scope
key to match the caller; publishing new authentication before Sync adopts its
cipher cannot reuse the previous Account's material.

KV deletion keeps a versioned tombstone. The single-key GET deliberately reports
it as not found, while a CAS conflict returns its retained version and a raw null
value. This raw tombstone is distinct from decoding an explicit plain JSON-null
envelope; the JSON transport marks only raw CAS nulls with `tombstone: true`.
Callers must preserve that distinction when reconciling records.
Socket KV changes pass through `sync/engine/socket/kvUpdateDispatcher.ts`, which
routes todo changes and notifies prefix subscribers under their captured Account
lifetime. This describes development source behavior, not release certification.

The CLI's `api/client/accountKvJsonTransport.ts` supplies the same opaque JSON
read/CAS boundary for internal Task and SCM reviewed-mark Actions at their captured Home. It admits persisted
Account mode and the canonical content-key fingerprint before opening or writing
KV bytes, delegates cipher selection to the Protocol owner,
and preserves tombstone versions. Domain parsing and conflict rebase remain in
the shared Protocol domain ports.

## Client-side content types

These are representative structures before mode-specific encoding. E2EE branches
encrypt them; plain branches place them in the domain's strict plain envelope. They
are defined in `apps/cli/src/api/types.ts` and the corresponding Protocol domain
schemas.

### Session message content

The logical SessionMessage content on the wire is always explicitly wrapped. Its
physical ciphertext storage uses `contentBytes` as described above. For an E2EE Session:
```json
{ "t": "encrypted", "c": "<base64 encrypted>" }
```

For a plain Session:
```json
{ "t": "plain", "v": { "role": "user", "content": { "type": "text", "text": "..." } } }
```

### Message payload before mode-specific encoding

**User message**
```json
{
  "role": "user",
  "content": { "type": "text", "text": "..." },
  "localKey": "...",
  "meta": { }
}
```

**Agent message**
```json
{
  "role": "agent",
  "content": { "type": "output | codex | acp | event", "data": "..." },
  "meta": { }
}
```

### Metadata
```json
{
  "path": "...",
  "host": "...",
  "homeDir": "...",
  "happyHomeDir": "...",
  "happyLibDir": "...",
  "happyToolsDir": "...",
  "version": "...",
  "name": "...",
  "os": "...",
  "summary": { "text": "...", "updatedAt": 123 },
  "machineId": "...",
  "claudeSessionId": "...",
  "tools": ["..."],
  "slashCommands": ["..."],
  "startedFromDaemon": true,
  "hostPid": 12345,
  "startedBy": "daemon | terminal",
  "lifecycleState": "running | archiveRequested | archived",
  "lifecycleStateSince": 123,
  "archivedBy": "...",
  "archiveReason": "...",
  "flavor": "..."
}
```

### Agent state
```json
{
  "controlledByUser": true,
  "requests": {
    "<id>": { "tool": "...", "arguments": {}, "createdAt": 123 }
  },
  "completedRequests": {
    "<id>": {
      "tool": "...",
      "arguments": {},
      "createdAt": 123,
      "completedAt": 123,
      "status": "canceled | denied | approved",
      "reason": "...",
      "mode": "default | acceptEdits | bypassPermissions | plan | read-only | safe-yolo | yolo",
      "decision": "approved | approved_for_session | denied | abort",
      "allowTools": ["..."]
    }
  }
}
```

### Machine metadata

An encrypted metadata compare-and-swap seals the complete snapshot. The
publication owner validates authored fields and carries untouched fields
forward from the admitted snapshot at the same revision. The connected daemon
and exact-target field writes use this rule. A reconnect can
publish its installation key even when a retained Setup source predates
explicit preset encryption mode. The Setup owner writes that mode on the next
Setup save using the saved preset's author-owned mode.

```json
{
  "host": "...",
  "platform": "...",
  "happyCliVersion": "...",
  "homeDir": "...",
  "happyHomeDir": "...",
  "happyLibDir": "..."
}
```

### Daemon state
```json
{
  "status": "running | shutting-down",
  "pid": 123,
  "httpPort": 123,
  "startedAt": 123,
  "shutdownRequestedAt": 123,
  "shutdownSource": "mobile-app | cli | os-signal | unknown"
}
```

## Content-open flow (client side)

```mermaid
flowchart TD
    Start([Receive stored content]) --> Parse[Parse domain envelope/marker]
    Parse --> Kind{Content kind}
    Kind --> |plain| Validate[Validate plain domain value]
    Kind --> |encrypted| Material{Real E2EE material available?}
    Material --> |No| Locked[Return locked / migration_required]
    Material --> |Yes| Variant{Encrypted representation}
    Variant --> |legacy| Legacy[Use legacy variant]
    Variant --> |dataKey| DataKey[Use dataKey variant]

    subgraph "Legacy Path"
        Legacy --> ExtractL[Extract nonce + ciphertext]
        ExtractL --> DecryptL[secretbox.open with shared key]
    end

    subgraph "DataKey Path"
        DataKey --> GetDEK[Decrypt dataEncryptionKey bundle]
        GetDEK --> ExtractD[Extract version + nonce + ciphertext + tag]
        ExtractD --> DecryptD[AES-GCM decrypt with DEK]
    end

    DecryptL --> Plain([Plaintext JSON])
    DecryptD --> Plain
    Validate --> Plain
```

- Parse the domain's strict representation before choosing a crypto path.
- Return a validated plain value directly for `{ t: "plain", v }`.
- Enter the Account or Session cipher only for the encrypted branch and only with real
  matching material.
- If material is absent or ciphertext cannot be opened, preserve the stored value and
  return a typed locked/migration-required result. Do not try the plain branch after a
  decryption failure.
- Pending-message projection distinguishes an unavailable Session reader from a
  completed decrypt failure. An unopened encrypted row carries a loading state;
  an unchanged, already opened row keeps its readable content during refresh.
  Only an attempted decrypt or malformed content produces the failure placeholder.
- In the UI, a captured Account authority (an exact-Home or Account-lifetime operation)
  carries a fresh Account owner with no Session readers. Anything that seals or opens one
  Session under it hydrates that Session's reader on demand from its published envelope
  (`resolveScopedSessionEncryption`). A Session with no openable reader fails with the
  typed `session_encryption_not_found` / `scoped_session_encryption_unavailable` error,
  never as a missing Session.

For a published `dataEncryptionKey` bundle, clients first open the envelope with the appropriate recipient material, then use the recovered data key for content. A failed envelope open never authorizes an Account-key fallback; the historical absent-envelope reader is owner-only and is described under [Recipient key delivery](#recipient-key-delivery-development).

## Embed key handoff (development)

Embedding is an unreleased 0.3 Developer Preview contract; source-level key checks
do not certify the composed browser flow. See [Embedded sessions](embed.md) for
the authority, browser-origin and host-backend trust boundaries.

The embed frame generates an in-memory X25519 keypair. For an E2EE Session, the
host backend's SDK opens the standalone Session DEK and seals it to the frame's
public key with the canonical 105-byte `EncryptedDataKeyEnvelopeV1`. A separate
sealed box carries only the bounded composer-options projection. The host page
transports opaque blobs without receiving the opened DEK or owner metadata during
the normal handoff.
Plain Sessions carry no key material. Missing or invalid E2EE material fails
closed and never becomes plaintext or an Account-key fallback.

The SDK verifies the opened Session key against its layout-1 shared metadata
before resealing it to the frame. Account-secret-keyed Sessions and layout-0
Sessions return `session_key_not_transferable`. An E2EE backend without content
access returns `encryption_credential_required`.

The signed-in key holder seals current Session keys within the parent grant’s
scope. Home stores an opaque envelope for the exact Session and Embed parent and
serves it to that parent on an admitted detail read. An in-scope Session
awaiting delivery returns `session_key_pending`. Older Embed keys can still open
supported retained Session envelopes.

Delivery requires the owner's proof. When the owner creates an Embed key or changes
its targets, the App or a computer holding the Account content root seals `embedSessionRecipientBinding`
(`embedSessionRecipientBindingV1.ts`): a digest of the Home, Account, Embed ID,
public key and targets, in a `self` envelope with its own purpose. The Home stores
it beside the key, returns it unchanged and refuses new targets without a new one
(`embed_session_binding_required`). Before the App's pass seals a key it checks the
binding and that the Session is in the proven targets. For a Machine target it reads
the Session's Machine ID from the owner metadata, which only the Account can seal.

An Embed without a binding is not listed and doesn't answer `session_key_pending`.
A binding from before a recovery-key replacement no longer counts, because the
replacement retires the root it was sealed with. Such an Embed keeps what it already received
and needs a new key for anything else; its settings page says so.

Both the credential-serving backend and active host-page code are trusted. The
backend holding the Embed’s encryption-capable parent credential (`hapc`) can open
compatible Session content within its grant. The opaque handoff avoids ordinary pass-through
disclosure, but the host supplies the recipient public key to the credential
endpoint. An authorized hostile host script can substitute its own key and open
the returned Session key and options. The handoff does not authenticate that key
as belonging to a Happier frame. Use a dedicated Account whose content the
dashboard backend and page code are trusted to access.
Revocation stops future credential access; it cannot erase keys or plaintext
already disclosed. An in-frame E2EE new-chat request returns
`session_key_not_transferable` before the SDK issues a child credential.

## Server-side at-rest sealing

```mermaid
graph LR
    subgraph "Server-readable values"
        GH[GitHub OAuth]
        Tokens[Connected-service credentials]
        Settings[Plain account settings]
        Artifacts[Plain sensitive artifacts]
    end

    subgraph "Server"
        Secret[HANDY_MASTER_SECRET for legacy data and tokens]
        Signing[Auth signing keyring]
        AuthTokens[Signed auth tokens]
        Storage[Storage sealing keyring]
        KeyTree[KeyTree]
        Legacy[Legacy KeyTree]
        Encrypt[Encrypt]
    end

    DB[(Postgres)]

    Storage --> KeyTree --> Encrypt
    Signing --> AuthTokens
    Secret --> Legacy --> Encrypt
    GH & Tokens & Settings & Artifacts --> Encrypt --> DB

    style GH fill:#fff3e0
    style Tokens fill:#fff3e0
    style Settings fill:#fff3e0
    style Artifacts fill:#fff3e0
```

The server encrypts certain OAuth/service tokens and may seal selected plain-account
settings, connected-service credentials, and Artifact content at rest. These values
use a server-only KeyTree derived from the active storage sealing key; they are not end-to-end
encrypted. New ciphertext carries its key ID. The server also reads legacy ciphertext
derived from `HANDY_MASTER_SECRET` and ciphertext from listed previous storage keys.
An unknown key ID fails closed. Light Homes keep the keyring with their local data
and include it in server-state backups. Other deployments set `HAPPIER_SERVER_STORAGE_KEYRING`
from their secret manager before enabling new writes; when unset, the server continues
to write the legacy format for compatibility. Set `HAPPIER_SERVER_AUTH_KEYRING`
separately for new signed tokens. Its active key ID signs new tokens and listed previous
keys verify them during rotation. Light Homes retain both independent keyrings in
server-state backups. The Account-token verifier accepts kid-less signatures by
default. Once clients have migrated to keyed tokens, an operator can retire that
verification path with `HAPPIER_SERVER_AUTH_RETIRE_LEGACY_TOKENS=1` and an auth
keyring. Keep `HANDY_MASTER_SECRET` for legacy rows and tokens that still need it
and for two stable derivations that remain in use after the keyring cutover:

- Account Directory issuer keys remain stable because linked Homes pin the
  issuer's public key and use it to verify subsequent logins.
- Native password prelogin decoys remain stable across signing-key changes so
  that a change in routing or salt cannot reveal which addresses are enrolled.

The server opens sealed values
for authorized application use and returns canonical
plain envelopes, never the internal `sealed_v1`/`server_sealed` wrapper.

Happier Cloud requires both keyrings in the deployment configuration before
the server starts. Use distinct secrets for auth signing and storage sealing,
including retained keys. Self-hosted Homes can continue to use legacy
master-secret protection and get a startup warning when either keyring is absent.

Paired and keyless sign-ins can upgrade an active bearer once through the Home's
refresh bootstrap route. Thereafter, the device stores a separate opaque refresh
credential and uses it to renew a 24-hour access token without a sign-in screen.
`AccountSignIn` stores only the credential digest, generation, recent retired
digests, and a sealed copy of the current credential for a 60-second lost-response
retry. The sealed copy uses the storage keyring and is cleared after the grace
window. Reusing a retired credential outside that window revokes the sign-in;
an unknown credential does not. A sign-in unused for one year must authenticate
again. Existing bearers remain accepted during the upgrade window. In the 0.3 client,
optional refresh bootstrap starts after the Home connection is applied. Rotating
a bearer for the same signed sign-in retains the connection and admitted Account
encryption scope. Sign-out and replacement sign-ins still retire that scope.
Devices that retain the recovery secret instead receive a 30-day access token and
silently re-sign the key challenge when renewal is due. An expired bearer can
identify only a still-active sign-in during that signed renewal, so removing
the sign-in prevents the device from renewing it in place.

In 0.3 development, Direct Team recipient material for plain Accounts uses the
same credential sealing setting and storage owner as Saved Secrets. The at-rest
key binds the material to its resource, recipient Account, and source member.
When sealing is enabled, the server migration deploy rewrites retained raw
plain envelopes before recording the migration as applied. The deploy needs
the Home's existing at-rest key when it finds legacy material. E2EE recipient
material continues to use the recipient's encrypted envelope.

`none` stores the canonical plain representation directly in the database.
`server_sealed` reduces exposure of database files and backups that do not also include
the matching storage keyring or legacy master secret. It does not protect against a
compromised live server or an operator/process that can access both data and keys.

Backups that may contain server-sealed values need the exact matching storage keyring
and `HANDY_MASTER_SECRET` for legacy rows. Light-flavor backups preserve
`server-storage-keyring.json` and `handy-master-secret.txt`. New ciphertext carries
the active storage key ID. The server has no supported sweep to re-seal retained
values or verify that a previous key is unused. Keep every previous storage key
in the keyring and preserve the original `HANDY_MASTER_SECRET` for legacy sealed
values and tokens. Removing a key makes values sealed with it unreadable.

### Private deployment broker recovery (0.3 development)

The private broker pilot uses a dedicated database and an isolated
`SERVER_ROLE=worker` deployment. Only that worker holds the X-Wing private seed.
The installed Account client seals Vercel tokens and hosted database logins to
the public key before sending anything to Home. Home relays the envelope and
signed requests using a submission token. The broker executes enrolled Vercel
inspections, deployments and rollbacks, as well as scheduled SQL and native
analytics Data Views.

#### Provision and enroll

1. Provision the broker database on the isolation host. Give the worker its own
   database login with access to the broker tables. Deny Home API and ordinary
   worker identities network and database access to this store and its backups.
   Set `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL` only on the broker worker.
2. Start the server binary with `SERVER_ROLE=worker` and
   `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_WORKER=1`. Set
   `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID`, `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID`,
   and `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE`. The file contains a
   canonical unpadded base64url encoding of a 32-byte random X-Wing seed. Mount
   it read-only for the broker service identity. Set
   `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PORT` for the worker's loopback listener.
   Terminate HTTPS on the isolation host and allow private network access to
   that HTTPS origin only for the broker submission services.
3. Set `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS` on the worker to the
   space-separated `homeId=token` entries. Use each Home's verified server
   identity and a distinct base64url token from 32 random bytes. Replace any
   existing bare tokens with Home-bound entries before updating the broker.
   Set `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN` and
   `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN` on the corresponding Home.
   Use the private HTTPS origin without a path. Rotate service tokens
   separately from the broker wrapping key and client Account signer.
4. Verify the Account recovery public key, tenant and Project owner with the
   operator channel. Run the same worker in one-shot mode by setting
   `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PIN_FILE` to a JSON file with `binding`,
   `target`, `accountRecoveryPublicKey`, the
   signed Account PQ `enrollment`, and the operator-selected `proofLifetimeMs`.
   The operator sends the package printed by this invocation to the installed
   Account client through the trusted channel. Use the same package and broker
   pin for the proof lifetime. The worker checks issuance and expiry against
   its clock, so keep the worker and enrolled client clocks synchronized.
   For a plaintext Account scheduling a Data View, verify the Account and
   the installed app’s public key through that same operator channel. Set
   `dataViewSigningPublicKey` in place of `accountRecoveryPublicKey` and
   `enrollment`. The app keeps the signing seed in OS-protected storage,
   scoped to the Home and Account. The key authorizes only the pinned Data
   View target. A replacement device needs a new operator enrollment.
5. Pin the exact Vercel Source, repository, provider project and Environment.
   For a SQL View, pin the qualified connection and verified saved query
   revision and content digest. For a native analytics View, set `binding.projectId`
   to the Project Source ID and `target.environmentId` to the exact Environment
   ID. `binding.accountId` identifies the Account that owns and arms the View.
   Configure `HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL` on the isolated worker for
   native analytics runs.
6. Issue a replacement Vercel token or database login with the access needed
   for the reviewed effect. Revoke the Home-readable credential at its
   provider and remove the old Saved Secret. Enter the replacement through the
   installed client's private enrollment. Keep old Home backups subject to
   the handling required for their historical credential access.

#### Move GitHub webhook verification to the private broker

Use the installed Account client to enroll a replacement GitHub signing
secret. The operator pins the Account signing key, route, endpoint and
endpoint revision. Select the private Broker credential on the webhook and
use the operator package from the trusted channel. Replace the old secret at
GitHub. The installed client seals the replacement before Home relays it.

Home forwards the signed request body for verification. The broker binds
verification to the enrolled endpoint revision and computes the delivery
identity from the signed body. Moving delivery to a different target keeps the
same credential binding. Rotate or withdraw it through the installed client.
After withdrawal, a live endpoint accepts a fresh operator package for its
current revision. If the endpoint is retired, withdraw the original binding so
the broker erases its remaining secret.

#### Enroll a Linux guest for repair

The 0.3 development pilot uses a dedicated Linux repair account. Pin the
Account signing key, Machine installation key, SSH host key, and repair key
through the broker operator channel. Deliver the signed enrollment pin to
the guest through the trusted operator channel. The guest checks the pin
before applying the reviewed machine setup. Replace any previous Home-owned
repair key on the guest when moving it to the broker.

Each repair request carries an Account signature for one maintenance
occurrence. The broker consumes that occurrence before dispatch. A live
daemon signs a challenge for its current process before it accepts the reboot.
An uncertain reply after dispatch leaves the occurrence consumed. The Linux
SSH path requires a trusted stopped-state proof for the guest's pinned system
service. SSH stays unavailable for user-mode daemon installations.

Account deletion from the installed app withdraws each repair binding with
the app's own signature before it submits erasure, while the guests can still
answer. Its deletion preview asks the Home (`includeRepairCleanup=true`) which
of the Account's servers the broker still holds a binding or pending key
removal for. When a guest does not confirm removal, or the app cannot sign, the
app names that server before the person confirms deletion and explains how to
delete the repair key line from its `authorized_keys`. Erasure then proceeds
and still withdraws every remaining binding at the broker.

Reboot and cleanup retry in Always-On ask for approval. Withdrawing repair
access disables new broker authorizations immediately. On a reachable guest,
the installed daemon accepts the broker-signed removal for the enrolled key
and uses the reviewed native removal recipe. The broker reports removal only
after the installation attests that the exact key is absent. If the guest is
offline, reconnect it and retry from the installed app using the Machine
owner's Account. A host administrator can also use the reviewed removal in
the Machine's Setup tab before retrying verification.

After withdrawing the binding, delete the operator pin input file and any
other operator-held copies of the Repair SSH private key. The pin command
reads the file and keeps the public enrollment in the Broker database. The
operator owns disposal of the input file.

#### Move a Cloud Search Console schedule to the private broker

Configure `HAPPIER_GSC_OAUTH_WEB_CLIENT` on the isolated worker. Set
`HAPPIER_PRIVATE_GSC_OAUTH_CALLBACK_URI` to the registered HTTPS callback and
`HAPPIER_PRIVATE_GSC_OAUTH_CALLBACK_PORT` to a separate loopback listener.
Route the public callback to that listener on the isolation host. Keep the
private broker submission origin behind its existing private ingress.

The operator pins the Account signing key, Site and Search Console property
and starts the `gsc-oauth` enrollment. Complete the provider authorization
through that enrollment link. In the installed Workflow trigger editor,
review the private Search Console enrollment for the existing schedule.
The broker authorizes the signed schedule and its due occurrences. OAuth
exchange and refresh run on the isolated worker. Home receives the scoped
Search Console result for the existing Site.

#### Re-arm a scheduled Data View

Open the View in the installed Account client and renew Cloud Schedule consent
using the operator enrollment package. The signed arming binds the trigger,
schedule, View revision and exact query. For a funnel, open the View with its
concrete ordered steps before renewing. The broker runs the signed steps on
the pinned analytics partition. A run with missing or stale arming reports
`data_view_rearm_required`. Run matching Home and broker builds so they agree
on the private analytics partition request.

An existing alert or digest can reuse its current Channels consent and published
View revision. The installed client reviews the saved query, schedule and
calculation before signing the broker arm. Delivery still requires a current
Channels grant.

#### Recover an unconfirmed request

If a result cannot be confirmed, choose **Read the same result** in the open
form before its signed proof expires. The form resubmits that proof. The worker
returns the recorded inspection result when it can read it. For credential
changes, it recognizes the committed revision and sealed envelope, or the
withdrawn revision, and returns the acknowledgement so the form can update
its saved enrollment. If the form closes or the proof expires while the
result is uncertain, contact the operator to reconcile the binding.

Withdrawal uses the original binding and target from the enrollment package.
Renaming the selected Project Source leaves that binding available for
withdrawal. New inspections, enrollments, and rotations still require the
reviewed Source and pinned repository to match the package.

#### Recover from Strongbox

1. Record each broker key ID and private seed in the operator-controlled offline
   Strongbox vault. Store the database backups under separate access controls.
   Keep the broker key material out of Home, its deployment configuration, and
   its backups.
2. Restore the broker database into an isolated recovery environment. Retrieve
   the matching seed from Strongbox and mount it with read access limited to the
   broker service identity. Verify the derived public key against the enrollment
   record before accepting requests.
3. Run a synthetic enrolled inspection and replay its signed operation. Confirm
   that restoration preserves the binding and recorded settlement. Quarantine
   any restored credential whose operation history could have been lost. The
   operator must reconcile potentially consumed operations before resuming it.
4. Distribute the replacement public key through the enrollment channel and
   re-enroll protected credentials under the replacement key. Keep each retired
   seed offline while a supported database backup can still contain ciphertext
   sealed to it. Verify a restore with the replacement before retiring the old
   key from the supported recovery set.

## Encoding conventions

```mermaid
graph TB
    subgraph "Encoding Rules"
        E1["Encrypted bytes → base64 string"]
        E2["Timestamps → plain number (epoch ms)"]
        E3["IDs, tags, versions → plain string/number"]
    end

    subgraph "Examples"
        Ex1["metadata: 'SGVsbG8gV29ybGQ='"]
        Ex2["createdAt: 1704067200000"]
        Ex3["id: 'abc-123', version: 5"]
    end

    E1 --> Ex1
    E2 --> Ex2
    E3 --> Ex3
```

- Encrypted bytes are base64 strings on the wire unless explicitly noted.
- Some domain-owned plain envelopes are also base64 encoded for byte-oriented routes;
  base64 does not imply confidentiality.
- Timestamps remain plain numbers (epoch ms) and are not encrypted by the server.
- Non-encrypted identifiers (ids, tags, versions) are always plain strings/numbers.

## Own-Machine Session key birth (unreleased 0.3)

The protected layout-1 birth path generates a fresh Session DEK before Home
allocates a Session id. The constructor places the Session-purpose SELF envelope
in the existing `dataEncryptionKey` field. The existing Session launch header
carries the exact Machine and installation ids. Home checks the current Account
X-Wing binding and the selected own Machine's durable content-root upgrade in the
birth transaction, including the installation X-Wing key when registered. A
stale or unready installation returns
`session-content-root-upgrade-pending` before a new Session is written. A
scoped start on another person's Machine also stores the starting person's SELF
envelope, without this check: that installation opens its own sealed copy of the
Session key and never the person's envelope. Rejoining
reads the existing owner envelope and preserves its key. When an authenticated
creation response echoes the submitted envelope, the creator reuses the key it
just generated. If the returned envelope differs, the creator opens it. The
attaching daemon reuses the verified launch response for its initial Session
snapshot. A protected birth can publish initial Team and Group grants or name a
primary Team in that transaction. For a direct Account grant, the creator reads
that eligible recipient's signed current binding before birth and seals the
Session DEK as OTHER. Home rechecks eligibility and the binding fingerprint in
the birth transaction. A changed binding refuses the whole birth with
`recipient_changed`, so the creator can prepare again. A new owner envelope for
an enrolled Account uses the current format even while the Account blob write
stamp is unset.

A managed Session with a PQ-enrolled owner seals its fresh DEK to the
owner's verified current Account recipient as OTHER before Home allocates
the Session id. The committing installation signs the request body, including
the recipient fingerprint. The resource-bound or in-place controller signs
when it commits the birth, and the enrolled guest signs when it commits. Home
checks that installation against the managed allocation and compares the
fingerprint with the current Account binding before storing the Session and
its owner envelope in one transaction. Rejoins preserve the committed
envelope. The CLI's one Account envelope reader opens this OTHER envelope with
the local content root, so resume, attach, memory, Fork, replay and Session
lists read a managed Session like any other. Bootstrap credentials remain
subject to the existing shared admission gates. Plain and unenrolled births use their existing formats.

For an enrolled Account, a signed-in CLI requester seals an own-Machine Session
DEK as SELF with its current local content root. Home supplies the signed
Account binding, which the requester verifies against that root before sealing.
Home uses the same installation admission to decide Machine readiness for both
the app and CLI requester.

This covers an ordinary CLI start, a replay Fork, Continue with replay, a start
with another Session's context, and an external Session link. Home checks the
Account recipient admission inside the birth transaction. It refuses a missing or
predecessor owner envelope with `metadata_privacy_upgrade_required` on new
encrypted Sessions for enrolled Accounts. Existing Session tags keep their
committed envelopes when clients rejoin them, including when a CLI reopens an
archived external link with a predecessor credential before recovery rotation.

A Session that names no computer, such as Voice history or another hosted
system Session, is opened only by the owner's own devices. Once the Account
enrolls, the app verifies the current local content root and seals the DEK as
SELF. Home requires the enrolled Account recipient admission and confirms that
the request names no computer, including through a launch header, a signed,
restricted, managed or Cloud Machine birth, or a Discussion launch. Requests
that name a computer still require the launch-Machine admission. An unready
installation returns `session-content-root-upgrade-pending`. Before Account
enrollment these hosted Sessions use the predecessor envelope.

For browser-prepared onboarding, the existing private Pending admission has an
`own_content_root_v1` descriptor carrying only the installation id. The admitted
own Machine opens the Session DEK with its local content root. The descriptor
contains no key material and is available only through the existing installed
Pending admission. Home rejects the predecessor startup bootstrap for an existing
SELF owner tuple. While the writer is held, the legacy Pending admission bypasses
the protected owner-envelope lookup.

After the Account write policy switches, ordinary layout-1 birth and private metadata
updates use the current Account root for the owner metadata and owner display
envelopes. Each operation uses its existing scoped Account currentness. The layout-1
reader shares the admitted Account material across its finite batch, while shared
projections remain under the Session key and require no Account proof per row.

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

In 0.3 development, the host writes OpenCode's offered Edit path, diff, request
reference, and native choices to the Session transcript after admitting the request.
The existing Session-mode envelope protects that content. Transcript readers can
review the proposed edit. The decision still requires `approveRuntimePermissions`,
which the server checks when forwarding the response to the Session runtime.

In unreleased 0.3, C79 (2026-11-13) permits one recipient-safe routing exception:
authenticated Session detail reads may carry optional `computerMachineBinding`
(`homeId`, `machineId`) for a participant who already holds Manage on that Machine.
The Home projects its accepted Session placement using the existing Machine permission
decision. Use-only participants, public recipients and Session runtime credentials do
not receive it. This is outside the shared encrypted document, whose key holders all
read the same bytes. No owner envelope, workspace path or owner display leaf is
disclosed. The binding opens the Session's Computer entry; existing server-side
Manage admission still governs viewing the owner's real display.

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
is introduced. HTML Artifacts use the opaque sandbox described below;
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

### Guest Artifact review in 0.3 development

The Home admits the viewer origin, consent, expiry and first use before recording
a hash of the browser's guest capability. Later requests carry that capability in
a header. It is scoped to the current publication and its Discussion. Rotation
clears the capabilities, and revocation removes the publication. Each admitted
full visit adds a row to the owner-only access log. An admitted return by the
same guest leaves the link use count at its previous value. The existing
consent setting controls whether the row includes the IP address and user
agent. The guest response reports whether the comment belongs to this browser.

An E2EE review uses a fresh Discussion key, wrapped to the link fragment and to
the owner's current Account content key. Comment text, display names and pin
coordinates ride in the same encrypted Discussion body. A guest who provides
email seals it separately to the recipient that the Home admits for current
Account writes. Before the Account's PQ write cutover, the guest uses the
verified classical recipient. After cutover, including after recovery
replacement, the guest uses the current signed X-Wing recipient with the
Artifact review email purpose. When the Home cannot provide a recipient, the
guest can still comment. The authenticated owner read opens retained addresses
with available Account custody, including authenticated recovery history on
the Home. An unavailable address leaves its comment readable. A plain Home
stores Discussion content and optional contact information as plaintext over TLS.

When a keyholding host has the owner's current Account recipient, creating an
encrypted anonymous link with an explicit comment mode prepares review keys,
including when that mode is Off. The Home retains the review binding while Off;
the guest response hides the Discussion key and review email capability. The
owner can later select View only or Open on that publication without supplying
the guest bearer.

The CLI create caller sends Off explicitly when an anonymous link's comment mode
is omitted; explicit Open and View only choices are preserved. Other keyholding
callers that omit comment mode retain the existing default and refusal-driven
key preparation. An encrypted publication without a review binding still needs its
exact fragment to enable comments in place. The Home checks that the lookup
identifies the current bearer before accepting wrapped Discussion keys. The
fragment stays with the host. A host without that fragment receives
`public_share_review_key_required` and can explicitly issue a replacement link.

The optional Happier Cloud Design link in 0.3 development uses the connected
Cloud Account and its Artifact storage allowance. The keyholding Home client
freezes the preview and encrypts the copy to the Cloud Account before publishing
it. The guest fragment wraps the copy's Artifact key and the review Discussion
key. This applies to previews from Plain Homes too. The guest form omits email
and the Discussion owner rejects email submissions when the source Home has no
Account content key at publication. Studio review operations address the exact Cloud
publication through that Account's Directory sign-in.

Refreshing a Cloud preview goes through Design's `previewPublish` Action. After
freezing Home content, it invokes `artifact.public_link.update` with the captured
Artifact, share ID and Cloud destination, even when Home content is unchanged.
The Directory owner read includes encrypted body content only when explicitly
requested. The keyholding host compares the decrypted header and body, excluding
destination-local blob IDs, before sealing or uploading; an unchanged public copy
causes no write. A changed copy keeps its existing URL, recipient key and review
Discussion. A replaced share is refused instead of refreshing another link.

The App and fixed Account execution host retain the admitted requester across
Account Action children, including agent Session calls. For a linked Home, the
host reads only the requester's row for the Directory issuer with the requester's
Home credential. For the same service, it compares subjects directly. A
mismatch refuses before a Directory request. Directory authorizes the
publication with its existing Account and share checks.

The owner’s What guests see preview opens the already-published revision from
Home or Cloud. The explicit Cloud read selects the current blob through the
admitted Artifact and body version. It supplies ciphertext and opens it with
the owner’s existing Account content key. Opening this preview leaves guest
visits unchanged. A Cloud refresh refusal leaves the last published revision
on the card and at the guest link.

If the Cloud step fails, the typed failure includes the saved Home reference and
revision. The owner can retry once the requester's Directory sign-in is available.

The Home indexes the review Discussion by its owning Artifact independently of
the active publication. The owner can find past Discussion IDs through
`GET /v1/artifacts/:artifactId/public-review-discussions` and open their messages
through the standard Discussion reader after rotation or revocation.

Ordinary Artifact Actions keep creation acknowledgement separate from later
reads: the keyholding UI returns the revision admitted by the existing create
response, including an existing same-id document, without a follow-up GET. The
Workflow id-returning adapter consumes that same creator. UI and CLI list Actions
use the Protocol-owned decrypted header selector for private title search, kind
filtering, ordering and logical cursors; omitted limits drain the existing
structural pages. Workflow readers retain their structural page and body contract.

The development UI file-publication and upload Action paths require an
authenticated Session caller bound to the captured Home and Account. A Session
selector alone supplies no authority. The existing Session control-target owner
derives the machine and workspace root; the authenticated transfer producer
enforces the existing realpath-based restricted-root policy, including symlink
confinement. UI and CLI reuse one Protocol-owned file classification/provenance
preparation before committing through their existing keyholding Artifact store.
The UI refuses a retired scope or a changed source target rather than publishing
under another Home. Content validation precedes mutation; acknowledged create or
update results do not depend on a subsequent preview read.

#### HTML Artifacts (0.3 development)

An exact raw header `kind: 'html'` selects the HTML viewer. A document can carry
HTML text or a phase-B private blob containing HTML or a strict
`application/vnd.happier.html-bundle+json` bundle. A bundle has a version, a relative
HTML entrypoint and a path-indexed set of MIME/base64 assets. Every asset lives in
that one blob, so encryption, integrity, budgets and retained-version lifetime
stay with the existing Artifact blob owner; there are no independent asset grants.
UI and CLI writes use the same Protocol HTML-content parser before committing an
HTML Artifact. Invalid bundles are refused without a document mutation; changing
an existing binary Artifact to HTML also opens and validates its retained content
through the canonical mode and integrity reader. A later preview failure remains
distinct from this pre-write validation and does not replay a committed write.

Private viewers open the current authorized content through the existing
Account-mode and blob-integrity readers. Opened bytes remain a private bundle
passed directly to the shared opaque local frame transport, without a location
request or private `/a/:artifactId` shell. No isolated preview host is required for
this private read/render path; public viewer-origin admission remains separate. Web frames use an opaque
sandbox, while native frames register the document in a process-local registry
and pass only its token to the native view. No bytes travel in a navigation URL,
and previewing does not create a public share. Artifact Actions acknowledge the
saved id and revision without serializing the bundle or returning an empty shell
as a functioning preview URL. A preview failure does not undo or replay an
acknowledged create/update.

Public viewers retain the stored-content publication authority, consent and
fragment-key custody. They open the current document and optional blob in the
browser before constructing the same sandbox. The trusted Happier shell keeps
its real viewer origin and decrypts in memory; it is not itself sandboxed.
Main-origin shell and static-asset navigation may carry automatic browser cookies,
but those routes ignore them and never authenticate or personalize. Authorization
is rejected. Isolated shell navigation retains credential rejection, and public
content, blob and visual APIs refuse credentials on both origins. The shell
and static client use only the configured viewer host: available, expired,
spent and revoked links receive the same generic HTML without share/content
database reads or visitor-bucket charges. Every content, blob and visual request
independently enforces publication, consent, use limits and rate limits. The viewer
fetches with `credentials: omit`, `redirect: error`, `cache: no-store` and
`referrerPolicy: no-referrer`; the shell retains no-store and no-referrer headers.
Only validated opened HTML reaches the guest: no fragment secret, Account token,
Session grant, host service or Action bridge is passed to it. Other content stays
in literal-text, restricted declarative or raster-image rendering paths.
Executable HTML lives only in a nested iframe with `allow-scripts`
and no `allow-same-origin`, storage authority, bridge or message receiver.
Inherited shell CSP blocks network-frame navigation; the guest CSP also denies
network connections, forms, nested frames and workers. Asset references declared
in HTML and CSS are rewritten locally; external assets are refused. The shared
bundle document owner resolves local module imports, dynamic imports, fetch and
XHR resource reads without a host network or filesystem service. Cyclic CSS
imports skip the ancestor edge, preserving each entrypoint's remaining cascade,
as observed in the opaque-browser checks. Missing local assets fail visibly.
Grid previews are static and never execute the content.

Like every disclosed document, an opened preview cannot be recalled from a
recipient who already obtained its bytes. This is development-source behavior;
loaded-stack and native-device validation remain separate evidence.

Private Account-owned Saved Secret resources in current 0.3 development source do not require
Teams. Account catalog and source writes remain Account-mode fenced; a Saved Secret resource's
own stored encryption mode governs its material, including independently converted resources.
Plugin Account secret creation uses this same resource custody. Its
`pluginSecretBindingsV1` Settings entries contain only the selected reference and
cleanup provenance, changed on explicit set, bind, remove or erase. The binding
root follows the Account Settings structural and document budgets, with no
separate aggregate byte ceiling. Replacement
and unbinding clean up unused binding-created resources through the resource
owner's current reference census; selecting an existing recipient-visible resource
does not acquire deletion ownership. An unknown binding-write outcome retains the
resource until the outcome is resolved. Account retirement withdraws cleanup
authority without changing an acknowledged binding result; the resource remains
with its owner. Retained Settings-based SavedSecrets stay
readable through the existing source importer.
Standalone plugin `secrets.saveShared` resources store optional `createdByPlugin`
identity inside their canonical plain or sealed resource content, independently
of `pluginSecretBindingsV1`. Saving creates no binding. Rename and rotation retain
that provenance. The existing plugin-created-resource census can therefore list
an unbound generated resource without manufacturing a Settings binding. Its
explicit resource-census read combines opened provenance with the Home's current
Deployment reference state; ordinary material reads do not query Environments.
The older two-argument Settings projection remains a cleanup-candidate projection,
not independent authority to delete a resource.
Genuine Team-qualified credential operations retain their feature and authentication checks;
their composed product activation remains unverified. Brokered Team
credential use does not publish usable credential bytes to the recipient. Direct delivery does:
an E2EE recipient receives material encrypted to its current verified Account content-key binding,
while a plaintext recipient receives an explicit plain stored-content envelope that the live Home
can read. A plaintext Account never receives fabricated Account E2EE material. Source, recipient,
credential revision, configuration revision, authentication mode, and encryption binding are
rechecked when material is written and read so a stale preparation cannot replace current material.
An Account that has completed its content-root upgrade remains eligible for Direct
delivery to its verified classical key until it rotates its recovery key. Recovery
rotation retires the classical recipient key. The source census omits that key, the
access census reports `recipient_binding_changed`, and new commits targeting that
key are refused. Direct delivery to the rotated recipient requires a current X-Wing
delivery path. Previously delivered material stays readable.

In 0.3 development, a signed `session.spawn_new` can page the requester's entitled
credential catalog for the primary Team bound at mint and the admitted execution
Machine. This preparation read uses the Team catalog without a resource filter.
The requester can name that Team or derive it from the Source owner or a single
initial Team share.
Home signs the Team ID as routing metadata even when the request has no Project
or Source. For an E2EE spawn, the executor requires an exact match with the
sealed input. A request without the signed Team operand skips optional Team
credential defaults and discloses that limit in the approval review. A locked
Team credential default still prevents launch. Scoped catalog reads apply Team
membership, sign-in qualification, and resource entitlement.

The 0.3 development user-facing preparation read is the canonical
`teams.credentials.preparation.get` Action, used by the UI and exposed to session
agents and MCP. It aggregates the existing recipient census decisions into a
ready/not-ready observation, a typed pending reason and the UI's pending-recipient
count. Its strict result contains no recipient bindings, keys, envelopes or
ciphertext. The daemon's material preparation and delivery paths are unchanged.

A shared Saved Secret has one mutable resource value and Account, Team, or Group use grants. It is
not copied into each recipient's personal Settings. Promoting a personal Saved Secret must create
the shared resource and rewrite every owner reference atomically, leaving either the old personal
record or the new shared record—not two mutable sources. E2EE resources use a resource data key
wrapped for eligible recipient Accounts; plain material uses the canonical server at-rest codec.
Mixed plain/E2EE audiences are prepared per recipient, and one recipient's missing encryption
readiness does not reinterpret encrypted material as plain.

Deleting a shared Saved Secret starts with a reference census for the current Account. The Home
checks current Connected Account credentials in both Account modes and checks Plain bindings in the
deletion transaction. The keyholding client checks the E2EE owner's encrypted bindings and reports
where the resource is used. Recipient Settings are outside the owner's census. A recipient's
reference to a deleted resource resolves as deleted and offers replacement.

Deployment bindings additionally retain their validated resource ids and exact
revisions as non-content metadata on the existing `DeploymentEnvironment` row.
Only the incumbent binding CAS publishes that set atomically with its Artifact
reference and delivery grants. Grant retirement on rotation or access withdrawal
does not erase the binding's reference. The existing opened-content preparation
owner admits only empty bindings on creation and unchanged bindings on ordinary
content updates, in both Account modes. New Environments therefore start with an
empty capture; ordinary content/placement edits retain it. This is the same
trusted-client projection boundary used by the E2EE binding CAS, not a claim that
the server can validate private ciphertext semantics.
The resource owner queries only requested ids and refuses deletion for a live
reference or unknown capture, including cross-Account/Team references. Unknown
retained legacy captures can temporarily prevent cleanup; they are not interpreted as empty.
Unbinding through the same CAS publishes the empty set, making otherwise-unused
plugin-created resources eligible for the ordinary resource-owner delete again.

Registry tokens join the existing catalog census through the prompt-library
`registry-sources` row. Deletion and personal-source promotion capture its revision;
a changed or unreadable row refuses the operation. Promotion rewrites the token
reference through that row's existing CAS in the same resource transaction. Disabled
sources still retain their token binding and therefore remain in the census.
Ordinary token-bearing row writes carry the existing SavedSecret reference and
resource-revision proofs. The canonical prompt-row transaction derives Plain
references, accepts the authorized client's E2EE declaration, and rechecks current
use permission and revision before the row CAS. Missing, stale or unentitled
resources return `invalid-reference`; unrelated prompt rows and tokenless registry
writes keep their existing mutation shape.

Possessing an envelope or a previously disclosed value is not current authorization. Every read
rechecks the current grant and Home-local Team/Group membership. Revocation stops later reads but
cannot erase material a direct recipient already obtained.

The 0.3 development person-disclosure data path uses `secrets.shared.reveal` with an
exact resource reference and revision. It requires a current trusted app person and
resource-management authority, not merely use permission. An Agent or MCP request
only proposes it; the value opens in the approving person's app after their Allow. The existing material
reader performs client-side opening; plain Accounts require no fabricated E2EE key.
The Action result is value-free. Display custody remains transient in the mounted
client controller and is retired on Hide, close, background, scope/key retirement
or a changed resource identity, revision, mode or management capability. An
allowed request displays in a sheet holding the same shared value row as Settings.

Explicit Copy rechecks that same current subject and records its requested/result
on the existing disclosure entry. It never runs automatically on Reveal. The
incumbent credential-activity table also holds Account-scoped disclosure metadata:
actor, host device identity, exact resource revision, time and outcome, never the
value. This history survives resource deletion until owner-Account erasure. Its
separate content-free wake refreshes visible history without advancing the resource
revision, resealing material or invalidating secret catalogs. Existing Team history
wire projections, authorization and keyset cursors remain unchanged.

### Confidential fill consumer (0.3 development)

Confidential entry uses the existing authenticated Machine RPC and Account mode,
not a new vault. A one-time value is ephemeral and never belongs in an approval
Artifact, Action input/result, Session transcript or replay. Plain transport may
have authenticated transient relay ingress; E2EE delivery must remain encrypted.
Transport routing alone does not prove that error, telemetry or recording
boundaries suppress the value; those boundaries require their own evidence.

The Saved Secret picker sends a value-free catalog revision fingerprint. The CLI
materializer independently checks its private material fingerprint at acquisition;
the two are not interchangeable. The current consumer can resolve only its bound
Account's catalog and rejects another or absent deciding Account instead of
borrowing the Machine custodian's personal material. Foreign Saved Secret use
requires a requester-owned catalog context from the existing admission producer.

The private continuation admits immutable Home identity and current Account mode.
The approved 0.3 simplification reuses acquired material through delivery and
keeps the bridge's final physical target proof after the last await; it adds no
mid-operation material re-read. Its integrated live/security validation remains
separate from this target contract (2026-10-29 owner rulings).
Equivalent client-local Home aliases do not change the reviewed request. Remember
is explicit and off by default, uses the existing mode-aware Saved Secret writer,
and reports persistence separately from physical entry. Save failure or uncertain
acknowledgment must never replay the fill or claim that the value was saved.
Mutable delivery buffers are wiped after settlement; managed strings do not offer
forensic erasure or isolation from an Agent with same-user shell access.

Session data-key persistence:

- Each newly created E2EE Session has one standalone Session data key (DEK),
  including when its creator authenticated with a retained recovery secret. The
  creator derives the same Account content recipient used by current data-key
  credentials and seals the fresh Session DEK to it; the recovery secret is not
  used as the Session key. Session content is encrypted once with that DEK, and
  sharing wraps only the DEK for each authorized Account rather than encrypting
  the transcript again.
- Retained E2EE Sessions that were created directly under an Account secret and
  have no owner envelope keep their owner-only compatibility reader. That
  Account-scoped material is not a transferable Session DEK, so those Sessions
  are not made shareable or silently rekeyed by recipient preparation.
- `SessionDataKeyEnvelope(sessionId, recipientAccountId)` is the only owner of a
  Session data-key envelope. It holds the Session owner's envelope and every other
  recipient's, so no reader branches on ownership to decide which column to read.
- Direct, Team, and Group grants all resolve through the access owner to Account
  recipients. If several grants authorize the same Account, they still require only
  the one `(sessionId, recipientAccountId)` tuple. Plain Sessions have no Session
  data-key envelope at all.
- `Session.dataEncryptionKey` and `SessionShare.encryptedDataKey` are removed. Their
  bytes were copied forward exactly by an expand/backfill migration and the columns
  dropped by a following contract migration; that contraction is irreversible for a
  predecessor binary, so a managed rollback past it is not supported.
- Malformed persisted bytes are preserved rather than discarded, so a recipient
  reaches a truthful repair state. Structural admission applies to new writes only.
- Access is always decided before projection. A retained tuple after revocation is
  inert: it is simply never projected again, and it never grants access.
- `PublicSessionShare.encryptedDataKey` is a separate owner and is unchanged.
- The released `session-shared` socket event no longer carries key bytes; clients
  targeted-hydrate the Session projection instead.

Feature gates:

- `encryption.plaintextStorage`
- `encryption.accountOptOut`

Do not gate plaintext behavior on raw env vars or `capabilities` fields.

### Recipient key delivery (development)

Resource grants and content-envelope preparation share the server owner
`app/teams/resourceGrantAccess.ts` and Protocol vocabulary
`teams/resourceGrantAccessV1.ts`. Storage adapters supply the resource's current
owner, persisted mode, grants and recipient tuples. In 0.3 development, the shared
owner returns independent matched Account/Team/Group grant contributions. Its batch
admission reads the resource facts once through the storage adapter and evaluates
each distinct resource once; single-resource admission wraps a batch of one.
Session and Machine owners project their own capabilities from the shared principal
policy, preserving same-grant delegation, history horizons and controller inheritance.
The same principal iterator serves recipient census. Envelope preparation projects
that census against verified recipient bindings, fences preparation against the owner
key and checks each recipient before applying envelopes. Artifact adapters retain Artifact content/provenance
validation, storage and change publication; their public grant Actions and wire
shapes are unchanged. This extraction does not make a link or an envelope an
access grant, and does not replace Session access or permission delegation.
Key-holding clients use `teams/resourceRecipientKeyPreparationV1.ts` for verified
binding checks, sealing, caller-envelope currentness, owner exclusion and the
fenced commit sequence. Artifact's client adapter composes its independent
provenance key around that owner. Resource identity checks and authorized
recipient-census reads remain with each resource's transport adapter.

While protected writers are active, Task and Collection promotion, shared key
delivery, and later-member repair use the signed current Account recipient from
the admitted resource census. The client verifies the Home and recipient before
sealing. Home admits the same binding under the resource grant and content
fences. Authorized historical reads still accept predecessor envelopes. Managed
Tasks use the admitted target Account binding during Plain-to-E2EE conversion.

Staged Collection mode conversion carries the direct Account mode producer's
`targetAccountRecipient` in the Collection stage request. Home verifies and
retains that exact proof on the transition, then rechecks it under the Account
fence before applying Collection rows or flipping the mode. If the admitted
binding is unavailable, the source rows and mode remain authoritative.

Unpromoted Collection private payloads use the admitted Account storage policy
and content material. Promoted Collection rows retain their private payload
format under the row data key.

`GET`/`PATCH /v2/sessions/:sessionId/data-key/envelopes` is the one surface for
preparing recipient envelopes. The server's `sessionDataKeyEnvelopeService.ts` owns its
behavior and `registerSessionDataKeyEnvelopeRoutes.ts` is a thin transport that maps one
stable error code to one status. The service composes decisions it does not own:
effective access from the Session access owner, recipient readiness from the Account
encryption owner, and envelope structure from the Protocol codec. It is not feature
gated, because it is the envelope owner for every access kind including plain direct
sharing and owner repair.
When the protected writer is active, both Session and membership-history repair
reject predecessor envelopes for a rotated recipient. Historical opens continue
through the stored-envelope reader.

The canonical record is the `(Session, recipient Account)` tuple, and three owners keep
it coherent. `sessionDataKeyEnvelopePersistence.ts` stores and projects the opaque bytes.
`sessionDataKeyRecipientProjection.ts` is the one wire projection of a recipient's
content-key binding, shared by the per-Session collection and the membership-history page
so the readiness columns, their reason vocabulary, and their encodings are never answered
twice. `classifySessionDataKeyEnvelopeItemV1`, in the Protocol module
`sessions/encryption/sessionDataKeyEnvelopes.ts`, is the one owner of summary-bucket
precedence, so the aggregate a manager sees and the rows beneath it are the same
classification applied twice, not two rules. That module also owns the strict boundary
shapes; effective access, the recipient audience, Account content-key readiness, and the
tuple read/write stay with their own owners. See
[session-collaboration.md](session-collaboration.md) for how access, key delivery, and
personal state divide the Session surface between them.

Access is answered first, and the two answers stay distinct on purpose: a Session the
caller cannot read reports `session_not_found`, so it is indistinguishable from one that
does not exist, while a readable Session the caller cannot manage gets an honest
`forbidden`. A plain Session then settles as `not_required` before any recipient key
material is read, so a keyless Account is never asked for key state it does not have.

When management depends on a restricted Team authentication policy, the envelope
collection preserves the operation-specific recovery result:
`session_access_authentication_required` or `session_access_authentication_unavailable`.
A direct View grant keeps the Session readable but does not satisfy the separate
`manageAccess` operation. After qualifying Team authentication, refresh the Session and
explicitly retry preparation; a refused mutation is never replayed. Genuine loss of
read access remains concealed as `session_not_found`.

`GET` returns one bounded exception page plus a Session-scoped summary over the whole
current authorized audience — including the Session's owner, whose envelope lives in the
same tuple. The audience is walked in bounded chunks through the same readiness and
codec owners the rows use, so the summary cannot disagree with the rows a manager
expands. `action_required` is the default working page and carries exceptions only;
`all` is the same audience as a diagnostic view. Automatic delivery uses `owed`, which
returns only missing or invalid envelopes for ready recipients. An empty first
page ends the automatic pass after one request. The manager and creation passes
keep their final recheck. The `owed` selector requires a matching 0.3 development Home.
Envelope state describes stored bytes alone — `prepared`, `missing`, or `invalid` —
and unavailable recipient readiness
outranks it, because an inert tuple left behind by an earlier preparation must not
report a Plain or inconsistent Account as prepared.

`PATCH` applies a bounded set atomically: every check runs before the first write, so one
bad entry leaves the collection exactly as it was rather than half prepared. The caller
must itself hold a structurally valid envelope for the Session (`session_data_key_unavailable`
otherwise), because only the invoking client can prove it opens that Session's standalone
key. A recipient that lost read access answers `recipient_changed`; one whose Account is
not wrapping-ready answers `recipient_key_unavailable`. Replacing a structurally valid
envelope is allowed and is the repair path: randomized ciphertext for the same data key
is equivalent, so last write wins without a revision or digest.

The shared GET/PATCH page boundary is 500 recipients. It is not a total audience
limit: larger audiences continue through the same Account-keyset cursor. The bound
was validated against the canonical 100 MiB server request boundary and the real
SQLite tuple-write plus private AccountChange owner at 24, 100, and 500 entries;
the observed atomic service times were approximately 253 ms, 1,023 ms, and 3,444
ms. Those measurements establish a supported request size, not a latency SLA.
Client sealing remains cooperatively sliced by its existing crypto batch owner.

A tuple is never authorization. `sessionDataKeyEnvelopePersistence.ts` stores and projects
opaque bytes and never grants, opens, or synthesizes a data key, and a retained tuple
after revocation is inert — simply never projected again. Account mode, recipient
readiness, and successful envelope opening remain separate facts. The Home owns mode
and readiness and validates envelope structure; only the recipient can authenticate
and open the envelope.

For a 0.3 development Session, the stored owner tuple opens the Session key.
The Home selects the suite for each admitted direct recipient. After opening
the key, the app or CLI asks `/v2/sessions/access-grants/list` for the
recipient's wrapping material. Session birth uses
`/v2/sessions/access-grants/prepare-initial-recipient`. The Home checks actor
authority and share eligibility before returning the signed current binding
for OTHER or a typed unavailable reason. An Account that hasn't enrolled gets
`encryption_setup_required`, including when it has a signed classical content
key. The host saves that grant without a wrap, and the recipient stays pending.
Session reads still open predecessor envelopes stored before enrollment.
An inconsistent signed binding results in unavailable.
The clients verify the returned binding before sealing. OTHER verification
uses the pinned Home, exact Account, and projected locator. Ordinary grant
inspection and Session reads omit the preparation proof. A dishonest Home can
cause the client to seal a direct grant classically for an enrolled recipient
with a valid classical binding, as it can with the Team recipient census.

Grant commit and Session birth use the same recipient selection. For OTHER,
the grant transaction checks the current binding fingerprint before writing
the grant and envelope atomically. An OTHER regrant supplies a fresh wrap.
Exact Session demand opens OTHER with the Account's scoped X-Wing
material. iOS and Android pass Protocol-validated OTHER bodies and one
recipient seed per batch to the native crypto worker, which uses libsodium
1.0.22 X-Wing. A shipped phone reports native worker failures by default and
returns a typed error for OTHER opens. Development builds may use the JavaScript
opener. The Web Worker uses the same Protocol envelope contract. Phone clients
seal OTHER in JavaScript. Finite transfer downloads, Home QR enrollment, and
Account Directory Home approval pass their admitted context and OTHER body to
the same native worker on phones. If the worker is unavailable on a release
build, these flows return `native_crypto_worker_unavailable`. Home enrollment
asks the user to update the app. Notifications for shared OTHER Sessions use the generic preview.
Activation follows the protected Session birth writer.

In the 0.3 development writer migration, the Saved Secret admitted-audience
census adds `signedXWingRecipient` for eligible Accounts when protected writers
are enabled. Clients verify that proof against their admitted Home, Account and
locator before sealing an OTHER data-key envelope. For creation, grants and
repair, Home compares its fingerprint and suite with the current binding
resolved for the authorized audience. The classical readiness fields still
carry the predecessor binding for compatibility.

A protected Plain-to-E2EE request signs `targetAccountRecipient` as part of the
mode-change request. Under the Account fence, Home verifies that it matches the
persisted enrollment and uses that target for Saved Secret, private-label and
managed-preset conversion envelopes. If the target binding is missing or stale,
Home returns `recipient_key_unavailable`. The Account mode controller asks the
captured Home for the retained proof, checks the Home and Account identity,
and verifies the locator and X-Wing public key against the restored Account
key. The prepare operation returns only an already enrolled binding while the
Account is Plain. For a truly keyless Account, the client signs a first X-Wing
recipient with its proposed Account key and includes it in the request that
fresh external authentication authorizes. Home verifies and admits the recipient
before converting the content. The proof, recipient, and mode commit together.
The existing exact read-only replay still applies after a successful conversion.

The predecessor Session and membership-history repair preflight covers each
target tuple and its Session owner's tuple under the same fence. A stored SELF
or OTHER in that set returns `recipient_changed` before any envelope update or
invalidation, including when a protected Session recipient has no tuple yet.
The predecessor repair path can still replace v0 or malformed historical bytes
on a predecessor Session.

The released 0.2 direct-share routes (`/v1/sessions/:id/shares`) were removed under the
one-way 0.3 upgrade: no 0.3 client calls them, and a 0.2 client is not a supported peer.
Direct grants, their envelopes, Team, Group, and history preparation all go through the
current Session-access owner and this tuple owner. Direct shares and envelopes a 0.2 Home
persisted stay readable through the same owners.

An absent envelope is not the same as a present unopenable one. Only the Session's own
owner may resolve genuine absence through the retained cli-v0.2.11 Account-scoped reader.
Those Account keys are historical content material, never a transferable Session data
key, so a recipient must not reach that path and a present unopenable envelope must never
be normalized into absence in order to reach it. The client resolves absence into pending,
setup, or that owner-only reader; the server does not decide it.

Implementation status. The per-Session collection, its persistence owner, and the
invoking-client preparation passes exist in development source; the passes share one
host-neutral Protocol page → seal → commit owner and differ only in worklist. The Team/Group
membership-history surface now has one server service mounted from the existing Team
and Group membership routes plus one client preparation host. It pages only Sessions
that both the caller and target may currently read and writes through the same
`SessionDataKeyEnvelope` persistence owner; it does not create Team/Group keys or a
second preparation store.

Recipient keys reach a later Team or Group member without a manager opening a sheet.
When a membership or Account transition gives a non-owner read access to an E2EE Session,
the shared access-transition owner publishes the existing `share` Account change to the
Session owner. The owner's daemon consumes it from the Account change feed and runs the
one Session pass, `runSessionRecipientEnvelopePass`, over the per-Session collection. The
wake names no recipient: the collection's audience census alone decides who is owed, so
the membership history horizon, removal and recipient readiness keep their owners. An
offline daemon catches up from its cursor. When an existing Team or Group recipient's
Account publishes a ready binding, the Session envelope owner finds the collective
grants that already reach that Account and publishes the same `share` wake for
Sessions that owe it an envelope. With current-recipient writes enabled, the Session
tuple records `recipientContentPublicKeyFingerprint` for the verified X-Wing binding.
A recovery rotation keeps the classical Account content key and changes the signed
X-Wing binding. The post-commit wake, the per-Session collection and membership history
all treat a tuple for an earlier binding as repair work. Each protected fanout commits
the canonical X-Wing envelope and current fingerprint together under the Account and
Session fence. Delivery is
best effort and never holds the daemon cursor. A refused or failed pass leaves the
recipient `key_pending`, which a manager can resolve from the access editor or member sheet.

A client seals a Session key to someone else only when a key holder chose them. Before a
share reaches the Home, or at creation, the key-holding device names the Team or person in
`teamShareStatementV1` in the Session's shared metadata. Removing a person's direct access
withdraws their name. The statement is sealed with the same Session key it lets out, so the
two always belong together.

`teams/shareStatementV1.ts` owns the statement's shape and its one check. It knows nothing
about Sessions; a Session is its first user. What each path asks:

- The daemon delivers only when the statement names a Team. It does not compare that Team
  with the Home's current audience: the census already excludes removed Teams.
- The access editor's pass and the creation-time pass deliver to a person the statement names,
  or to the Home's audience once it names a Team. Someone it doesn't name shows as
  waiting for a share. Choosing that person names them first, then seals. People who got
  access before statements existed, including in 0.2, use the same action.
- When preparing history for a new Team or Group member, the App seals keys only for Sessions
  whose sealed statements name that Team. A Session carried over from 0.2 gets that statement
  when a key holder shares it with the Team.
- The App's own pass at start, on reconnect and after an Embed changes delivers to Embeds with
  a valid binding and waiting people named in the sealed statement.

Every path that seals a Session key the Home served to someone else first proves the key is
that Session's. The Protocol predicate `readSessionKeyBoundSharedMetadataV1` accepts only
bytes that decrypt into this Session's strict layout-1 shared metadata. The CLI opens such
keys only through `openSessionDataEncryptionKeyForReseal`: the daemon's Team delivery, a
direct grant, the creation-time recipient pass and the statement writer. The app applies the
same predicate through `readTransferableSessionDataKey` and
`openSessionKeyBoundSharedMetadata` on each of its reseal paths: a direct grant, a public
link, the share statement writer, the manager's current-Session pass over the recipient
collection, and membership-history preparation. The current-Session pass opens the key from
the served Session row, not from the hydrated key map. Each membership-history item carries
its Session's stored `metadata` and `metadataLayoutVersion`. An item without them, sent by an
older Home, is not resealed, and neither is an item whose key does not open that metadata.
The manager sees these Sessions as history this device cannot share (`sessionKeyUnprovenCount`).
This proves key possession, not who a person is. The Home stores the statement but cannot
forge it, so a forged wake for a private Session, or a Saved Secret, Workflow or Machine key
served as a Session key, seals nothing. Layout 0 proves nothing, because that layout accepts
any record. On the CLI, a layout-0 Session therefore keeps the manager path: a direct grant
falls back to the recipient's retained envelope, and the CLI error names
`session.access.layout.update` as the repair. The app moves a layout-0 Session to layout 1
once, through the same tuple owner as `session.access.layout.update`, before a direct grant
or its first current-Session pass seals the key. Membership history skips a layout-0 Session
until its owner's ordinary sync upgrades it.

Two residuals are accepted for 0.3 (`.project/OWNER-RULINGS.md`, 2026-10-31):

- The Home owns Team rosters, so an active Home can add a ghost member to a Session already
  shared with a Team and receive its key.
- A statement binds a key, not a Session's identity. While one person Team-shares a
  Session, or grants it directly, an actively malicious Home can answer with another
  Session's key and metadata under the shared Session's id. The statement is then written
  under the other Session's key, and the Home can release that key to a member it added.
  This needs an active Home and that person's share action, reaches one Session per share,
  and is not reachable from a database dump. The full fix seals each Session's identity into
  its metadata, with a backfill for existing Sessions; it is planned after 0.3.
  The same change will also bind owner metadata, which names a Session's Machine, to its
  Session.

Withdrawing access does not invalidate an earlier statement or binding for a recipient the
owner had chosen before.

A direct grant wakes every Manage holder through `sessionAccessGrantService.ts`, not only
the owner.

Fresh Workflow Step Sessions (development) carry the Run's frozen view Team
through the ordinary creation-time `initialAccess` writer. They omit
`primaryTeamId` except for `team_required`, which selects the existing Team
policy writer and its edit floor; the explicit grant never delegates permission
approval. Both physical CLI creators prepare collective E2EE recipients through
the shared pass and verified envelope helper before returning to runner startup.
They open the returned Session's standalone key, including on rejoin, rather
than sealing the proposed create key. Plain Sessions perform no key preparation;
unready or unverified recipients stay truthfully pending at the canonical collection.

Client surfaces (development). The mounted Collaboration/Access editor renders one
Session-scoped `Encrypted access` aggregate from the Home's own summary — it never
recomputes counts from grant rows, because a Team grant is one row and many Accounts.
Opening or refreshing the editor discovers current work, so an existing grant whose
member finished setup on another device is found without mutating that grant. The same
`createSessionDataKeyEnvelopeClient` transport serves default discovery, the explicit
`Show all recipients` diagnostic over `state=all`, and the preparation pass, so the
aggregate and the rows below it cannot disagree. Healthy audiences stay quiet, and the
diagnostic's healthy rows are requested only when a manager opens it.

Preparation is owned by its exact Home/Account/Session-or-membership scope and encryption
generation, not by the sheet that started it: closing the sheet detaches presentation
while the in-flight pass continues, and only a real scope or generation change stops the
next write. There is no durable job, progress store, or operation registry. Determinate
progress counts committed tuples against the Home's own actionable total (`pending +
invalid`), which only grows — the one final first-page recheck may reveal work committed
behind the cursor. That recheck now runs after every traversal, including an initially
empty first page with no writes, because an empty page proves only what the Home saw at
that instant.

In 0.3 development, equivalent overlapping Team/Group membership-page GETs share
only their parsed acquisition through the common pending-read owner. Each caller
still admits its own Home/Account lifetime and expected recipient. Membership,
recipient and opaque cursor identity remain distinct; PATCHes never join, and
issued or settled writes separate later reads even when the write outcome is unknown.
No completed page is retained by this sharing owner.

This makes preparation process-local but resumable: an app exit or interruption loses
only in-memory progress. A later pass derives the remaining work again from canonical
access, Account readiness, and missing or invalid tuples. Missing tuples stay pending;
invalid or locally unopenable tuples reach repair UI instead of being treated as absent,
plaintext, or unauthorized.

Member detail keeps the two server exception buckets separate all the way to the copy:
repairable caller envelopes get repair guidance, while permanently non-transferable
released Account-secret Sessions get an explanation and no futile repair instruction. A
locally empty failure set never erases either. An `incomplete` pass is remaining work
with a retry, not an error; `recipient_changed` refreshes the canonical membership before
anything is retried. Choosing to include existing history at member or Group-member
addition continues at that member's detail, where the same operation starts once.

Authorized Sessions whose content is still locked stay visible. `isUserFacingSession`
keeps a row whose access projection names the viewer as a recipient even when its
encrypted metadata cannot be read, and list and detail share one owner for the locked
title: a safe cached title is kept, and only its absence falls back to the translated
`Encrypted session`. Owners remain fail-closed there, because hidden-system facts are
layout-1 owner-private keys and are genuinely unknown when the owner view is unavailable.
Every locked, readable or blocked decision (list row, detail surface, Session info, route
data) reads the content fact through one UI reader,
`encryptedContentAvailability.ts#readSessionContentAvailability`: a plain Session defaults
to readable, while an explicit settled owner-metadata-unavailable shell stays locked even
when its Session content is plain. An absent E2EE fact is *unsettled* — never readable and
never a settled block. The list, exact-Session and socket readers keep the same blocked
shell while owner metadata is unavailable. In 0.3 development, an authenticated owner
payload the App cannot interpret sets `update_required`. A failed open still reports
`encrypted_content_unavailable`. A later successful read restores the Session view.
The device-local warm cache keeps the row's `encryptionMode` and last settled availability
(enums only, beside the decrypted row metadata it already holds), so a cold reload shows an
own readable Session as readable; an unsettled row persists nothing, and hydration
re-derives the fact.
In 0.3 development source, a successfully opened display can also persist a compact
display proof: a nonsecret fingerprint of its Home, credential, Account-currentness,
Session-key, mode, layout and recipient admission, plus its actual opened metadata
revision. A fresh compact list row must match that admission before reusing the display.
Last-known display at an older revision remains visible while the batch reader obtains
the newer revision; its opened revision stays unchanged until that read succeeds.
An observed remote revision cannot promote retained owner metadata from an older
revision; any held owner-admission witness must agree. Entries without a matching
proof hydrate through the existing batch reader. The cache retains compact work and
activity presentation, not full metadata, Agent state, request addresses or owner
continuation authority. Its display proof never establishes full-Session readiness;
mutations and controls still demand the authoritative full snapshot.
Cold-display cache leaves follow the same compact projection: usage recovery
keeps display state and authentication-selection kind, not profile or connected
Account identifiers; fork context keeps only its admitted presentation fields.
Memory-only request identity and Agent target remain absent from persisted
display. A rendered consumer that needs these private full-document facts must
request them through the existing scoped readers rather than infer authority
from a display leaf.

In 0.3 development source, the Account Follow candidate cache stores its
complete display projection, membership and Changes cursor as one Home- and
Account-scoped record. On web this covered record uses the existing IndexedDB
records store so it can exceed the Web Storage quota. Ordinary prepaint
memberships still load synchronously, and native coverage uses encrypted MMKV.
The existing envelope keeps E2EE projections encrypted and permits plaintext
only when every row is plain. Credential removal and Account replacement retire
the record. A missing or unreadable record, a Changes gap, or a changed pruning
floor requires a complete candidate read before the client can save new coverage.
Plain Sessions and Plain Accounts require no recipient-key collection: it settles
`not_required` before any recipient key work and the editor renders no encryption row.
An unavailable Account-owned layout-1 envelope can still lock a plain Session's
owner view until a later successful open.

Development Usage Coach evidence uses these same Session owners. Selected
transcript reads require readable Session content and transcript access under
the captured Home/Account authority; each message is opened through
`readStoredSessionMessage`. Host request identities are scoped opaque digests,
not retained prompt text. MCP witnesses retain binding/catalog IDs, revisions,
counts and window sizes, not configuration, native names or tool arguments.
These events remain Session-protected and are not copied into plaintext
accounting. Unopened rows and incomplete pages never establish complete private
model-request coverage. Coach suppressions live in Account JSON KV at
`workspace:usage-coach:suppressions`; Settings holds only the deliberate
`disabledChecks` and `modelSuggestion` preferences. A suggested digest becomes an ordinary approval-gated Automation,
whose existing owner protects its stored recipe and schedule.

The ordinary Account-backed Follow runtime now observes, hydrates, re-admits, injects,
and acknowledges exact source updates through the canonical Session runtime. In current
development source, restricted Runner Follow also has one consumed scoped source-key
carrier: the qualified producer opens only the physical standalone Session DEK, the
server rechecks the exact Follow/source/destination/Runner/Machine authority, and the
restricted runtime keeps copied source material only in process-local zeroizing custody.
That path remains unreleased and not live-verified. The creator-authenticated scoped
Runner-Machine key binding it depends on is implemented and verified on both sides
(see Machine metadata + daemon state above); the composed preparer-disconnect/
reconnect/revocation/cleanup journey is still required before activation can be
called complete. No loaded
Teams/Runner/native, cross-provider, or release validation is claimed complete here.

Board/System Records and Follow context reuse the Session encryption context and
ordinary Session DEK. First-class Home Discussions are being migrated to their own
resource DEK and grants, as described in [Home Discussions](#home-discussions-development).
Retained encrypted legacy Discussion bytes remain unavailable without recipient envelopes;
they are preserved without a rekey path or Session-key fallback.
External API request/result encryption is different: it is Lane 05's whole-Action
transport contract, using the optional Account API-credential material described above,
and does not create, return, or replace a Session envelope. The restricted Runner path
remains subject to the explicit unreleased and unverified boundary above.

Runner Connected Services remain development-only. Endpoint-native selections carry no
Account material. Account-backed and Team-resource selections are rejected before
activation and by the strict review manifest until Lane 10 supplies a scoped
Connected-Service broker producer. The runtime bootstrap rejects direct Connected
Account credential and configuration material; the creator never opens that material
for Runner delivery. The endpoint retains the ordinary purpose-scoped plugin capability
with no Account bindings. Built-in and external plugins use the same SDK authority;
this restriction concerns Account-secret custody, not plugin trust. Ordinary Session
and SDK Connected Account behavior is unchanged. The scoped broker integration and
loaded Runner journey remain unverified and are required before claiming support.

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
does not authorize search and does not weaken the Account/Session envelope
rules above.

### Account-mode transition status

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
migration paging and 8,000,000-byte whole-request budget, with no extra snapshot
count limit. The empty-only legacy PATCH still refuses populated history, and
declarative plugin Settings remain a separate unmigrated participant.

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
before cancelling an active Account-mode transition through the existing transition coordinator.
Its bounded staging cleanup finishes before the
Account is retired or any external object is deleted. If cleanup remains, both the
Home-administration and self-erasure routes return HTTP 409 with
`account_erasure_transition_cleanup_pending`; this step leaves the
Account's status and credentials unchanged, and the caller retries the same authenticated
request. Once cleanup is ready, erasure uses the existing disable/revoke, idempotent object
deletion, and then row deletion in committed steps. The first step ends every other
person's access, including Session, Artifact, Discussion, Machine and saved-secret grants
and public links; no content row is deleted before it commits. The [deployment erasure owner](deployment.md#account-erasure-03-development)
also checks retirement and dependency closure before retirement, then purges its
private graph in that first step, after blob deletion and before Artifacts and Machines.
Public-profile withdrawal commits with terminal disable before external object deletion.
Pending physical cleanup retains object locators while the public edition is already
withdrawn. An earlier transition-cleanup refusal leaves that edition unchanged alongside
status and credentials. Self-erasure records the admitted intent at retirement so the
existing retention sweep can resume the same erasure owner after interruption. The Home
deletes stored envelopes and objects by their server-owned locators without opening
encrypted content. An administrator erasing an Account still passes initial administrative
admission, and a later administrative retry requires current authority.

Every active Account-owned new-Session, development Project Open, Discussion or
new-Discussion draft participates in the incumbent atomic Account mode-transition
request. Existing-Session drafts do not participate: their envelope remains bound to the owning
Session. A missing or incomplete draft census, a revision mismatch, or a wrong target envelope
aborts the Account transition without partially changing the mode. The partially adopted staged
transition is not a second draft owner and has no draft-specific staging table.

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
without writing. The older empty-only PATCH ingress refuses populated Project rows.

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
carries `sessionId`, expected layout `1`, exact metadata and Agent-state versions,
the exact expected owner envelope, and the exact target owner envelope. The 0.3
development display extension also accepts optional target `ownerDisplay`, sealed
under the target Account mode from the already-open full owner document. It uses
the same owner-display semantic projector and needs no Session key or invented
shared document. The existing canonical request/signature includes this leaf.
The server
uses Account-first lock order and the existing Session tuple CAS/projector, changes
only the owner envelope and its display leaf plus canonical versions/cursors,
completes every Session
rewrite before the final Account mutation, and rolls the whole transition back on
conflict. It does not re-encrypt Session transcripts or change Session mode, keys,
sharing, lifecycle, or archive state.

That same update preserves validated current shared display bytes and outer
linkage, replacing the owner leaf or removing it when no producer was supplied.
An unavailable whole sidecar remains unavailable rather than blocking readable
full-content migration or its exact replay. Valid current display still requires
the exact target owner leaf on replay; malformed target envelopes or incompatible
target Account modes are refused. This is development source, not live release
certification.

The Session directive has no separate item-count ceiling. The existing canonical
8 MiB Account-migration request boundary limits the real transport payload, while
the server compares the complete owner inventory and commits all Session rewrites
inside the same Account-mode transaction.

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

## Terminal pairing authentication

Terminal pairing v3 and both Home QR v2 display directions protect Account content material with
the 32-byte secret shared through the QR code or deep link. The requester retains the secret only
in private pairing state. The relay sees neither that secret nor the derived encryption key.

Both flows derive an XSalsa20-Poly1305 key with HMAC-SHA-256 over a length-delimited transcript.
The transcript binds the suite, direction, receiver public key, and validity window. For terminal
pairing, the receiver public key also identifies the request at the relay. Home QR additionally binds
the pair ID and Home identity. Each seal uses a fresh random nonce. A recorded response stays
confidential if the receiver's X25519 private key is later recovered and the pairing secret stays
private. The envelope header identifies the root-bearing `HPV4` format. Its key derivation
uses the `happier/pairing/provisioning/xsalsa20-poly1305/v2` domain. The encrypted content profile is a one-byte marker followed by the 32-byte legacy
content scalar and the 32-byte Account content root. The requester stores the two keys together
in the existing Home credential. Plain Accounts use a one-byte token-only marker. A content-only
device whose credential predates the root must re-link from a trusted device with current custody.
Account Security and Account Devices both open the same re-link flow for the exact
Home and signed-in Account.

Current pairing clients distinguish unsupported envelope formats, failures to authenticate the
pairing transcript, and expired provisioning responses. When an approving CLI has a
pre-upgrade data-key credential without the content root, it reports `re_link_required`
and records that outcome on the bound Home pairing. The waiting requester sees the same
outcome. The embedded QR scanner offers a fresh scan. Finish the security upgrade in the
Happier app or sign the CLI in with the recovery key before requesting a fresh pairing code.
`auth request --json` persists the terminal's complete private pairing context for `auth wait`.
An in-flight request using the retired format needs a fresh pairing link.

The 0.3 Home QR and Account Directory X-Wing token writers are prepared
behind the shared Account Activation selector. The existing X25519 token box
remains the fresh writer while that selector is off. Activation selects the
variable-length X-Wing draft-11 OTHER envelope (tag `0x02`) for ordinary Home
bearer tokens. Both Plain and E2EE Accounts use a fresh requester key per
exchange. The existing out-of-band provisioning envelope keeps its 32-byte
X25519 recipient and its existing content material.

Home QR binds the full requester key into the existing pairing proof and uses
its SHA-256 commitment in requester-displayed invites. The Home only returns an
authorized response after checking the exact Home, pair ID and requester key.
That response carries the Home Account ID independently of the ciphertext.
The `qr-token` envelope contains the raw UTF-8 token and binds the Home,
Account, pair ID and Home-to-requester direction.

The Account Service signs the requester's full key in its Home login assertion.
The destination Home returns the linked Home Account ID with the approval
receipt and redemption result. A resumed requester checks that both agree.
The `home-directory-approval` envelope contains only the JSON `{ token }`
payload and binds the Home, Account and direction to the approval ID. An
exchange that the Home admits without interactive approval binds the signed
assertion signature as its exchange ID. QR `tokenEncrypted` uses padded base64.
Directory `sealedHomeTokenBase64Url` uses unpadded base64url. The pairing row
stores the full requester key, and MySQL widens that field to `TEXT`. The
Account auth request lookup keeps its 64-character index width by indexing the
full requester key's SHA-256 digest.

The authenticated pairing record or Directory approval binds the recipient
profile for an admitted exchange. When the activation selector changes,
requests that lack that admission use the fresh profile. The release claim
requires composed QR and Directory exchanges over the loaded public Home
transport.

The development UI preserves a terminal request across sign-in before an Account scope exists,
then binds it to the matching hydrated Account without renewing its expiry. Web pre-auth custody
uses tab-local session storage; native custody uses the existing pending-terminal storage owner.
Both platform adapters delegate claim, cancellation, and migration decisions to that owner.

V4 terminal links carry a Home descriptor while retaining v3 sealed provisioning. The descriptor's
Home identity and canonical URL remain the request target; the UI must never substitute the active
Home when a different loopback target is rejected by URL-selection policy. It retains the
target-bound request and reports the unavailable path instead of opening sign-in for the wrong Home.
First-time authentication to a different Iroh-only Home is not completed by this continuation fix:
it still requires descriptor-aware authentication-entry transport integration. Post-auth descriptor
approval does not establish that pre-auth capability.
The optional `machineName` in a V4 link is display text from the link's author, used to title the approval
screen. It identifies no Machine and takes no part in authorization.

Native-app QR pairing provides relay-independent authentication
because the secret travels camera-to-app. Web pairing cannot make the same guarantee against a
hostile self-hosted relay: that relay also serves the JavaScript which receives the secret, so the
web flow necessarily trusts its web origin.

The terminal-v3 provisioning union has one semantic owner and admits these material results:

- `tokenOnly` carries no Account E2EE material. The claim endpoint independently returns the new
  terminal bearer under claim-secret authorization, and the terminal persists a token-only
  credential without fabricating a secret.
- `dataKey` carries the exact 32-byte Account content private key. A data-key credential is validated
  against its own public key before sealing; a legacy recovery-secret credential derives the same
  content private key through the protocol derivation owner rather than a second formula. The
  terminal persists the data-key fields without collapsing them into a legacy secret.
- After recovery rotation, `rotatedContent` carries only the new 32-byte Account content root and
  the original 32-byte recovery locator. The Home checks the current Account binding when it
  accepts and when it releases this pairing response. The terminal persists the current root and
  locator after comparing them to authenticated Home currentness. The signed Machine
  acknowledgement verifies the exact current installation. Predecessor keys remain in the
  explicit recovery-history operation. Ordinary CLI Settings use current Account custody for
  both the outer Settings envelope and nested Saved Secrets. Warm reuse requires the exact
  custody and Account revision; refreshed bearers for the same custody can continue to share it.
  Historical Settings normalization can open retained snapshots through authenticated recovery
  history. Requester Action admission on such a daemon proves custody by matching the current root to
  `rotatedContentKeyFingerprint` through the canonical Account storage owner
  (`resolveCliAccountContentStorageForIdentity`). The stable predecessor `contentKeyFingerprint`
  plays no part, and the requester's Project rows open with the admitted root. Profile migrations,
  Account catalog writes, and Connected Account credential updates seal under the Home-admitted
  write rule.

The approver's persisted credential shape is the material authority: a keyed credential — data-key or
legacy recovery secret — yields `dataKey`, and a token-only credential yields `tokenOnly`. A requester
capability such as `supportsTokenOnly` is admission only: it may refuse an unsupported result but can
never choose or downgrade the material. Existing Account recovery credentials remain readable at their
own storage boundary, and terminal pairing still neither reads nor writes a raw or unbound legacy
response.

In 0.3 development, recovery-key login can acknowledge the content-root upgrade
after registering the same installation. It binds the current sign-in, Home and
installation to the recovery proof while the entered key is still in memory.
The Home verifies the current recovery-key signature before making that exact
Machine's slot ready.

For an admitted Plain Account, terminal approval requires the target Home’s Plain storage
feature (`encryption.plaintextStorage`); `e2ee.keylessAccounts` governs keyless Account
creation only, and the Home’s `evaluateProvisioningResponsePolicy` remains the admission
authority for `tokenOnly` terminal responses. If `encryption.plaintextStorage` is disabled,
the approver returns `plain_pairing_disabled` before issuance.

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
| `machine_only` | The linked Agent source is authoritative while reachable; server transcript readers expose no rows. | Not shareable; persisted import is required. |
| `server_partial` | The linked Agent source remains authoritative while reachable. An offline incomplete initial import is fenced at `acceptedThroughServerSeq`, and the UI may select that subset only while the matching public operation projection proves the same initial-partial fence. | Not shareable. |
| `snapshot_complete` | The Agent source remains live authority while reachable. Offline server reads are capped at `publishedThroughServerSeq` and require a complete publication tuple. | Shareable as a complete published snapshot. |
| `hosted` | The hosted transcript is authoritative; no External Sessions publication ceiling applies. | Shareable under the normal hosted-session rules. |
| `legacy_external_unknown` | Fails closed at sequence zero until the owner machine reconciles the row. | Not shareable. |

`legacy_external_unknown` has exactly one producer: the publication-authority migration (`20260723150000_add_external_session_publication_authority`) backfills every predecessor `direct:v1:*` Session into it, because those rows were created before any server-readable publication authority existed and nothing proves their server transcript is the complete conversation. Ordinary Sessions keep the `hosted` column default. Message count is never consulted — a partial predecessor import is exactly the row that looks non-empty — so a predecessor direct row with server messages also fails closed. The one transition out is the owner machine relinking the tag, which reaches the fenced `machine_only` reconciliation only while the row still holds no server transcript sequence and no publication tuple.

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

## Implementation references
- Client crypto: `apps/cli/src/api/encryption.ts`
- Session message format: `apps/cli/src/api/types.ts`
- Server message ingestion: `apps/server/sources/app/api/socket/sessionUpdateHandler.ts`
- Artifact/KV routes: `apps/server/sources/app/api/routes/artifactsRoutes.ts`, `apps/server/sources/app/kv/kvMutate.ts`


### Other stored-content bytes (0.3 development)

The server's `storage/storedContent.ts` owns lossless physical encoding for
SessionMessage and Session System Record envelopes, Session metadata and Agent
state, Machine metadata and daemon state, Automation Run results and Workflow
checkpoints, and Account settings snapshots. Canonical ciphertext is stored in
nullable byte siblings; read owners reconstruct the original domain envelope or
text before projecting it to clients. This does not decrypt content or add
server-side compression. Plain content and noncanonical historical spellings
retain their original representation.

JSON envelopes with only the ordinary encrypted discriminator and ciphertext
use JSON null alongside the bytes. Additional envelope fields, canonical text
serialization, and the Workflow cipher prefix remain in the original column as
a representation shell. Bare ciphertext text uses an empty text shell. Writers
clear the byte sibling when replacing byte-backed content with plain or
noncanonical text. The additive migrations do not rewrite historical rows.

Provider Account Usage History stores complete records with nested sealed
payloads, rather than root encrypted envelopes. Its payload remains unchanged;
it does not use a table-specific variant of the storage codec. The 0.2 upgrade
converter remains separately owned and consumes the same storage encoder for
the domains it converts. Old server binaries reading new byte-backed rows are
not a supported rollback direction.

Accepted Workflow authorization preserves the sealed `requesterAccountContext` through persistence and settlement. Review settlement reopens that requester-scoped custody; it never substitutes the installed Account. This unreleased 0.3 shape requires matching Workflow producers and readers.
