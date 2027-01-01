# Encryption Keys, Credentials and Recovery

[Encryption rules](encryption.md)

## Device-local secret sealing

Device-local sealing is deliberately separate from account encryption:

- the CLI/daemon owns one private key file at
  `~/.happier/device-local-secret-key.json`;
- the file is created once with publish-if-absent semantics so concurrent daemon
  startup cannot replace another process's key;
- the device-local key, capability files, and protected machine-local records use
  `apps/cli/src/utils/fs/protectedLocalState.ts`. On POSIX, the owner creates keys
  in an owner-only directory with file mode `0600` and checks ownership and
  permissions on read. On Windows, it applies and verifies a protected directory
  DACL for the owner and `LOCAL SYSTEM` through
  `packages/cli-common/src/fs/windowsProtectedAcl.ts` and checks file DACLs on read;
- the Home-profile sign-in file (`access.key`) uses the credential store. It is
  written atomically with file mode `0600` under a `0700` directory on POSIX. On
  Windows it inherits the permissions of its profile folder;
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
exposure. In 0.3, you can replace the Recovery Key in Account Security to derive
future keys from a fresh secret while keeping access to historical content.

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
carrier is described in [Machine metadata and daemon state](encryption-machines.md#machine-metadata--daemon-state). Session-targeted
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

### Account signing enrollment storage (unreleased 0.3)

The PostgreSQL, MySQL and SQLite schemas reserve five nullable Account fields
for the ML-DSA-65 signing key, draft-11 X-Wing recipient, two proofs and the
signed predecessor installation cohort. Existing Accounts start with all five
fields unset. The incumbent Ed25519 public key remains the Account locator.
The internal admission owner verifies the incumbent and possession signatures
against the exact Home, Account and cohort under the Account mutation fence.
A Plain Account with a recovery key fills the signing key alone and leaves the
other four unset until it turns encryption on.
Noble supplies pure, hedged ML-DSA-65 and loads on demand. Clients enroll with
`PATCH /v1/account/encryption`. The Home activates the Account's current
write policy after enrollment and reader readiness are complete.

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
refusal. The typed password, its wrapping key and the backup text stay inside the
confirming app; with a password, the Home receives the authentication key derived
from it.

The recovery key remains the Account’s root credential and can still recover a
forgotten password. Someone with a copy of the key can use password recovery before
rotating. Rotation protects against a copy of the previous key when the owner completes
rotation first.
The same Account transaction records the Account-scoped write-policy transition.
The Settings transaction checks the signed credential epoch under the Account
fence. A request authenticated before rotation cannot commit under its retired
epoch, even when the Settings version still matches. Composed Settings writes
use the same check.

After rotation, explicit browser password and recovery-key sign-in to an
encrypted Account use the ordinary Home token to verify and open the signed
recovery history. A Recovery Key sign-in to a Plain Account can defer this read
until the device turns encryption on or opens the re-encrypted Account. If the
history is unavailable when opening, the device keeps its sign-in and can retry.
The client retains its original Account content key for existing identifiers
and Directory labels. The successor X-Wing binding remains current for
protected writes. With the protected writer active,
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
Background list and snapshot reads use current custody. When an encrypted
Session is waiting for key delivery, the owner's App can verify the exact
Session and refresh its own key envelope from recovery history. Delivery uses
the refreshed envelope and the existing share. The CLI uses ordinary Home
sign-in during explicit tagged backup recovery to open original Directory label material. The UI and CLI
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
delegates custody, so it does not refuse there. On a Machine another person owns, a
token brings no sign-in. The daemon runs its `action.invoke`
with an executor built from Home's signed permission for that one call, never with the
owner's executor, settings or plugin choices (`isGuestApiTokenActionCustody`), so Home
judges every read and write as the token's person. While the owner's Account is
encrypted, or the daemon can't tell, it refuses `action.invoke` and the token's Local
History reads with `requester_account_context_unavailable`, because Home's word alone must
not run code there or read out what the owner's Agents did. On a plain owner's Machine
those reads use only the Machine's own history store. Other Actions' local work and Session
starts choose their folder and system user from the sign-in, so the packet handler still
refuses them before it opens the request, with the same code
(`rpc/handlers/externalAction.ts`).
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
Account content, still go there. The executor checks requester key custody
(`readRequesterActionCredentialRefusal`) before it invokes a plugin Action or
resolves plugin options. The same refusal applies to a plugin Action called
through a built-in Action such as `wait`. Finding the Action still works. On another person's Machine the daemon's packet handler refuses the call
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
root before it projects any key (`hasProvenRemoteAssistantConnection`), using
the saved connection proof or its held profile proof as appropriate. A missing
or wrong proof, including one written for another token, refuses encrypted
content access.
Residuals: a content-root rotation retires every proof, so the person allows the
connection again; and a dishonest Home can keep presenting an old proof after the
person turns the consent off, until the token is revoked.

With the consent, on an encrypted Account, the same rule lifts the refusal only
when all three hold: the signed grant carries the consent, the root's Account owns
the Machine, and the call holds token content custody. A consented call gets that
custody only when the daemon's installed Account matches the requester and
`admitOwnAccountAction` can read that Account's active installed keys and verify
the assistant connection proof. The daemon then uses a copy of its installed Account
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
The events a connection subscribes to read their content through the same signed
calls (`apps/server/sources/app/api/routes/mcp/remoteMcpEvents.ts`), so the same rule
decides. Without the consent, or with no such Machine online, the event goes out with
ids, outcome and link only.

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

- `Account.encryptionMode` stays the sole Plain/E2EE authority. Password authentication
  and proof use one mode-qualified strict union
  (`packages/protocol/src/auth/accountPasswordCredential.ts`) and reject credentials
  that cannot be read in the persisted mode. For an active Plain Account, the existing
  mailbox reset can replace an unreadable credential after verifying the linked email
  identity and credential revision. It uses no material from the old credential.
- For both modes, the client validates the entered password and derives an Argon2id13
  root locally. The current development profile takes three passes over a 64 MiB
  working set. The client refuses weaker parameters and derives independent
  authentication and wrapping keys from the root with separate domains.
- A **Plain** Account stores a `password_verifier` with the KDF parameters and the
  Home's salted scrypt verifier over the derived authentication key. Successful
  password sign-in issues a token without transferring any Account key. An
  existing Plain Account can enroll after mailbox verification using its
  registered signing key or, for a keyless Account, a linked sign-in provider.
  Key proof uses the existing one-time password mutation challenge bound to the
  Account and the prepared credential.
- An **E2EE** Account also stores the existing recovery secret wrapped with
  AES-256-GCM. Canonical AAD binds the envelope version, purpose, Account signing
  public key, and exact KDF and cipher parameters. The Home receives only the
  authentication key, plus the encrypted envelope when setting the password.
  The typed password, password root, and wrapping key stay on the client.
- Public prelogin returns bounded KDF and routing facts in both modes. Unknown
  addresses receive deterministic per-mailbox decoys drawn from the writer-profile
  distribution. Both rate-limited sign-in routes verify the derived authentication
  key. The E2EE unlock releases the envelope and expected Account for the existing
  Key Challenge V2 and `{ token, secret }` credential.
- Native-password currentness binds the existing `AccountIdentity.id` and credential
  revision together. Removing and re-enrolling the same email creates a new identity
  lifetime, so revision reuse cannot revive an old reset, first-key proof, verified
  login snapshot, or delayed password provenance. Sign-in-email verification also
  binds that identity lifetime and its expected address. These checks reuse the
  identity lifecycle; they add no credential generation or history table.
- Password creation, change, reset, and removal mutate only the credential row. They never re-encrypt Session or
  Account content, never alter signing or content keys, and never introduce a second
  recovery secret, recovery format, or disclosure surface. The recovery key remains the
  E2EE recovery authority; email alone cannot restore lost E2EE data.
- The live Account-mode transition remains the incumbent one-shot migration owner. It
  converts Account-owned data; existing Sessions keep their storage mode. When
  a password credential exists, its request carries the prepared target credential and
  exact source revision, never a raw password. Plain-to-E2EE uses the existing
  `email_password` step-up to prove the current authentication key. The client uses
  that same entered password to prepare the encrypted
  envelope, so the existing password continues working after conversion. E2EE-to-Plain
  consumes the existing password-mutation Key Challenge bound to both the target verifier
  and canonical migration digest. The finalizer replaces the credential and flips
  `Account.encryptionMode` in the same transaction; passwordless transitions keep their
  existing request.
- In 0.3 development, Account conversion moves plugin Settings, Account KV and
  Collection rows in the same transaction. The conversion device opens and
  reseals the existing envelopes. It converts marked 43-character Collection
  identity tags in row IDs, projections and exact string values in private row
  content. Ordinary canonical digests and HMACs remain stable. Tags that use
  other tags as components derive from the Plain form of those components.
  Collection tags use the original Account content key across Recovery Key
  replacements. A device with only the current content root obtains that key
  from the authenticated predecessor history.
  A queued plugin webhook payload must finish processing before conversion
  (`plugin_webhooks_pending`).
- In 0.3 development, whole-Account conversion enters `settings.invoke` at
  `account.encryptionMode` with `account_encryption_mode_convert` and the target
  mode. Settings and Agent calls share
  `apps/ui/sources/sync/ops/account/convertAccountEncryptionMode.ts` for inventory,
  proofs, upload custody and that one-shot transition. Declaration-owned
  Ask-first approval precedes preparation; Action inputs contain no credentials,
  keys or prepared migration payload.
- Both branches share one password-text acceptance contract: well-formed Unicode scalars
  only (unpaired surrogates rejected), a 15-scalar minimum, a 1024-UTF-8-byte ceiling,
  and no silent normalization, so every platform derives from the exact entered bytes. The device applies this
  contract before derivation for sign-in and password setup, change, and reset.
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

## 0.2 legacy-secret Account recovery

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
registers an unencrypted Machine and saves the typed key's material as historical, for
older encrypted content. If this computer already keeps the Account's keys as historical,
it goes on without a question ([Account mode admission](./encryption.md)). Otherwise it asks once;
`--keep-encryption-keys` gives that yes where nobody can answer.

An installed Restricted Machine credential makes CLI recovery-key sign-in
return `restricted_machine_recovery_key_login_unavailable` before requesting a
challenge. The refusal covers `auth recovery-key login`, `auth login --key`,
and Account Service key sign-in from `setup` or `auth service use`. The
installed credential stays in place.

## Native file sharing and recovery-key backups (v0.3 development)

Native file exports share through one cache owner. Downloads, artifact and diagnostics
exports, workflow and theme documents, usage exports, voice history, runner packages,
and recovery-key backups write unique files under the app's private `happier-downloads`
cache. Captured usage images are copied there before sharing, then the original capture
is released. The owner grants the chosen recipient read access and reports whether the
shared file must remain readable: Android retains it after chooser handoff because
chooser completion does not establish that the recipient finished reading; iOS removes
it after the share sheet finishes. Failed, canceled, or unavailable handoffs attempt
cleanup; sharing and cleanup failures remain visible in the app logs.

Exporting a recovery key writes a plaintext backup. On Android the App uses the
document picker to save it and removes its temporary cache copy when the save
finishes. The saved backup stays where you put it. For other Android exports sent
through the share chooser, the cache owner retains its copy because the chooser
does not report when the recipient finishes reading.
