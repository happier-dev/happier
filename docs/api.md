# API

This document covers the HTTP API surface and authentication flows. For WebSocket updates and event payloads, see `protocol.md`. For encryption boundaries and encoding details, see `encryption.md`.

## Method conventions
- **GET** is used for reads.
- **POST** is used for mutations or actions, even when the operation doesn't map cleanly to a single entity.
- **DELETE** is used when intent is unambiguous (e.g., removing a token or deleting a session/artifact).

We intentionally avoid the full REST verb palette because many operations span multiple entities or have non-CRUD semantics.

## Authentication
Most endpoints require `Authorization: Bearer <token>`.

Auth flows:
- `POST /v1/auth`
  - Body: `{ publicKey, challenge, signature }` (base64 strings)
  - Verifies signature using the provided public key.
  - Upserts account by public key and returns `{ success, token }`.

- `POST /v1/auth/request`
  - Body: `{ publicKey, supportsV2? }`
  - Creates or returns a terminal auth request.
  - Response: `{ state: "requested", expiresAt }` or `{ state: "authorized", token, response }`.
  - Development correction for #403: `expiresAt` is Unix time in milliseconds, computed from the persisted request creation time and effective server TTL. Repeating a pending request does not renew it. Older clients ignore this additive field; older servers omit it.
  - Current development CLIs cap pairing crypto validity by this deadline. `auth request --json` reports the effective `expiresAtMs` and `expiryNotice`; if the server omits expiry, `expiresAtMs` is `null` and the notice advises prompt approval and rerunning after failure. The nested `pairing.expiresAtMs` remains the crypto binding deadline, not a promise of server acceptance.

- `GET /v1/auth/request/status?publicKey=...`
  - Response: `{ status: "not_found" | "pending" | "authorized", supportsV2 }`.

- `POST /v1/auth/response`
  - Body: `{ response, publicKey }` (requires Bearer auth)
  - Approves a terminal auth request.

- `POST /v1/auth/account/request`
  - Body: `{ publicKey }`
  - Similar to terminal auth, but for account linking.

- `POST /v1/auth/account/response`
  - Body: `{ response, publicKey }` (requires Bearer auth)

