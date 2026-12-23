# Embedded sessions (0.3 development)

The embed development contract puts Happier's real Session transcript, composer,
tool cards and approvals inside a host application's iframe. This is unreleased
Developer Preview work. The contract below describes the current implementation
target; it does not certify the composed browser journey or package publication.

The approved owner is
[Embed v1](../.project/plans/2026-09-24-embeddable-happier/04-embed-v1.md).
The public developer guide lives at
[`apps/docs/content/docs/extending/embed.mdx`](../apps/docs/content/docs/extending/embed.mdx).

## Credential and authority ownership

An embed is a parent API Token with an attached `EmbedConfigV1`, not a separate
credential type. Its grant owns allowed browser origins, Send, optional Approve,
model and permission-mode restrictions, and bound Session creation. Configuration
owns appearance, control visibility, listing organization and the choice to show
a new-chat composer. Hiding a control never revokes the corresponding API authority.

The host backend keeps the parent credential. It authenticates its own user and
checks that user may open the selected Session before minting a short-lived child.
The browser receives only that child and, for E2EE, sealed Session material. A
Session child names one Session and drops creation and listing authority. A
new-chat child only creates on the grant's bound machine and Agent, in a managed
directory with the bound placement; it cannot read or send to existing Sessions.

Managed Sessions stay folder-less in Project membership and lookup. Their physical
workspace remains the address for Files, terminals and source-control state; that
address does not establish Project membership for the Session.

Send includes answering Agent questions. The grant owner also admits the exact
`session.user_action.answer` id independently; that id never grants
`session.message.send`, and a child cannot widen its parent's Actions.

The parent grant controls which Sessions the key holder prepares for Embed. An
unset target covers all Sessions the Account can access. When it names
Sessions or Machines, child credentials stay within those targets. For a scoped
parent, new chat requires the bound Machine in the same grant. Configured folder
and tags are listing defaults. The backend authorizes each host user before
requesting a Session child.

For a new chat, keep the issued child-to-host-user association until the backend
has checked the credential request. Pass the child's id as `requireCreatedBy`
when exchanging it for the Session child. The token owner verifies Session
creation attribution at mint time. A browser-provided Session id or
`onSessionCreated` notification alone does not authorize that exchange.

The host callback receives `sessionId` when opening a Session, the frame's
`embedPublicKey`, and a `reason` (`initial`, `expiring`, `rejected`, `open` or
`created`). A `created` request also carries `createdByTokenId`; the backend must
check it against the child associated with that signed-in host user before using
it as `requireCreatedBy`. It is an attribution claim, not a browser credential.
Keep the SDK result's `tokenId` on the backend for this association. Return only
the bridge credential fields (`token`, `expiresAt`, and optional `sessionKey` and
`sessionOptions`) to `getCredential`; its strict schema rejects extra fields.

The SDK helpers are thin compositions over existing token, spawn and listing
owners. Creation keeps the incumbent request identity across retries. Folder/tag
listing uses saved organization unless explicit folder/tag overrides are supplied,
and requires a resolved filter; tags match ANY. A host must still apply its own
per-user visibility rules to the results.

## Frame and bridge boundary

The host package mounts `/embed/session/<id>` or `/embed/new` on the Happier UI
origin. The bridge uses a strict V1 envelope, frame identity and request sequence.
The public `ready` handshake may use `'*'`; credential-bearing `init` must use
the exact Happier origin and transfers a MessagePort. Subsequent messages use
that port. Source, origin, identity and payload validation are all required.

The frame performs one token-self request before deciding whether to admit a
credential. It checks the browser-supplied immediate parent origin against
`grant.origins`, and every `location.ancestorOrigins` entry where the browser
exposes that API. A refused origin receives `origin_not_allowed`; no Session read,
subscription or mutation follows. There is one origin store, the token grant.

