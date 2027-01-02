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
server-state backups. The Home is the only maker and checker of its sign-in tokens,
external-Action tokens and OAuth state, so it signs them with HS256. Each kind has its
own key, derived from the signing secret. The token header selects one checker and one
key. Sign-in tokens made by Happier 0.2 use Ed25519 without a key ID; the Home reads
them until their holder exchanges them. External-Action tokens and OAuth state are
short-lived and have no reader for the earlier form. Tokens without a key ID are
accepted by default. Once clients have migrated to keyed tokens, an operator can retire
that verification path with `HAPPIER_SERVER_AUTH_RETIRE_LEGACY_TOKENS=1` and an auth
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

### Private Broker

The private Broker uses a dedicated database and an isolated
`SERVER_ROLE=worker` deployment. Only that worker holds the X-Wing private seed.
The installed Account client seals Vercel tokens and hosted database logins to
the public key before sending anything to Home. Home relays the envelope and
signed requests using a submission token. The broker executes enrolled Vercel
inspections, deployments and rollbacks, starts cloud computers, and runs
scheduled SQL and native analytics Data Views.

Run exactly one private service. It coordinates running work and sign-in renewal
within its process. When you update it, stop the old process before you start
the new one.

Home can hold back a signed request or withdrawal and report a result it has not
verified. Confirm an unacknowledged withdrawal at the provider. When a social
provider fetches a picture from a URL, Home supplies that delivery URL outside the
signed post input. The provider can receive a different picture from the one
reviewed in the App. For media the Broker uploads itself, it verifies the bytes
against the digest in the signed input.

When a person shares only a credential's value with a Team member, the Broker seals
it to the signing key it already pinned for that member from a permission by the same
owner. Without such a pin, every value-only Share, including a second one to the same
member, trusts the key that the Home supplies. A value-only Share request works once.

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

#### When an Account's signing key changes

A new recovery key, and turning Account encryption on or off, change the key that
the Broker checks. The old key signs one statement that names the Home, Broker,
Account, both keys, the time, and the digests of the permissions the person kept.
The Broker accepts it only from the old key and only if it is newer than the last
one. In one transaction it seals the Account's entries again and moves the
entries, rentals, permissions and the operator's right to the next key. The key that
other people's permissions pin for this Account as a Team member moves too. From then
on the old key signs nothing for them. An entry that the Broker can't open stays
behind and is named, so that the person can connect it again.

A permission stays usable if the statement names it and the next key signed its
unchanged text. Every other live one is paused and refused with
`broker_permission_unconfirmed`. Only the current key can allow it again, with a
signature bound to the time of the last change. An earlier signature by a key that
came back counts for nothing. Permissions that contain the former key, such as a
scheduled cloud computer, need a new permission. Withdrawing a paused permission
ends it for good. Standing permissions on a Team's or Home's entries stay in force,
as when an administrator replaces their key. If a person replaces a key because
somebody else may know it, they should open each Team or Home sign-in that they
manage and remove permissions they don't recognize: the list shown during the
change names only their own.

The Broker keeps the last accepted statement for each Account and no list of old
keys. The public Home route refuses the statement. It travels inside the request
that replaces the recovery key or turns encryption on or off. The Home checks that
it names the key that request commits, stores it in that transaction
(`Account.brokerSignerChange`) and sends it right after. If the Broker can't be
reached, the change stands and the Account's next Broker request sends the
statement first. Until then encryption can't be turned on or off again. A new
recovery key still can be made: if the App can't ask the Broker what it holds, the
person may continue, and the old key signs a statement that keeps no permission.
The Home stores it behind one that already waits. It sends them in order and stops
at the first one the Broker hasn't decided. Until the Broker has the statement, the
old key still signs for the sign-ins. If the old key holds nothing there, the
Broker accepts the statement and changes nothing. A refusal is final: the Home
deletes that statement and any behind it, returns the reason, and the sign-ins must be connected
again. So must those that were connected on a device whose signing key isn't at
hand, for example another computer of an Account without encryption. The earlier
entry then stays with the Broker under its former key, so its access ends only at
the provider. The App says so when the person removes such an account.

#### Set up the private Broker