- `POST /v1/auth/external/:provider/token-exchange`
  - Body: `{ accessToken }`: a JWT access token the caller obtained from the provider itself.
  - Off unless the provider's config has `tokenExchange.allowedClientIds` and keyless login is enabled for the provider.
  - The provider owns the token check (`OAuthFlowProvider.verifyExternalAccessToken`; OIDC: allowlisted client claim, then `/userinfo` with the token's subject claim as the expected `sub`). The route only signs in to an account already linked to that identity, refuses E2EE accounts (`409 restore-required`), and applies `enforceLoginEligibility`.
  - Response: `{ success, token }`.

### What ends a sign-in
Sign-in tokens have no expiry. A token names its Account, and for a paired terminal also the pairing (`extras.session`). `app/auth/signIn/**` owns whether that sign-in still counts. HTTP, the socket handshake and the optional sign-in on public links all ask it, and refuse an ended one with `401 invalid-token`.

- **One computer:** `TerminalSignInMachine` records which pairing is used on which Machine. A row is written only once the Machine accepts the pairing: at registration after the installation identity check, and at the `machine-scoped` handshake after the socket owns the Machine. `POST /v1/machines/:id/revoke` sets `endedAt` on those rows.
- **What a computer approved:** a paired terminal may approve another pairing (`POST /v1/auth/response`, used by `happier auth approve`, `pair-remote` and SSH setup). The new pairing is recorded on the approver's Machines, so removing the approver ends it too, even after it registered a Machine of its own: otherwise a stolen computer could approve itself a second sign-in and keep it. A paired terminal not yet tied to any Machine gets `403 computer_sign_in_not_allowed` there.
- **Everything:** `POST /v1/auth/sign-out-everywhere` raises `Account.signInEpoch`. A token carries the number it was issued under (`extras.tokenEpoch`, absent means 0) and is refused when it differs. The response is a new token for the device that asked: `{ token }`. It also deletes the Account's push tokens. `features.auth.signOutEverywhere.enabled` tells the app that the server has both.
- Both cancel approved pairings and device links that were not collected yet, and close the open sockets. Closing sockets on other server processes needs the Redis adapter; HTTP is refused everywhere at once.
- A paired terminal's own token gets `403 computer_sign_in_not_allowed` from both routes, from device-link approval (`POST /v1/auth/account/response`) and from both `/v1/machines/:id/replacement` routes. A stolen computer can't sign the others out, mint a sign-in that outlives it, or name the owner's live computer as its replacement.
- The `auth.signOutEverywhere` rate limit counts each sign-in on its own (pairing and `tokenEpoch`), so an ended token can't stop the owner from signing everyone out. Other per-user limits stay per Account.
- Neither changes the Account's recovery secret or linked login providers. Whoever holds those can sign in again; a computer set up with `legacy` credentials holds the recovery secret.
- Rolling the server back to a release without these checks accepts ended tokens again.

## Endpoint catalog
### Sessions
- `GET /v1/sessions`
- `GET /v2/sessions/active?limit=...`
- `GET /v2/sessions?cursor=cursor_v1_<id>&limit=...&changedSince=...`
- `POST /v1/sessions` (create or load by `tag`)
  In 0.2 development, a dated Direct Session link sets initial activity from
  the source update time, capped at the server’s current time. If no source
  update time is supplied, activity starts at the current time. Creation uses
  the earlier of the source creation time and initial activity, or initial
  activity if the source creation time is missing. A dated replay returns the
  existing Session unchanged. An undated load records current activity for an
  inactive or archived Session and unarchives it if needed. An undated load of
  an active, unarchived Session returns it unchanged.
- `GET /v1/sessions/:sessionId/messages`
- `DELETE /v1/sessions/:sessionId`

Development CLI display-only notices (`session send --kind notice`, also spelled
`--no-deliver`) reuse the existing committed-message endpoint and informational
Session event envelope (`role: 'agent'`, `content.type: 'event'`,
`data.type: 'message'`). `--from` prefixes the informational prose; it grants no
sender authority. Notice sends resolve the existing Session storage mode and
seal E2EE content with its canonical encryption helper. They never enter Pending
input admission, wake or resume a runtime, or inject context on the next turn.
No new relay route or event discriminator is introduced. Explicit local IDs use
the existing commit identity/reconciliation contract, including byte-stable E2EE
retries. Other 0.2 Action surfaces reject notice intent rather than silently
submitting it as user input.

In development, the initial `GET /v2/sessions` request also accepts
`requiredSessionIds`, a URL-encoded JSON array of session IDs. Accessible requested
rows, including archived rows, join the existing pinned, attention, active and
ordinary page families without changing `nextCursor` or `hasNext`. Each session
appears once; the existing families retain their precedence. Cursor continuation
pages remain ordinary pagination.

For additional ID chunks, `requiredOnly=true` returns only accessible requested
rows, with `nextCursor: null` and `hasNext: false`. It skips the ordinary page and
the pinned, attention and active families, and ignores a supplied cursor.
Missing rows do not distinguish missing sessions from denied access and are never
deletion evidence. Clients verify returned IDs and retain exact-read fallback for
older servers that ignore these optional parameters. Explicit HTTP failures
stay failed, except that a recognized missing legacy detail route can use the
existing list scan.

The development UI retires a stale local Session through its existing deletion
cleanup when an exact read returns authoritative `not_found`. Authentication,
unrecognized 404s, legacy compatibility-list misses and transient read failures
retain local state. Explicit Delete treats a successful DELETE or the recognized
authenticated `Session not found or not owned by user` 404 response as idempotent
local retirement. A settled Delete only retires the issuing Account's projection;
a replacement Account on the same Home retains its local state.
In 0.2, Stop-and-delete still requires inactivity before deleting an existing
Session; a failed Stop can finish without DELETE only when the canonical exact
read proves the Session is already absent.

### Machines
- `POST /v1/machines` (create or load by id)
- `GET /v1/machines`
- `GET /v1/machines/:id`
- `POST /v1/machines/:id/revoke`
  - Response: `{ machine, signIn }`. `signIn` is `ended`; `replaced` when a Machine that replaced this one, proved by the computer's installation key, still uses the sign-in (a replacement set by hand doesn't count); or `unknown` when the server can't tie every sign-in seen there to this Machine.
