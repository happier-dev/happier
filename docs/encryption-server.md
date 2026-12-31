# Server At-Rest Sealing

[Encryption rules](encryption.md)

## Other stored-content bytes (0.3 development)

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
settings, connected-service credentials, and Artifact content at rest. The Home applies
those policies to new writes at startup, with deployment environment values taking
precedence over saved Home settings. Sealed values use a server-only KeyTree derived from the active storage sealing key; they are not end-to-end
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

The key of a Team's own cloud computer provider is always sealed this way, whatever
the setting for new writes says. `TeamComputeProvider.encryptedSecrets` holds it, and
the seal is bound to the Team and the provider entry. The server opens it only to call
that provider, and no route returns it. An operator with the database and the storage
key can technically use it.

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
Retained raw plain envelopes stay readable and are not rewritten. E2EE recipient
material continues to use the recipient's encrypted envelope.

`none` stores the canonical plain representation directly in the database.
`server_sealed` reduces exposure of database files and backups that do not also include
the matching storage keyring or legacy master secret. It does not protect against a
compromised live server or an operator/process that can access both data and keys.

Backups that may contain server-sealed values need the exact matching storage keyring
and `HANDY_MASTER_SECRET` for legacy rows. Light-flavor backups preserve
`server-storage-keyring.json` and `handy-master-secret.txt`. A light Home that finds its
auth keyring but not its storage keyring doesn't start, so an incomplete restore never
gets a second storage key. New ciphertext carries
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

For SSH repair, the Broker derives the login key with the existing rental
receipt seed. The derivation is scoped to the Broker, Home, owner Account, and
rental or personal enrolment ID. Personal login, rental login, and rental host
keys each use a distinct purpose. Keep that seed with the Broker's retained
state so the keys remain available after recovery.

For personal setup, the App seals a fresh reply key to the installed Broker
pin. The Broker seals back the Home, owner Account, enrolment ID and login
public key. The App verifies the scope and builds the install command locally.
The signed Restart binds the installation, address, port, host fingerprint and
login public key. The Broker applies the existing outgoing-address rule and
pins the host before authenticating. A legacy personal enrolment keeps its
Home key until the first verified Broker connection succeeds.

#### Provision and enroll