1. **Create the database.** Use a dedicated PostgreSQL database on the isolation
   host, with a login only the Broker uses:

   ```sql
   CREATE ROLE happier_broker LOGIN;
   \password happier_broker
   CREATE DATABASE happier_broker OWNER happier_broker;
   ```

   The Broker creates and updates its tables with this login at every start, so
   it keeps `CONNECT` on the database, `USAGE` and `CREATE` on the schema, and
   ownership of the tables. Deny the Home and its workers network and database
   access to this store and its backups.
2. **Create the secrets.** Make two independent seeds and one submission token
   per Home. Each is 32 random bytes in unpadded base64url. Files stay readable
   by the service identity only:

   ```bash
   umask 077
   for name in wrapping.seed receipt.seed submit.token; do
     openssl rand 32 | basenc --base64url | tr -d '=\n' > "$name"
   done
   ```

   Derive the two public keys from a source checkout:

   ```bash
   node --conditions=happier-source \
     --import ./packages/cli-common/registerSourceRuntime.mjs \
     --input-type=module -e "
   import { readFileSync } from 'node:fs';
   import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
   import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
   const seed = file => Buffer.from(readFileSync(file, 'utf8').trim(), 'base64url');
   const show = key => Buffer.from(key).toString('base64url');
   console.log('wrappingKey.publicKey', show((await createXWingDraft11Recipient(seed(process.argv[1]))).publicKey));
   console.log('rentalReceiptPublicKey', show(await deriveAccountMlDsa65PublicKey(seed(process.argv[2]))));
   " /path/to/wrapping.seed /path/to/receipt.seed
   ```
3. **Read the Home's identity.** `GET /v1/features` on the Home returns its ID in
   `capabilities.serverIdentity.serverIdentityId` and its address in
   `capabilities.server.canonicalServerUrl`. The pin and the token entry use
   exactly these values.
4. **Write the public pin.** It holds no secrets:

   ```json
   {
     "v": 1,
     "homeOrigin": "https://home.example.com",
     "homeId": "<serverIdentityId>",
     "brokerId": "broker_main",
     "wrappingKey": { "keyId": "wrapping_1", "publicKey": "<X-Wing public key>" },
     "rentalReceiptPublicKey": "<ML-DSA-65 public key>",
     "proofLifetimeMs": 55000,
     "callbackUrl": "https://broker-callback.example.com/v1/broker/oauth/callback",
     "appCallbackUrl": "https://app.example.com/oauth/connected-account/callback"
   }
   ```

   `proofLifetimeMs`, `callbackUrl` and `appCallbackUrl` belong together: the app
   ignores a pin with only some of them. Set the pin as
   `HAPPIER_CLOUD_BROKER_PIN_JSON` when you build the native app and on the Broker.
   The iOS, Android and packaged Tauri desktop apps read it from the installed
   build. Compare the public pin in the built App with the deployment values
   before installing it. Authenticated signing tests need an App that can access
   its protected storage.
   On desktop the plain Account's signing seed lies in the OS-protected storage. Its
   commands are allowed only for the bundled app: adding a remote address to
   `apps/ui/src-tauri/capabilities/default.json` would open the seeds to that address.
5. **Configure the Broker.** Keep this environment file at mode 0600, outside the
   Home's configuration and backups:

   ```bash
   SERVER_ROLE=worker
   RUN_MIGRATIONS=0
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_WORKER=1
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL=postgresql://happier_broker:<password>@127.0.0.1:5432/happier_broker
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID=broker_main
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID=wrapping_1
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE=/run/broker/wrapping.seed
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_RECEIPT_SEED_FILE=/run/broker/receipt.seed
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS=<serverIdentityId>=<submission token>
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PORT=3010
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PROOF_LIFETIME_MS=55000
   HAPPIER_PRIVATE_BROKER_OAUTH_CALLBACK_URL=https://broker-callback.example.com/v1/broker/oauth/callback
   HAPPIER_PRIVATE_BROKER_OAUTH_APP_CALLBACK_URL=https://app.example.com/oauth/connected-account/callback
   HAPPIER_CLOUD_BROKER_PIN_JSON=<the pin on one line>
   ```

   - Match the IDs, proof lifetime and callback URLs to the pin. The lifetime is
     the maximum duration of the relevant signed proofs, in milliseconds. Use a
     positive integer and keep the Broker and App clocks synchronized. Set both
     callback URLs with the lifetime to enable the configured OAuth apps.
   - Register the Broker's HTTPS callback with the OAuth provider. The Broker
     handles that callback and redirects the browser to the App callback. Serve
     that second URL from the App's web origin. The Home submits signed requests
     over its private Broker origin from step 8.
   - `RUN_MIGRATIONS=0` keeps the image from preparing a Home database here.
   - To offer sign-ins with the operator's own Google Search Console, Slack or
     Discord app, set that app's credentials on the Broker too.
   - Separate several `homeId=token` entries with spaces. Two tokens for one Home let
     you rotate without a gap.
   - Startup stops if the receipt seed doesn't match the pin. Without the seed file
     or the pin's `rentalReceiptPublicKey`, the Broker runs without receipt signing.
   - `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_OPERATOR_SIGNING_PUBLIC_KEY` is the
     operator's base64url Account signing public key. It lets their provider entries
     serve other Accounts. Without it, provider entries serve their owners only.
     When the operator's signing key changes through a signed change, the right goes
     along and this value can stay. If the old key is lost, enter the new one here.
