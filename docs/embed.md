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

A visitor sends with a child of the owner's token, but is another person. When Home admits a message
that arrives with such a child, its receipt says so (`sentByEmbedVisitor`), whatever the message says
about itself. The turn then names nobody and has at most a collaborator's rights: it doesn't change or
read what belongs to the owner's Account outside this Session, use the owner's hosting account or commit
in the owner's name. The same holds for turns the Agent starts afterwards by itself, until the owner
types. The first message of a new chat counts too, when the visitor's Machine passes it on. An Embed
that names its permission modes gives its visitors those; with Any mode a visitor may choose every mode,
full access included. The limits above hold in each. Removing the Embed from a key ends its visitors'
credentials; remove it when no new chat is just starting. A turn that stopped at a usage limit isn't
continued for a visitor; they send again. The message still shows the owner's Account as its author. The
owner's other API tokens, also the Embed's own key in the host's backend, speak for the owner. The turn
rule is in [Session collaboration](session-collaboration.md).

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
the bridge credential fields (`token`, `expiresAt`, and optional `sessionKey`)
to `getCredential`; its strict schema rejects extra fields.

The SDK helpers are thin compositions over existing token, spawn and listing
owners. Creation keeps the incumbent request identity across retries. Folder/tag
listing uses saved organization unless explicit folder/tag overrides are supplied,
and requires a resolved filter; tags match ANY. A host must still apply its own
per-user visibility rules to the results. On an encrypted Account,
`embed.createSession` works for an Embed whose owner signed its rules; an older one
returns `client_required` and needs a new Embed. For `embed.listSessions`, Home
applies the organization filters and paging to Sessions the parent key can still
read and for which it has received a Session key. The SDK opens the titles in
that page. A visitor credential can open only its own Session and cannot list.

An encrypted listing page costs two requests, the parent's own rules and the list,
and one exact Session read per returned ID, up to 50 at the default page size and up
to 200 at the maximum. The first page can also need a credential bootstrap. A pinned
Session comes once, at its own place, so a page never exceeds its limit. An empty
page can still have a next one. The exact reads share
Home's default limit of 600 per minute per network address. If an exact read is
rate-limited or the SDK can't open its key or title metadata, that row carries
only its ID. The page keeps its continuation. A missing Session, refused read,
or pending Session key leaves no row.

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

Plain Sessions carry no transcript key. An Embed key carries no Account key.
The SDK opens the Session key sealed to that Embed and verifies it against the
Session’s layout-1 shared metadata.
Account-secret-keyed Sessions and those with layout-0 metadata return
`session_key_not_transferable`.