- `POST|DELETE /v1/machines/:oldMachineId/replacement` (set or clear a replacement by hand; not for a paired terminal's token)

### Artifacts
- `GET /v1/artifacts`
- `GET /v1/artifacts/:id`
- `POST /v1/artifacts`
- `POST /v1/artifacts/:id` (versioned update)
- `DELETE /v1/artifacts/:id`

### Access keys
- `GET /v1/access-keys/:sessionId/:machineId`
- `POST /v1/access-keys/:sessionId/:machineId`
- `PUT /v1/access-keys/:sessionId/:machineId`

### Key-value store
- `GET /v1/kv/:key`
- `GET /v1/kv?prefix=...&limit=...`
- `POST /v1/kv/bulk`
- `POST /v1/kv` (batch mutate)

### Account and usage
- `GET /v1/account/profile`
- `GET /v1/account/settings`
- `POST /v1/account/settings`
- `POST /v1/usage/query`

Provider Account Usage in development also uses
`/v3/connect/provider-account-usage/:recordId`. Plain writes keep the strict
base snapshot in `content.v` and optional supplemental facts in `metadata`.
`metadata.recoveryCreditDetails` is admitted only with the canonical
`connectedServices.quotaRecoveryCreditDetails` feature enabled. Clients require
an explicit server-enabled bit before sending it; older servers still receive
the supported base usage and recovery-credit shape. Encrypted records carry
account-sealed details beside the base ciphertext instead of readable metadata.
See [quota recovery compatibility](compatibility.md#quota-recovery-details-02-development)
and [encryption](encryption.md) for the owning wire and privacy boundaries.

### Push tokens
- `POST /v1/push-tokens`
- `DELETE /v1/push-tokens/:token`
- `GET /v1/push-tokens`

### Connect (OAuth providers + vendor tokens)
- `GET /v1/auth/external/:provider/params`
- `POST /v1/auth/external/:provider/finalize`
- `POST /v1/auth/external/:provider/token-exchange`
- `DELETE /v1/auth/external/:provider/pending/:pending`
- `GET /v1/connect/external/:provider/params`
- `POST /v1/connect/external/:provider/finalize`
- `DELETE /v1/connect/external/:provider/pending/:pending`
- `DELETE /v1/connect/external/:provider`
- `GET /v1/oauth/:provider/callback`
- `POST /v1/connect/:vendor/register` (`vendor` in `openai | anthropic | gemini`)
- `GET /v1/connect/:vendor/token`
- `DELETE /v1/connect/:vendor`
- `GET /v1/connect/tokens`

### Users, friends, feed
- `GET /v1/user/:id`
- `GET /v1/user/search?query=...`
- `POST /v1/friends/add`
- `POST /v1/friends/remove`
- `GET /v1/friends`
- `GET /v1/feed`

### Version and voice
- `GET /v1/version` returns `ok: true`, the server package `version`, and optional `source_sha` when present in release metadata.
- `POST /v1/version`
- `POST /v1/voice/token`

### Dev-only
- `POST /logs-combined-from-cli-and-mobile-for-simple-ai-debugging` (only if enabled)

## Implementation references
- API routes: `apps/server/sources/app/api/routes`
- Auth module: `apps/server/sources/app/auth/auth.ts`