The server UI owner (`enableServeUi.ts`) enforces `object-src 'none'`,
`base-uri 'self'`, `form-action 'self'` and `frame-ancestors 'none'` for app HTML,
including SPA fallback responses. The exact `/embed/` path prefix remains framable.
The built-in `/mcp-app-sandbox.html` has its own response policy so the app can
embed it with an opaque sandbox origin. The webapp nginx deployment projects
these same policies. The full strict app policy is Report-Only while runtime
JSON Schema compilation is being replaced; strict script enforcement is pending.
`/embed/preview` must remain framable
for the same-origin Settings preview. Its guest takes `configure` from exactly one
sender: its same-origin parent frame on web, or the app's WebView engine (injected host
messages) when native Settings loads the route from this Home's web app. Once listening
it sends the bridge's `state` message and Settings answers with the current
configuration. The preview renders the real embedded parts (standard layout, transcript
rows over a read-only sample source, the real composer) with local no-op interaction; it
holds no credentials and makes no requests.

### What the browser check protects

The browser supplies `event.origin`; the parent cannot forge an allowed origin.
An arbitrary page can load an embed route, but that route has no Session authority
until a child is handed in and admitted. A stolen child cannot be used through the
frame from a disallowed parent origin.

Origins are a browser restriction, not protection against server-to-server misuse
of a stolen bearer. That misuse is bounded by the child's grant, target and expiry.
Keep credentials out of URLs, logs, persistent frame storage and host bundles.