1. Provision the broker database on the isolation host. Give the worker its own
   PostgreSQL login. Each Broker startup runs the credential and provisioning
   schema bootstrap. The login needs `CONNECT` on the database, `USAGE` and
   `CREATE` on the Broker schema, and ownership of the Broker tables (or the
   rights of their owning role) for `ALTER TABLE` and the foreign key
   references. Keep these rights for restarts. Once connected, ordinary requests
   use `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on the Broker tables.
   The current startup path uses the same login for both.
   Deny Home API and ordinary worker identities network and database access
   to this store and its backups.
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
   Set `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_OPERATOR_SIGNING_PUBLIC_KEY`
   to the operator's canonical base64url Account signing public key to let
   their provider entries serve other Accounts. With the setting empty,
   provider entries serve their owners only.
   For signed rental Starts, set `rentalReceiptPublicKey` in the existing
   `HAPPIER_CLOUD_BROKER_PIN_JSON` to the canonical unpadded base64url ML-DSA-65
   public key. Use the same public pin JSON for the installed app build and the Broker
   worker. The installed iOS, Android, and packaged Tauri desktop apps read the key
   from their embedded pin. On desktop the plain Account's signing seed lies in the
   OS-protected storage. Its commands are allowed only for the bundled app: adding a
   remote address to `apps/ui/src-tauri/capabilities/default.json` would open the seeds
   to that address.
   On the worker, set `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_RECEIPT_SEED_FILE`
   to a file containing the separate canonical base64url 32-byte signing seed.
   Startup checks that the pin names this Broker and that its public key matches
   the seed. The worker serves without receipt signing if either setting is absent
   or the pin omits `rentalReceiptPublicKey`.
   For deployments also set `HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY=broker` on
   that Home. Without it, new deployments use a key the person allowed this Home
   to use.
   To let the Broker make cloud computers, also set
   `HAPPIER_COMPUTE_PROVIDERS` and `HAPPIER_COMPUTE_PROVIDER_KEYS` on the worker
   with the same entry ids as on the Home. All entries must belong to the same
   operator. The Home sends only an id. The Broker uses its own key for it.
   The console's state and order apply to these starts too, but a provider
   connected or a key replaced in the console reaches only the Home. Add a new
   entry on the worker and restart it before you turn the entry on in the console.
   When you replace a key, do the same with the new one before you revoke the old one.
   This is all an encrypted Workflow with every device off needs. Steps 4 to 6 are
   for deployments and Data Views.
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
   native analytics runs. Scheduled Data View delivery uses one Home’s
   Analytics store. Configure that worker to accept submission tokens for
   only that Home. The worker can accept multiple tokens for the same Home
   during token rotation.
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

#### Run Cloud Search Console schedules on the private broker

Configure `HAPPIER_GSC_OAUTH_WEB_CLIENT` on the isolated broker and register its
shared `/v1/broker/oauth/callback` HTTPS redirect with Google. The installed
app uses Connected Accounts to connect Google Search Console. The broker
handles the OAuth exchange and refresh. Home receives sealed connection
answers and the Search Console results.

Choose the Search Console property and connected Google account, then allow
the Cloud Workflow schedule. The approval binds both choices for every due
occurrence. After the cutover, reconnect through Connected Accounts and use
Allow again on an existing Search Console schedule. A brokerless Home
continues to use its existing Home credential flow.

#### Schedule a Data View on the private broker

Save the schedule in the installed Account client. The signed permission binds
the trigger, schedule, View revision and exact query. No operator package is
involved. For a SQL View the client asks for the database connection string and
stores it in the broker as a separate saved secret for that schedule. The login
of the connection itself stays where it is. A Product Analytics View needs a
broker that serves a single Home; on a shared broker the client refuses it when
the schedule is saved. For a funnel, open the View with its concrete ordered
steps before saving.

The result for an encrypted Account leaves the broker sealed to that Account and
opens in an App signed in to that Account. The Home sees neither the readings nor the row
count. A run whose permission no longer matches reports
`data_view_rearm_required`: open the schedule and save it again. Run matching
Home and broker builds so they agree on the analytics partition request.

A Broker check keeps its prior observation when it is approved again with the
same View query and condition. The next look can process completed periods
returned from the pause. The Home receives an opaque comparison identity in
`observation.conditionFingerprint`, derived using the Broker's private key.
It tells the Home whether two looks use the same comparison or not, also over
time. The Home can recognize a return to an earlier limit or query. The identity
does not reveal which limit or query it was. Keep a previous wrapping key
available through rotation to continue observations recorded under it.

An existing alert or digest can reuse its current Channels consent and published
View revision. The installed client reviews the saved query, schedule and
calculation before signing the permission. On crossing, a private alert writes to
the requester's Inbox whether or not a Channel is chosen. A Channel delivery
requires a current Channels grant. The phone alert opens the check at the period
reported by its own alert, when available. A computer sends that period inside
the encrypted push content for an encrypted Account. The Inbox can show the measured value, limit and signed threshold direction for a
plain Account. A grouped notice leads with the newest reading and can include
earlier readings that were past the limit.
In 0.3 development, the Inbox body also stores up to twelve readings from the
check, with the reported point and any fixed limit. Opening the stored notice
uses those readings without contacting the source. A check on your computer
keeps the curve in the same sealed notice body for an encrypted Account. The
curve is held only in the Inbox body. New crossing notices appear in **Needs you**
until read or dismissed. A read moves the notice to **Updates**, where a recovery
and an ordinary Notify me notice start. Use matching 0.3 development builds:
older clients accept the retained update notices and skip newly blocked Notify me
notices.
For an encrypted Account, the Home's Inbox and phone messages are neutral and
the Home's notice has no curve. When a Check sends shared notices to an accepted
viewer, the Home learns when it crossed its limit and when it recovered, without
receiving the value, the limit, or the Check's name.
Turning encryption on removes recorded values,
limits and failure details from past hosted check readings. Monitoring and
the View still show each look's outcome and time. On either mode switch, the
Home ends the saved approval and keeps the review it can convert. Open the
check and save it again to resume. The App also sends the signed withdrawal
when it can open the review and reach the Broker.
With current signed approval, the Broker can return a sealed reading for
an encrypted Account or the Telegram alert Run projection for a plain
Account. Older approvals for Telegram alerts need to be renewed for
that projection. A permanent Inbox refusal settles the Run. Successful Channel
delivery counts as told. If nothing was delivered, the next check can report
the crossing again.

Without a chosen Telegram chat, a recovery uses the same Inbox and phone
delivery path. The Broker returns the recovered value and period only when the
signed alert opted into plaintext facts. For a plain Account, the phone uses
the same presentation as the Inbox. With a chosen chat, the Broker delivers
the recovery there.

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
   record before accepting requests. Restore table ownership to the Broker
   login or its owning role. Before starting the restored Broker, set
   `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RESTORED_AT` on the Broker worker to the
   time of the restore in Unix epoch milliseconds. On startup the Broker brings
   an older store up to the current schema in place, keeping saved credentials,
   forms, and operation results. Restart with the same schema rights and verify
   the restored data before accepting traffic.
3. Run a synthetic enrolled inspection and replay its signed operation. Confirm
   that restoration preserves the binding and recorded settlement. Quarantine
   any restored credential whose operation history could have been lost. The
   operator must reconcile potentially consumed operations before resuming it.
4. Distribute the replacement public key through the enrollment channel and
   re-enroll protected credentials under the replacement key. Encrypted Workflows
   that make cloud computers stay sealed to the old key until they are saved again.
   Keep it readable by the worker with `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PREVIOUS_KEYS`,
   space-separated `keyId=/path/to/seed` entries, as long as such Workflows exist. On a
   self-hosted Home a new key turns each person's Allow off at their next save, so tell
   them the new fingerprint. Keep each retired
   seed offline while a supported database backup can still contain ciphertext
   sealed to it. Verify a restore with the replacement before retiring the old
   key from the supported recovery set.

**Development.** Re-enroll event permissions after a restore to resume their
follow-ups. For providers that sign a delivery timestamp, the Broker refuses
events signed before the permission was re-enrolled. GitHub signs the request
body without a delivery timestamp, so a first-seen copy from before
re-enrollment can still trigger the enrolled follow-up.