6. **Start it under a supervisor.** With the [worker image](../apps/docs/content/docs/self-hosting/docker.mdx),
   for example:

   ```bash
   docker run -d --name happier-broker --restart unless-stopped --network host \
     --env-file /etc/happier/broker.env -v /etc/happier/broker:/run/broker:ro \
     happier-server-worker
   ```

   The image runs as user ID 1000, which must be able to read the two seed files.
   The Broker listens on `127.0.0.1` only. It is ready when the port answers;
   a request without a token gets 403.
7. **Put private HTTPS in front.** Terminate TLS on the isolation host with a
   certificate for the exact Broker origin:

   ```nginx
   server {
     listen 10.0.0.5:443 ssl;
     server_name broker.internal.example.com;
     ssl_certificate     /etc/happier/tls/broker.crt;
     ssl_certificate_key /etc/happier/tls/broker.key;
     client_max_body_size 100m;
     location / {
       proxy_pass http://127.0.0.1:3010;
       proxy_buffering off;
       proxy_read_timeout 1h;
     }
   }
   ```

   Only the Home's servers may reach this address. If a private authority issued the
   certificate, set `NODE_EXTRA_CA_CERTS` to its certificate file on the Home.
   The OAuth callback address is a different one: a person's browser opens it after
   signing in at the provider, so it needs a publicly trusted certificate. Forward
   only `GET /v1/broker/oauth/callback` and the paths below it to the Broker there.
8. **Connect the Home.** Set these on every Home process, then restart it:

   ```bash
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN=https://broker.internal.example.com
   HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN=<submission token>
   HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY=broker
   ```

   The origin is HTTPS without a path or trailing slash. Without the custody setting,
   a self-hosted Home's new deployments use a key the person allowed the Home to use.
   After restarting, check `capabilities.serverRelease.version` in
   `GET /v1/features` against the intended release and compare the Home ID and
   canonical address with the pin. Verify the running service's deployment
   configuration has the private Broker origin from this step.
9. **Check it from the Home's host.** The first request must return 403, the second
   200 with the pin's `brokerId`, `keyId` and `publicKey`. Keep the token out of the
   command line:

   ```bash
   url=https://broker.internal.example.com/v1/private/managed-machines/key
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$url"
   (umask 077; printf 'Authorization: Bearer %s' "$(cat submit.token)" > auth.header)
   curl -sS -w '\n%{http_code}\n' -X POST -H @auth.header "$url"
   rm auth.header
   ```

   With a private authority, add `--cacert`. Then connect an account in an installed
   app that carries the pin. Restart the Broker and Home separately. After each
   restart, repeat the token check and submit a fresh signed request through Home.

#### Upgrade Happier Cloud to use the private Broker

1. Configure the private Broker and verify its Home-bound submission token,
   wrapping key and rental receipt public key.
2. Release the installed App with the verified Cloud pin. Test a provider sign-in
   and a signed operation from that App against the deployed Broker.
3. Deploy the Home Server that requires Broker custody after the pinned App is
   available. Repeat the smoke checks from step 9 and verify that Cloud refuses
   readable credential writes when the private Broker is unavailable.

#### Let the Broker make cloud computers

In the installed app, connect the provider under **Cloud computers** in the Home's
console. The app seals the key to the Broker, and the Home keeps only the signed
entry without the key. Replace a key there too.

If the Home's deployment environment sets the providers, the console can't change
them. Then set `HAPPIER_COMPUTE_PROVIDERS` and `HAPPIER_COMPUTE_PROVIDER_KEYS` on the
Broker as well, with the same entry IDs. The Home sends only an ID, and the Broker
uses its own key for it. All entries must belong to the same operator. Give the
Broker a new key and restart it before you revoke the old one.