Browsers without `location.ancestorOrigins`, including Firefox before version 148,
leave the frame able to check only its immediate parent; it cannot establish an
all-ancestors anti-clickjacking policy there. See the current
[browser compatibility data](https://developer.mozilla.org/en-US/docs/Web/API/Location/ancestorOrigins#browser_compatibility).
The dashboard must enforce its own framing restrictions, for example:

```http
Content-Security-Policy: frame-ancestors 'none'
```

The [CSP framing directive](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors)
applies to every ancestor. If the dashboard intentionally supports framing,
replace `'none'` with its own
explicit trusted ancestor policy. This header belongs to the dashboard response,
not to the Happier iframe response. Review any reverse-proxy CSP or
`X-Frame-Options` policy: an inherited framing denial on `/embed/` prevents the
embed and preview from loading. Cloud header checks after deployment are release
validation, separate from source-level server tests.

## Encryption and host trust

Plain Sessions carry no transcript key. The SDK opens the standalone key for an
E2EE Session and verifies it against the Session’s layout-1 shared metadata.
Account-secret-keyed Sessions and those with layout-0 metadata return
`session_key_not_transferable`.

The owner's signed-in Happier app delivers current Session keys to an Embed when it
starts, reconnects, or saves the Embed. It does so only for a key and targets the owner
proved ([encryption](encryption-sharing.md#embed-key-handoff-development)). An in-scope Session
awaiting its key returns `session_key_pending`: the owner has to open Happier.
Carry the code through the host credential handler.

For a Machine target, Happier uses the Machine ID only when the sealed owner
record names the Session being delivered. A Session without that binding can
still be selected by its Session ID. Switching through plaintext drops the
binding and keeps the rest of the owner record.

An Embed key made before these proofs, or before the owner replaced their recovery key,
still opens supported retained Sessions but receives no current Session keys, however
long it waits. The Embed's settings page asks for a new key. Changing an Embed's targets
needs the app or a computer that holds the Account's keys; elsewhere it is refused with
`embed_session_binding_required`. A direct SDK credential with current Account material
opens current Session envelopes. It reports `session_content_locked` when the
Session remains protected by an unavailable predecessor root.

The E2EE frame generates an X25519 pair in memory. The backend SDK opens the
Session DEK with the parent credential's content access and seals it to that frame
key using the canonical 105-byte `EncryptedDataKeyEnvelopeV1`. It separately seals
the bounded composer-options projection. In the normal handoff, the host page
transports opaque blobs without receiving the DEK or opened owner metadata. Session hydration
and model/config options still use their existing canonical owners.

The current permission mode is disclosed only when the child grant allows
`session.permission_mode.set`; the current model is disclosed only when it allows
`session.model.set`. These controls use a grant-filtered snapshot refreshed at
credential minting. The frame shows its own validated, acknowledged changes;
changes made by another client become visible at credential renewal or reload.

Both the credential-serving backend and active host-page code are trusted. The
backend’s `hapc` can open compatible Session content within its grant. The
opaque handoff avoids plaintext disclosure during ordinary pass-through, but the
credential endpoint accepts the recipient public key from the host page. An
authorized hostile host script can supply its own key and open the returned
Session key and options. The handoff does not authenticate the recipient as a
Happier frame or protect against a compromised host page. Use a dedicated Account
whose content you trust the dashboard backend and page code to access.
Revocation ends future credential access and cascades to
children; it cannot recall keys or content already disclosed.

Plain in-frame new-chat creation sends the preserved draft after the Session
credential exchange completes. An E2EE new-chat credential request returns
`session_key_not_transferable` before child issuance. Open an existing Session
in the Embed to continue an encrypted conversation.
See [Encryption and data encoding](encryption-sharing.md#embed-key-handoff-development).

The runner webhook acknowledges physical launch, not native Agent Session open.
Managed startup keeps the original operation's review, cancellation and failure
custody until the tracked runner attests native open; a committed Session row or
webhook alone must not become a successful creation response.

## Presentation, lifecycle and styling

The embed consumes the canonical chrome-less Session presentation and Session-scoped
app sync. It must not bootstrap Account settings, use a user-scoped socket, read
stored app credentials, or compete with the Session transcript or capability owners.
The Session detail response owns the frame's capability projection; shared room
updates cannot replace it with another viewer's access.

If reconnect repairs the Changes cursor during initial admission, the frame waits
for the replacement Session snapshot before becoming ready. Credential retirement
cancels the outstanding reads. The Changes reader checkpoints only after the
replacement snapshot is applied.

Model options come from the scoped credential's grant and `action.options.resolve`;
the optional Account Team credential catalog is not discovered in the frame.

Native resume identity stays in private owner metadata. Its absence from a scoped
frame means eligibility is unknown, not that the Agent cannot restore context.
An inactive frame with Send authority keeps the existing composer. Its first send
requests resume through the existing `session.open` Action before submitting the
message. That Action retains its own authority checks: a Send-only grant can be
refused with `credential_scope_denied`, which preserves the draft through the
existing error surface. The status line offers Resume only when the frame's grant
also admits `session.open`. A granted resume reaches the daemon's private owner facts.
The owner app still uses its readable metadata to reject a known unsupported
continuation. API-token Action transport preserves validated HTTP refusal codes,
including `invalid_token` after revocation, without retrying or acknowledging input.

Home protocol discovery uses the public `/v1/features` projection through the
frame's scoped transport, without credentials. Session-bound credentials do not
grant access to the Account-only `/v1/features/authenticated` descriptor; a failed
discovery must not be treated as pending-input protocol support.

Approval inventory refresh belongs to the admitted Session scope and runs
independently of transcript/composer readiness. The first turn does not wait for
that inventory; approval decisions still require their own current authority.
Session change pushes refresh the same inventory owner, and credential retirement
stops it and aborts its requests. Refresh failures use the existing sync error and
retry handling rather than withdrawing message admission.
Exact-Session approval lists forward the Session-id selector to the existing
indexed Artifact query and retain strict header/body correspondence checks.
Account-wide lists omit that selector; legacy classification coverage handling
remains with the Artifact store.

The latest requested target controls credential admission. Superseded credential
results are dropped, old Session scopes are disposed before replacement, and
`destroy()` closes the port and removes the frame. `session.created` reports a
fact; it does not override a host's later `open()` request. Credential refresh or
grant edits use the same host credential callback and preserve the draft on a
reconnect; a failed re-mint is an error, not wider fallback authority.

`EmbedStyleV1` maps to the app's theme owner: color roles, typography, font-file
URLs, text scale, radius, density and part radii. Defaults come from Happier;
saved configuration is overridden by host runtime style. Runtime style changes
must repaint without remounting the Session subtree. HTTPS font files are supported
by the contract (loopback in development); CSS stylesheet URLs are not. Failed
font loading falls back to the Happier family.

Saving presentation or appearance wakes open Session viewers through the parent
token's existing socket room. Each frame refreshes its authenticated token-self
configuration in place, preserving its Session, draft and host style overrides.
Equivalent saves and label-only edits emit no configuration wake. Socket admission
and reconnect send the same content-free wake to recover changes missed while
disconnected; there is no presentation polling or credential re-mint for a save.
The pre-Session new-chat page has no Session socket: host `configure()` is live,
and saved defaults are read again at ordinary credential renewal.

The wire style requires `v: 1`; the host package's `EmbedStyle` accepts an omitted
version and adds it at the bridge boundary. For React, `style` configures the
inner chat; `containerStyle` and `className` only size and style the host container.
The DOM handle exposes `open(sessionId | null)`, `update({ title, ui, style })`
and `destroy()`; a null target selects the granted new-chat flow.

Raw CSS, selector injection and generated React Native Web class names are not a
styling API. Presentation overrides may hide attachments or a model picker but
cannot widen the grant. Attachment upload, retry and previews use the Session-bound
transfer owner. Arbitrary workspace-path and generated-file downloads are outside
the v1 contract.

### Session-bound attachments

Opening the OS file picker inside a standalone third-party embed frame is an
explicit Action-parity exclusion. Selecting local files remains a human UI
interaction; agents attach files through the existing attachment Actions instead.
The frame is not a recipient of connected-app reverse dispatch. This exclusion
does not add a frame recipient identity, extend `ComposerRef`, or change attachment
admission and transfer ownership.

`sessionAttachmentTransfers.ts` selects the Session-bound carrier supplied by the
current embed sync scope. It uses the existing encrypted Session RPC transport and
chunk/finalize/recovery owners, without acquiring a Machine carrier or Account
key. Ordinary Account uploads retain their Machine carrier.

The hosting Session registers only `session_attachment_upload_v1` uploads on the
existing eight `daemon.transfer.*` lifecycle methods. Their canonical RPC admission
is `session.message.send`; the daemon binds the upload to its real Session directory,
not a caller's `workingDirectory` or `workspaceRootPath`. Other upload kinds remain
unavailable in that namespace.

Finalization issues a strict `{ v: 1, sessionId, id }` attachment handle. The existing
`TransferSessionStore` retains the issued file association for the hosted Session's
lifetime. Message metadata and draft retries carry the handle unchanged. Previews
use `session_attachment_download_v1` with that genuine handle through the same
bounded preview sink/cache; arbitrary file paths and fabricated handles are refused.
The ordinary Account view can also preview these handles over its existing Session
RPC transport. Session disposal retires issued-handle authority and staged transfer
resources, without deleting successfully finalized files. Handles are process-local;
after the hosting Session is restarted, an old handle is unavailable.

## Validation and availability

Owner-level RED/GREEN checks establish specific contracts, not overall availability.
The approved composed journey must exercise plain and E2EE Accounts, host-side
authorization, creation/retry, key exchange, attachments, approval, switching,
refresh, revocation and an origin refusal on the loaded development stack.

`@happier-dev/embed` is a private workspace Developer Preview package. External
publication requires approval. A script-tag/npm-CDN example becomes actionable
only after publication; do not present it as an installation path beforehand.
Physical mobile browsers, cloud nginx headers after deploy, npm publication and
physical-device preview checks belong to the named release checks in the approved plan.
