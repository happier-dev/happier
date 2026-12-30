# Encryption Transport and Wire Formats

[Encryption rules](encryption.md)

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

- Historical and generic non-message writers use version `0`; framed SessionMessage writers use version `1` as described in [SessionMessage content bytes](encryption-sessions.md#sessionmessage-content-bytes-03-development).

In current development source,
`packages/protocol/src/crypto/sessionDataKeyBundleV0.ts` owns AES bundle
framing for versions 0 and 1, the 12-byte nonce and 16-byte tag boundaries, and
the existing serialized JSON value format. `packages/protocol/src/crypto/sessionDataKeyBundleWebCrypto.ts`
owns the shared browser WebCrypto seal/open implementation. This extraction leaves
the version-0 wire bytes unchanged.

The UI's `AES256Encryption` and browser AES wrappers consume those owners while
retaining the generic native string-cipher adapter and native-worker batching
path. New SessionMessage encryption uses the native byte-AES path described in
[SessionMessage content bytes](encryption-sessions.md#sessionmessage-content-bytes-03-development). The CLI's data-key adapter retains synchronous Node AES-GCM and delegates framing and
serialization to Protocol. These are platform adapters, not separate bundle
formats; the shared open result distinguishes authenticated content, unsupported
framing, authentication failure, and authenticated invalid JSON. This describes
development implementation ownership, not released SDK availability.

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

## Encrypted push content (unreleased 0.3)

Owner: `packages/protocol/src/push/encryptedPushContentV1.ts`, applied by the CLI push
sender at `apps/cli/src/api/pushContentProtection.ts`.

- **Shape.** A push keeps routing ids (`serverId`, `accountId`, `sessionId`, `requestId`,
  `turnId`, `runId`, `kind`, `type`, `topic`), navigation-only facts (`url`, `page`,
  `machineId`, `artifactId`, `permissionId`, `primarySessionId`, `updateKind`,
  `pluginNotification`, `activityEvent`), the action `categoryId`, `mutableContent` and generic
  visible text in clear. The fields a tap routes from also stay clear: for `account_notice`,
  `plugin_session`, `guard_stop_warning`, `home_check` and
  `connected_service_credential_health` pushes, every key of that topic's schema in the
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
  plaintext state to the Home by default. With `encryptedContentOnly`, the CLI
  sends remote updates only if the Home advertises background wake as its
  selected mode. Otherwise the Live Activity updates locally. Wake
  `contentState` is the status-only projection, and
  `encryptedContentStateV1` (domain `live-activity-content`, bound to
  `serverId`/`sessionId`/`requestId`/`type`) carries the full state, which the app opens
  with the Account-notice purpose key. The Home forwards the sealed state only to
  targets whose preview ceiling is `include_preview`.
- **Golden vectors.** The Protocol test and the Swift and Kotlin reader tests
  consume `packages/protocol/src/push/fixtures/encryptedPushContentV1.json`.
  Live Activity vectors live in `liveActivityEncryptedContent.test.ts`.

## Encrypted socket RPC routing (v0.3 development)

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
`RPC_UPDATE_REQUIRED`. A runner can return a plain typed refusal before it
authenticates the request and obtains its call id. After authentication, runner
results and errors use the bound encrypted response. For an admitted Session
`abort` with no registered runner, Home can settle the current usage-limit turn
itself. The client accepts Home's empty transport acknowledgement as success for
that Stop. Plain-mode RPC and reserved server-origin Session start, Action API,
Automation reply-handoff, Machine access-loss, and Local Services preview
admission methods retain their existing plain transport and inner-envelope
contracts.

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
physical ciphertext storage uses [`contentBytes`](encryption-sessions.md#sessionmessage-content-bytes-03-development). For an E2EE Session:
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

For a published `dataEncryptionKey` bundle, clients first open the envelope with the appropriate recipient material, then use the recovered data key for content. A failed envelope open never authorizes an Account-key fallback; the historical absent-envelope reader is owner-only and is described under [Recipient key delivery](encryption-sharing.md#recipient-key-delivery-development).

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