#### Move a credential to the Broker

Issue a replacement Vercel token or database login with the access the work needs
and enter it in the installed app. Revoke the Home-readable credential at its
provider and remove the old Saved Secret. Treat old Home backups as copies of that
earlier credential.

An installed app without a pin for a self-hosted Home can use an operator package
for one Vercel project:

1. Verify the Account recovery public key, the tenant and the Project owner with the
   person through a trusted channel.
2. Write a JSON file with `binding`, `target`, `accountRecoveryPublicKey`, the signed
   Account PQ `enrollment` and `proofLifetimeMs`. `target` pins the exact Project
   Source and revision, repository, provider account, provider project and
   Environment.
3. Run the Broker command once with the same environment and
   `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PIN_FILE` set to that file. It registers the
   binding, prints the package and exits.
4. Send the package through the same channel. The person pastes it into the app.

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
of the connection itself stays where it is. To let the Broker reach a database on a
private network, set `HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST` there. A Product
Analytics View needs `HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL` on the Broker and a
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

For a Home-only restore, keep the current Broker and its existing restore cutoff.
Check the outstanding rentals and withdrawals before bringing Home back into service.

1. **Set `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RESTORED_AT` first.** Keep traffic to the
   restored Broker closed. Put the time of this restore in Unix epoch milliseconds
   in the Broker worker's environment before starting it. Keep the same value on
   subsequent restarts of this restored store. Existing signed approvals and
   permissions must have been issued after that cutoff and the allowed clock skew
   to pass the restore check.
2. Restore the database in isolation. Retrieve the matching wrapping and rental
   receipt seeds from the operator's offline Strongbox vault. Store the database
   backups separately. Mount the seeds for the Broker service identity and compare
   their public keys with the enrollment records. Restore table ownership to the
   Broker role so startup can update its schema in place.
3. Before allowing effects, reconcile credential withdrawals, sign-in renewals,
   signer changes, uncertain provider operations and rented computers with records
   that survived the restore and with the providers. Revoke withdrawn or superseded
   credentials at the provider if the restored store predates their withdrawal or
   key change. Ask the Account holder to reconnect under their current key where
   necessary and approve standing permissions again. Keep the previous approvals
   off even if the Home shows them as active. Check provider settlement before
   authorizing any replacement operation. A backup can omit both the record of an
   effect and the credential or signer change that followed it.
4. Before reopening traffic, verify that an enrolled synthetic operation signed
   before the restore is refused and that a fresh signed inspection through Home
   succeeds after the cutoff and allowed clock skew.
5. If rotating the wrapping key, distribute its replacement through enrollment
   and re-enroll protected credentials. Encrypted Workflows that make cloud
   computers stay sealed to the old key until they are saved again.
   Keep it readable by the worker with `HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PREVIOUS_KEYS`,
   space-separated `keyId=/path/to/seed` entries, as long as such Workflows exist. On a
   self-hosted Home a new key turns each person's Allow off at their next save, so tell
   them the new fingerprint. Keep each retired
   seed offline while a supported database backup can still contain ciphertext
   sealed to it. Verify a restore with the replacement before retiring the old
   key from the supported recovery set.

**Development.** Re-enroll event permissions after a restore to resume their
follow-ups. When the Broker can verify a time on a delivery, it refuses the
delivery if that time is earlier than the new permission.

- Slack and Standard Webhooks sign the delivery time. This includes GitLab
  webhooks set up with a signing token. Linear signs a timestamp in the body.
  Resend signs the delivery time for incoming email through Svix. The email
  sender is checked separately.
- GitHub signs the body. For pushes, the Broker uses the time in the signed
  `repository.pushed_at` field when present as a number. Other GitHub deliveries
  can lack a time the Broker can verify, and Sentry and Bitbucket signatures
  provide no time for this check. Where the Broker accepts deliveries without a
  verified time, an older delivery it sees for the first time can still match
  a new permission.
- GitLab webhooks set up with a shared token have no signed delivery time. The
  Home checks the token. A matching push can request approval for a follow-up.
- Telegram webhooks use a shared token with no signed delivery time. Discord
  messages arrive over the Gateway without a signed webhook time. WorkOS
  sign-in and directory requests are outside these webhook permissions.