The owner's signed-in Happier app delivers Session keys to an Embed when it
starts, reconnects, or saves the Embed. It does so only for a key and targets the owner
proved ([encryption](encryption-sharing.md#embed-key-handoff-development)). An in-scope Session
awaiting its key returns `session_key_pending`: the owner has to open Happier.
Carry the code through the host credential handler.

For a Machine target, Happier uses the Machine ID only when the sealed owner
record names the Session being delivered. A Session without that binding can
still be selected by its Session ID. Switching through plaintext drops the
binding and keeps the rest of the owner record.

Replacing the Account recovery key withdraws each Embed key and its visitor
credentials in the same transaction. The saved Embed settings remain visible to
the owner. Visitors see the existing unavailable state until the host updates its
key. In the Embed settings, choose **Create a new key** to issue a fresh key for
the saved setup. Keep the existing snippets, update `HAPPIER_EMBED_KEY` on the
host backend, and reload that backend. The old key cannot make new requests.
Keys and content already delivered cannot be recalled.

Changing an Embed's targets needs the App or a computer that holds the Account's
keys. Other clients receive `embed_session_binding_required`.

The frame generates an X-Wing key pair in memory and sends its public key to the
host. The backend SDK opens the Session key with the Embed's recipient, then seals
the Session key and any child-token proof secret to the frame's public key. Both
use the X-Wing form of `EncryptedDataKeyEnvelopeV1`. The host page ordinarily
transports these opaque envelopes without opening them.

The child grant controls whether the frame offers the model and permission
selectors. For an encrypted Account, the frame uses the Session's resolved
composer options when they are available.

The credential-serving backend and active host-page code are trusted. The backend
can open the Sessions delivered to its Embed. The credential endpoint accepts
the recipient public key from the host page. Allow only Sessions whose content
you trust the dashboard backend and page code to access.
Revocation ends future credential access and cascades to
children; it cannot recall keys or content already disclosed.

A visitor's credential reads the allowed Session and its transcript. The frame uses its shared title and status,
approval prompts, and the model and permission options available to its grant. The Account-wide Session list is
reserved for Account access. For current-layout Sessions, Home sends the shared metadata and display, the plain
composer projection where available, and opaque Account-encrypted owner envelopes where present. The visitor
response omits the owner's workspace path, computer name, Team ids and unneeded agent state. Retained plain Sessions
also carry the approval ledger their frame uses. When the owner's computer runs an Action for the visitor, its signed read
of the Session keeps the stored documents whole, because it writes them back; the visitor gets the Action's result. Chat messages and approval prompts can themselves mention
the workspace or computer.

A visitor's credential reads the owner's Session. Where an HTTP answer or a live update leaves Home for it, Home reduces
every failure in a Session, turn, message or Pending row to whether writing again can help
(`projectSessionRuntimeIssueForVisitorV1`, applied by `embedVisitorFailureProjection.ts`): no Provider, account, plan or computer.
What the owner's computer answers to a visitor's Action loses its words and details the same way and keeps its codes, so the
frame can still explain why a Session didn't start. A visitor's entity tag names the reduced answer. The owner and people the Session is shared with read the full failure.
A row in an encrypted transcript is sealed with the Session key the frame holds, so Home can't reduce it: the frame shows
the short sentence, but the visitor's browser can read the row's full failure.

Plain in-frame new-chat creation sends the preserved draft after the Session
credential exchange completes. On an encrypted Account the new-chat credential also
carries `proof`, which the frame uses to seal and sign its start
(`apps/ui/sources/sync/ops/actions/apiTokenActionProof.ts`). The visitor's browser can
read ids, public keys and the Embed's rules in it. It holds nothing that opens a Session
until the backend exchanges the credential. An Embed without its owner's statement returns
`session_key_not_transferable` before child issuance.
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
New Embeds configured with **Send messages** also receive the explicit
`session.open` grant. The first message can resume a chat
that went idle, within the same Session scope. A chat someone deliberately
stopped stays stopped until a signed-in person resumes it. The frame can't tell the two
apart, so it shows no Resume; the visitor's message is the start. A visitor's composer also
leaves out what belongs to the owner: the account source, tags, Workflows, the prompt
library and the composer layout. The Session's computer
decides that for a waiting message too: a visitor's message counts as somebody
else's there until the owner asks for the start. A read-only Embed
has no Open grant. Existing grants are retained, and Send alone still grants
message submission only.

A visitor's message doesn't start the owner's stopped cloud computer. The optional
`visitorsMayStartComputer` in the key's `embedConfig` allows it ("Visitors may start this computer");
missing means off. It allows only the owner's own computers, never one of another person that the chat runs on.
Only the key's owner can set it. A child credential carries no configuration of its own:
Home reads the parent's. When Home admits the message it writes the choice into the receipt beside
`sentByEmbedVisitor`, as `embedVisitorMayStartComputer: 'own'`, which never leaves Home. A later change of the
switch counts for later messages. When the chat's owner presses **Send when online**, **Send now** or **Retry**
for the message, Home writes `'any'`: the start is then the owner's, as for a message of their own.
`mayInputStartComputer` (`sessionInputAdmission.ts`) alone decides whether the message starts a computer. It
gets the sender from the receipt, or from `readEmbedVisitorSender` (`sessionAccessAuthentication.ts`) for a
direct request. The computer's own choices come first: with **Start it for new messages and runs**
off or a saved **Ask first** the switch starts nothing, and it never applies to a Team's computer. With an installed
controller, a message that may not start the computer still puts an Ask in the owner's Inbox. A computer
that Home runs itself has no Ask, and one with waking turned off asks nobody. The chat itself then tells its
owner: the waiting start keeps its state `waiting` and carries `managed_start_refused` in the activation's
failure code, which `isOthersMessageWaitingForOwnerV1` counts like a guest's waiting message. The chat is
marked as needing its owner in the Session list, the Inbox and the badge. With waking on, the owner starts the
computer from the chat; with waking off, from the computer's page. Because the start still waits, the message
also goes out by itself once the computer is on. A refused start never replaces one that is already waiting.
No push with a text of its own is sent for such a message.

A visitor's request that would need a start is answered at once with `waits_for_person`; the frame then
puts the message in Home's queue. A new chat's first message has no Session that could keep it, so there the
request still waits for the owner's Ask, or is refused on a computer that Home runs. A visitor reading the
queue gets one hold reason, `waits_for_person`, only while the computer is stopped and their message may not
start it, while the owner's own computer is off, after a start failed, or when no start is on its way because
somebody stopped the chat. The frame then says that nobody can answer right now and that the message
waits. It never names a computer, provider or price, and shows none of the wake's stages. The text goes with the reason.
The frame also puts the message in Home's queue when a start is refused for something only the owner can
repair (a sign-in, a plugin, a missing folder, a computer that is off); it shows neither the reason nor a way to repair it.
Any other refused start, message or new chat ends in one neutral sentence and stays in the text field, with only
codes under "Technical details" (`readableActionFailure`). Only a refusal of the visitor's own message, attachment,
choice or access keeps its fixed words, by its code. A new chat otherwise learns only whether trying again can help.
A turn that fails after it started says only that the answer failed and whether writing again can help, in the transcript
and the status line, without technical details (`readableRuntimeIssue`).
Transcript rows only the owner can act on (account switches, sign-in recovery, limits, the computer's own notices) are
left out (`filterVisitorTranscriptMessageIds`). While the chat stands still because of one, its row says only that nobody can answer.

When a chat ended by itself, the frame says that it ended because nobody wrote, or only that it ended. It
reads the reason from the transcript line it already has, never the stop record with its measurements.

On an encrypted Account, an awake chat receives input through the Session's
encrypted message channel. The frame holds only the allowed Session key.
For an idle encrypted chat the frame puts the visitor's message in Home's queue
without asking for a resume. The Session's own computer opens the waiting message and
starts the chat under the rule for every waiting message
([encryption](encryption.md)); it needs no statement for that. The owner's app uses its private metadata
to detect unsupported continuations. API-token Action transport preserves
validated HTTP refusal codes, including `invalid_token` after revocation.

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
