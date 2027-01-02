# Backend Architecture

This document describes the Happier backend structure as implemented in `apps/server`. It focuses on how the server is wired, how data flows through the system, and which subsystems handle which responsibilities.

## System overview

```mermaid
graph TB
    subgraph Clients
        CLI[CLI Client]
        Mobile[Mobile App]
        Daemon[Machine Daemon]
    end

    subgraph "Happier Server"
        API[Fastify API]
        Socket[Socket.IO]
        Events[Event Router]
    end

    subgraph Storage
        PG[(Postgres)]
        Redis[(Redis)]
        S3[(S3/MinIO)]
    end

    CLI --> API
    Mobile --> API
    Daemon --> API
    CLI --> Socket
    Mobile --> Socket
    Daemon --> Socket

    API --> PG
    API --> S3
    Socket --> Events
    Events --> Redis
    Events --> PG
```

## At a glance
- Runtime: Node.js + Fastify for HTTP, Socket.IO for realtime.
- Database: Postgres via Prisma.
- Cache/bus: Redis client is initialized (currently only pinged).
- Blob storage: S3-compatible (MinIO) for uploaded assets.
- Crypto: privacy-kit for auth tokens and encrypted service tokens.
- Metrics: Prometheus-style `/metrics` server + per-request HTTP metrics.

## Process lifecycle
Entry point: `apps/server/sources/main.ts`.

```mermaid
flowchart TD
    Start([main.ts]) --> DB[Connect Postgres]
    DB --> Cache[Init Activity Cache]
    Cache --> Redis[Redis ping]
    Redis --> Crypto[Init Crypto Modules]

    subgraph Crypto Initialization
        Crypto --> Encrypt[initEncrypt - KeyTree]
        Crypto --> GitHub[initGithub - OAuth/Webhooks]
        Crypto --> S3[loadFiles - S3 Bucket]
        Crypto --> Auth[auth.init - Token Gen]
    end

    Encrypt & GitHub & S3 & Auth --> Servers[Start Servers]

    subgraph Server Startup
        Servers --> API[API Server]
        Servers --> Metrics[Metrics Server]
        Servers --> DBMetrics[DB Metrics Updater]
        Servers --> Presence[Presence Timeout Loop]
    end

    API & Metrics & DBMetrics & Presence --> Running([Running])
    Running --> |SIGTERM| Shutdown[Shutdown Hooks]
    Shutdown --> DBDisconnect[DB Disconnect]
    Shutdown --> FlushCache[Flush Activity Cache]
```

Startup sequence:
1. Connect Postgres (`db.$connect()`).
2. Init activity cache (presence) and Redis connection check (`redis.ping()`). A worker process starts and reads its stored work without waiting for Redis.
3. Initialize crypto modules:
   - `initEncrypt()` derives a KeyTree from `HANDY_MASTER_SECRET`.
   - `loadFiles()` verifies S3 bucket access.
   - `auth.init()` prepares token generator/verifier.
4. Start API server (`startApi()`), metrics server, database metrics updater, and presence timeout loop.
5. Remain alive until shutdown signal.

Shutdown hooks are registered for DB disconnect and activity-cache flush.

In 0.3 development source, serving PostgreSQL connections send a default
`application_name` of `<stack>:<server-pid>` at startup. Outside a managed stack
the tag is `happier-server:<server-pid>`. The PostgreSQL URL and `PGAPPNAME` overrides take
precedence for the startup value. Managed Account write transactions retain the
stack and PID prefix in their transaction-local tag and use the remaining
PostgreSQL name space for the class and validated request identity. Use the
prefix to group open transactions in `pg_stat_activity`, and correlate the
request with server warnings when it fits. The tag is sent by new connections
and requires no database setting.

In 0.3 development source, ordinary PostgreSQL Usage batches capture coherent
`UsageEvent` and retained `UsageReport` facts in one statement without an
interactive transaction. Bounded reads capture historical identity and coverage
evidence alongside conservative candidate token and monetary bodies. PostgreSQL
groups independent historical coverage by filter and query-end membership and
reads complete candidate bodies by ID. Canonical
metadata admission and reconciliation follow the read; selected subjects retain
their full pre-window history and global ordering. Unbounded members retain the
full-history read. Tariff configuration uses the Home snapshot owner, followed
by a direct catalog read. Transcript publication/message counts have a separate
short snapshot only when requested, and Session access is admitted before
capture. SQLite and MySQL retain the composing accounting snapshot reader.
Service, v1, v2 and batch projection service pending I/O through the same
cooperative accounting and pricing owner; synchronous internal projectors drain
the same reconciler steps.
Usage writes update authoritative accounting facts. Compact Activity uses the
same batch capture and projection for calendar, grouped pricing and Session
membership. Team credential spend counters use their separate `teamSpend`
records in `UsageAccountingProjection`.

Usage token presentation resolves each admitted contribution at the Protocol
`resolveUsageMeasuredTokens` owner: use its reported total, otherwise the sum
of measured parts as a floor. `addUsageMeasuredTokens` conserves that decision
through grouped accounting, pricing facts and retained summaries. Raw reported
totals remain separate; an aggregate containing floors carries their provenance
instead of recomputing a fallback from aggregated counters. Overview, Costs,
breakdowns and Work consume that same result.

## API layer
`startApi()` in `sources/app/api/api.ts` wires the HTTP server:
- Fastify instance with Zod validators/serializers.
- Global hooks for monitoring and error handling.
- `authenticate` decorator that verifies Bearer tokens.
- Route modules under `sources/app/api/routes`.
- Socket.IO server attached at `/v1/updates`.

```mermaid
graph LR
    subgraph "Fastify Server"
        Hooks[Global Hooks]
        Auth[authenticate decorator]

        subgraph Routes
            direction TB
            R1[authRoutes]
            R2[sessionRoutes]
            R3[machinesRoutes]
            R4[artifactsRoutes]
            R5[accessKeysRoutes]
            R6[kvRoutes]
            R7[accountRoutes]
            R8[userRoutes / feedRoutes]
            R9[pushRoutes]
            R10[connectRoutes / voiceRoutes]
        end
    end

    SocketIO[Socket.IO /v1/updates]

    Client --> Hooks --> Auth --> Routes
    Client --> SocketIO
```

HTTP routes are organized by domain:
- Auth (`authRoutes`)
- Sessions + messages (`sessionRoutes`)
- Machines (`machinesRoutes`)
- Artifacts (`artifactsRoutes`)
- Access keys (`accessKeysRoutes`)
- Key-value store (`kvRoutes`)
- Account + usage (`accountRoutes`)
- Social + feed (`userRoutes`, `feedRoutes`)
- Push tokens (`pushRoutes`)
- Integrations (`connectRoutes`, `voiceRoutes`)
- Version checks (`versionRoutes`)
- Dev-only logging (`devRoutes`)

## Authentication and tokens

```mermaid
sequenceDiagram
    participant Client
    participant Server
    participant DB as Postgres
    participant Cache as Token Cache

    Client->>Server: POST /v1/auth (signed challenge + public key)
    Server->>DB: Upsert account by public key
    DB-->>Server: Account record
    Server->>Server: Generate Bearer token (privacy-kit)
    Server->>Cache: Cache token
    Server-->>Client: Bearer token

    Note over Client,Cache: Subsequent requests

    Client->>Server: Request + Bearer token
    Server->>Cache: Verify token
    Cache-->>Server: Valid / Account ID
    Server-->>Client: Response
```

Clients authenticate through method modules resolved by one effective Home decision:

- **Key challenge** — the primary method. Clients authenticate with a server-issued,
  single-use signed challenge (`/v1/auth`, v2) using the Account's public key; the
  server upserts the Account by public key and returns a Bearer token. Tokens are
  generated and verified by privacy-kit using `HANDY_MASTER_SECRET` and cached
  in-memory for fast verification.
- **External providers** — GitHub OAuth, generic OIDC, and WorkOS identity provider
  adapters authenticate through their own callbacks and finalize through the same
  Account/identity owners (see [enterprise-identity.md](enterprise-identity.md)).
  GitHub OAuth still uses short-lived "ephemeral" tokens to protect the callback and is
  separate from normal auth.
- **mTLS** — certificate authentication for browsers and service clients.
- **Native email/password (0.3 development)** — the one credential row per Account that
  stores a password verifier: a server-side scrypt hash for Plain Accounts, or an
  E2EE password envelope plus a one-way verifier of the client-derived authentication
  key (see [encryption.md](encryption.md) for the envelope). Password verification is
  admission to the existing token owner; it never mints encryption material or a
  second credential shape. The method is unreleased, and it is available by default:
  a Home administrator governs it through the Home governance policy like any other
  authentication method, and self-service provisioning additionally requires
  transactional-mail readiness. `HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED=0` and
  `HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED=0` are the operator opt-outs
  for a deployment that wants the method or its self-service admission off entirely;
  they are not an enablement stage. Real SMTP, loaded-client and mixed-version runs are
  release checks, separate from that policy decision.

One effective authentication-method decision — resolved from deployment policy, the
persisted Home governance document, and transactional-mail readiness — is the single
source feeding `/v1/features` publication, request admission, startup lockout safety,
and the contextual `POST /v1/auth/entry` projection. Consumers must not recompute
availability from environment variables or provider registries. The Home's permitted
Account modes narrow fresh provisioning only; they do not disable login, recovery, or
connection for an existing Account whose persisted mode is no longer offered for new
Accounts. Proven mailbox control is recorded by the narrow `AccountEmail` owner,
whose rows exist only after proof
(invitation acceptance, sign-in-email change, or trusted provider admission); the
native sign-in locator itself stays the globally unique `AccountIdentity(provider='email')`
row. Released 0.2 clients classify unknown method ids as OAuth, so the static
`/v1/features` auth projection remains an old-client-safe subset that omits
`email_password`; new clients read the complete list from `/v1/auth/entry`
(see [compatibility.md](compatibility.md)).

## Realtime sync architecture

```mermaid
graph TB
    subgraph Connections
        U1[User Client 1]
        U2[User Client 2]
        S1[Session Client]
        M1[Machine Daemon]
    end

    subgraph "Socket.IO Server"
        Router[Event Router]

        subgraph Scopes
            US[user-scoped]
            SS[session-scoped]
            MS[machine-scoped]
        end
    end

    U1 & U2 --> US
    S1 --> SS
    M1 --> MS

    US & SS & MS --> Router

    Router --> |persistent update| DB[(Postgres)]
    Router --> |ephemeral event| Clients((Filtered Recipients))
```

### Connection types
Socket.IO connections are tagged by scope:
- `user-scoped`: receive all user updates.
- `session-scoped`: receive updates only for one session.
- `machine-scoped`: daemon connections for machine state.

In 0.3 development, `emitSocketPlannedRestart` sends `server:restarting` only
to sockets attached to the retiring API process. A healthy Redis peer keeps
its connections; one node's shutdown is not a cluster-wide Home outage.
The event name and retry hint are unchanged for clients on the retiring node.

In 0.3 development, each socket RPC request admits the caller's access to its
Machine or Session once. Discovery and forwarding consume that request's typed
admission and retain the receiving socket's identity checks. Permissions are
never cached between requests: withdrawal is enforced at the next request.
Registering another method on an authenticated daemon connection does not
repeat the connection's Machine availability admission.

### Event router
`EventRouter` (`sources/app/events/eventRouter.ts`) maintains per-user connection sets and routes:
- **Persistent `update` events**: database-backed changes with a user-level monotonic `seq`.
- **Ephemeral events**: presence/usage signals that are not persisted.

The router implements recipient filters so updates go only to interested connections (e.g., all session listeners or a specific machine).

### Update sequence numbers

In 0.3 development, generic `account-change` wakes coalesce once per committed
transaction and recipient Account's V3 stored-content audience. The first
post-commit callback retains its position and emits that Account's maximum
allocated cursor as `seq`; every change still allocates its own cursor, and
entity hints remain in the durable feed. Attempt-local state is discarded on
rollback/replay. Exact-Machine plugin-webhook wakes are a separate audience and
do not join this coalescing.

A socket with an unrestricted Account credential (a daemon's Machine socket, a
session host's Account socket) may declare change-row demand in its socket auth
(`accountChangeRows`: the kinds it consumes). Such a socket leaves the bare
wake's room and instead receives the wake with `rows`: the rows that wake's
transaction stored, as each publisher's statement returned them, authorized for
that socket's own credential at fan-out. Nothing re-reads the feed per wake. The
projection is the feed owner's (`app/changes/readAccountChangesPage.ts`): the
compatibility kind filter, queued execution-run ids (one read per wake) and the
Session access witness (one batched read per wake per distinct credential;
sockets with equal demand, compatibility and credential facts share one page).
Each node delivers an Account's wakes in arrival order. A page covers exactly
its own wake, `(fromCursor - 1, toCursor]`: it never claims cursors it does not
carry, such as a wake its socket was excluded from or a settings-only
allocation, and a consumer behind it reads that gap. More rows than one page
carries is a `full` page. A failed authorization sends the bare
wake. Across nodes the server-side delivery event carries those unprojected
rows; each node authorizes them for its own sockets. Consumers apply a page
only when their cursor lies in `[after, nextCursor)` and read the feed for
reconnect catch-up, a gap, a full page or a malformed page. A Session the
credential cannot reach keeps its row as the access-loss event (cursor,
`unavailable` witness, and an authoritative deletion fact when that is what
happened) with none of its other change facts, in the read and pushed feed
alike. Every page, read or pushed, says whether more rows follow (`full`),
judged on the stored rows before any filter, so a page the filter shortened
still reads on.

An unindexed Collection successor keeps its exact row IDs and predecessor
cursor in the stored row. A page that covers the predecessor sends the row
IDs. An older checkpoint gets one Collection-scoped recovery hint for the
missing facts. An exact hint can name the 100 rows in a mutation batch plus
up to 200 rows affected by its admitted relation nullifications. Account KV
catch-up retains the addresses that fit in one 100-key bulk read. A reader
whose checkpoint covers the displaced addresses keeps receiving exact keys.
The shared projector strips storage-only coverage fields.

Settings-only allocations in current 0.3 development use the existing
`account-settings-changed` body with the latest committed Settings version.
The shared Protocol reader accepts only an exact, nonnegative integer
`settingsVersion` hint on `account/self`. Other changes in the same transaction
retain a separate generic wake; malformed, broader or unknown self hints remain
conservative. Both focused and secondary Home ingress route the typed fact
through the change planner and `homeAccountChange` owner. The UI publishes the
Settings document separately from other Account row identities, including on
mixed feed pages. Settings and catalog readers with a legacy Settings source
still receive the change. Profile, Home administration and Session-follow
readers retain their own change addresses. Focused catch-up still consumes the
durable feed, and unknown wakes retain conservative recovery.

When a Settings save coalesces with a broader `account/self` change, the
feed retains the earlier broad cursor in its stored hint. A page whose
checkpoint predates that cursor carries a broad invalidation and the Settings
version on `account/self`, which the 0.2 daemon reads. A page at or past that
cursor carries only the Settings version.

The unhinted `account/teams` row refreshes Team projections and the catalogs
that depend on Team authorization. The Session-list planner uses the addressed
Session and share rows published with actual Team or Group access changes.
The Home governance publisher attaches its changed facet to the existing
`account/home-governance` row. Only a policy change in the consumer's unread
cursor range revalidates Session lists. The coalescing writer retains the last
visibility cursor when an administrative write replaces the row. Account-local
lifecycle and authorization still publish `account/self`. Untyped governance
rows and unknown hints keep conservative Session-list recovery.

The development wake body optionally carries `changeKinds` and `entityIds`:
the deduplicated union of that recipient's generic-wake allocations in the committed
transaction. These are already server-visible routing facts, never hints,
titles, names or content. The feed remains authoritative; wake metadata does
not advance materialization or replace any feed row. Development UI socket
readers pass these advisory facts through the single `homeAccountChange` owner,
which makes kind-less, empty, unknown and Account/security wakes coarse before
domain relevance filters run. Advisory ids never prove feed consumption:
`feedPageConsumed` is emitted only after detailed feed planner dispatch and
exact Session-system-record invalidation. It is not a cursor checkpoint or a
materialization proof. Observed Session records revalidate from relevant wake
ids even while catch-up is held; secondary Home snapshot demand reuses the
existing change planner's domain classification. Reconnect, observer gaps and
blocked-cursor recovery retain their existing behavior.
Exact-Machine webhook wakes may omit these fields and retain coarse behavior.

For a Session-only wake, the existing explicit empty `sessionSystemRecords` set
proves that every coalesced publication passed the canonical strict row-hint
classifier. The Home change planner uses that fact and retained secondary-Home
membership to return exact row refresh ids; the secondary cache consumes those
ids without refreshing Session head/active/attention or the Machine inventory.
Unknown rows, absent proof, membership changes, mixed domains and reconnect
retain the existing snapshot recovery. No additional wire fact is required.

Artifact wakes may also carry optional `artifactKinds`, using the existing encoded
`Artifact.kind` values; durable changes carry the same optional array in their
hint. The UI change planner owns kind relevance, and Home observers can select
their exact kind without excluding a new share whose id is not yet local. Missing,
unclassified or incomplete hints retain coarse refresh, as do reconnect and
snapshot recovery. Coalescing retains the union of known kinds across a type
transition so both lists can invalidate; retained unknown history stays coarse.
These facts contain no private header/body and do not authorize reads.

A classified kind with no custom hint (`v1:other:` for a normal Doc) is complete
routing metadata. Bot template readers consume one planned page for ordinary
primary-Home changes. Their `includeCatchUpPending: 'recovery'` subscription still
hears unscoped blocked-cursor recovery and secondary-Home socket wakes. Primary
Artifact receipts carry the existing `changesCatchUp` fact so the Home owner can
exclude their duplicate catalog refresh while preserving immediate deletion
feedback for other observers.

- `Account.seq` is the Account change-feed cursor. `markAccountChanged` and its ordered set forms record publication intents during `inTx` domain work. At the terminal publication phase, their single owner locks the complete recipient union in sorted Account-id order, allocates cursors and persists coalesced `AccountChange` rows, then commits. PostgreSQL uses `FOR NO KEY UPDATE` for this phase. In current development, the admission owner reuses already-held serializing/exclusive locks when they cover every recipient; content admission still requires the terminal locking SELECT. Admitted work that records no publication operation allocates no cursor and emits no change wake. Ordinary writers acquire no further Session/resource locks after publication locking. The sole exception is the already-exclusively-admitted physical Account-erasure tail: its final `Account.delete` and existing FK cascades/SET NULL run after allocation through the same Account-owned operation seam. Cross-Account shared-Session writers admit the retiring member before resource locking, so they cannot hold those rows while waiting on its exclusive erasure entry. The Account lock stays held through commit: once a reader checkpoints C, no change at cursor ≤ C can become visible later. Coalescing permits cursor gaps; content-free socket wakes run through `afterTx`, and the durable feed owns recovery. The PostgreSQL Session point publisher derives retained display hints and explicit projection proof floors in its cursor-and-row write. Generic invalidation withdraws projection-only facts and preserves earlier cursor-stamped events.
- Ordinary PostgreSQL content admission takes compatible Account `FOR KEY SHARE` through `accountSessionOwnerMetadataFence.ts`, before resource locking and current-mode/current-authority reads. The complete entry set includes actual publication recipients as well as Accounts whose domain resources are affected; admitting only the actor can still cycle with a multi-Account exclusive operation. Sessions, grants and other mutable resources serialize their domain work through their owning row locks or CAS. In current development, Account-wide Collection, Pet and ordinary Artifact quota writers, and transition-stage cleanup, use the same owner's `serializing` intent (`FOR NO KEY UPDATE`): they serialize with each other while admitting unrelated content. Quota-configured Artifact grant/envelope writers and quoted Discussion admission join this cohort before resource locks to avoid reversing Artifact/Account order. Terminal cursor publication still conflicts with this lock. Mode/key/credential authority, authoritative lifecycle, retention-floor, identity and erasure mutations retain exclusive `FOR UPDATE`. Composed transition preparation selects exclusive admission before cleanup. Every caller chooses its strongest intent for the complete sorted audience at entry; an expanded or stronger nested request replays the attempt before acquiring another lock. `FOR SHARE` is unsuitable because it conflicts with cursor updates. MySQL retains early exclusive `FOR UPDATE` for all intents; SQLite retains its single-writer reservation. Provider differences remain inside the canonical owners.
- Session/Follow/Workflow, Machine, Artifact and Discussion audience owners recheck current recipients before domain work and during terminal publication. Growth beyond the captured audience aborts the attempt through existing `inTx` replay rather than extending the lock set out of order. Resource checks must account for the transaction's own mutations: creating a Session does not by itself mean the Account audience grew. Child-only and projection-only publishers still enter through their canonical resource owner before mutation: a nullable `AccountChange` foreign key can otherwise acquire a parent lock too late, including against physical deletion cascades.
- In 0.3 development, Automation definition and trigger writers include both requested and retained lifecycle sources in `workflowPublicationAudience.ts`. The existing publication-lock owner admits Accounts, then locks source Sessions and hosted Runs before the target Automation. Session-turn settlement and current-turn trigger registration therefore serialize at the source Session: registration first leaves a trigger whose completion admits its Run, while completion first rejects the terminal turn during registration.
- Physical Account erasure composes its cleanup scope with lifecycle admission before the first exclusive lock and rechecks discovery after acquisition. Session and Discussion cleanup own the retained authored/received grant predicates; erasure also includes owned Session deletion, responsibility cleanup and their workflow projections. These relationships belong to erasure admission, not the ordinary Account-status census. Cleanup cannot extend the admitted cohort or suppress surviving recipients, and the final physical-delete exception remains unchanged.
- In 0.3 development, erasure keeps the finished, settled Runs of Team-owned Workflows for that Team. `workflowRunErasure.ts` decides this once, from the Workflow Artifact's stored owner, before Sessions and Automations are deleted. A kept Run becomes a direct Run: it releases its Account link, its Automation and the person's private start input, reply context and failure detail. It keeps `AutomationRun.accountId` as its encryption binding and stores the owner's last currentness witness for later reads. Members open it with the key envelope they already hold; erasure creates none. All other Runs of the Account are deleted explicitly. A kept Run follows only the Home's Run retention limit.
- In 0.3 development, physical Account erasure deletes independent Session trees in batches under the purge's existing parent locks. Sessions with retained lifecycle relationships go through the ordinary Session-deletion owner so surviving recipients and linked resources receive their cleanup.
- Publication returns explicit `AccountChangePublication` handles, not an eagerly allocated number. Code that needs an outward cursor uses `transactionResult` to project the response after terminal allocation, or resolves the handle inside `afterTx`. Final Account-currentness projections read after queued Account mutations and allocation, before commit. The encryption coordinator prelocks its activation receipt during domain work; terminal publication atomically fills that receipt with the actual allocated cursor, preserving the activation-result constraint.
- In 0.3 development, Connected Account mutations use the Protocol-owned Connected Services Account-change builder: a known service publishes `account/connected-service:<pluginId>/<localId>` with `connectedServices: true` and its `connectedServiceRef`; bulk changes publish the separate `account/connected-services` entity. The existing per-entity coalescing and cursor filter retain exactly the services changed after a reader's checkpoint. Later settings or username writes carry no inherited service scope on `account/self`. The shared reader also treats retained predecessor `account/self` rows with `connectedServices: true` as broad invalidations. Broad changes and reconnect/cursor recovery require full invalidation. A mutation of a credential used by a Team writes one Connected Service row per affected Account. The custodian gets `account/connected-service-source:<pluginId>/<localId>` for a named service. Team readers get `account/connected-services-source` without the custodian's service identity. An unscoped mutation uses the account-wide row for every affected Account. The shared-source keys coalesce independently of personal service and Team membership rows. Real health and credential changes reach affected Team credential readers and the daemon's direct-material subscription. Ordinary service rows keep their existing service scope, and Team membership and Home authority still publish their own invalidations.
- In 0.3 development, every linked-identity change (link, unlink, relink, eligibility refresh, visibility, provider projection or namespace removal) publishes the Protocol-owned `account/linked-identities` entity with `linkedProviders: true` from `accountIdentityLifecycle.ts`, instead of an `account/self` hint. Its own coalescing row keeps the fact cursor-relative: a hint-free security `self` write in the same transaction (password removal) or a later settings/username write cannot replace it, which `self` replacement semantics would otherwise do. Readers use `readAccountIdentitiesChangeV1` (identity only) or `isAccountCurrentnessChangeV1` (identity plus every non-settings `self` change, for Team admission and shared-material currentness); both still accept retained or 0.2 `account/self` rows with `linkedProviders: true`. 0.2 clients treat the unknown Account entity as a profile and settings refresh.
- The 0.3 V4 credential reader includes committed health in its read-only top-level `health` field, beside the presentation-only `metadata` accepted by credential replacement and Account encryption migration. The daemon's status settlement compares the health seen by the invocation's final credential-currentness read before issuing a health mutation. An unchanged status preserves committed refresh timestamps and publishes no Account change; real status transitions and refresh-result settlement retain their fenced mutation and Team publication paths. Named-service invalidations reach only binding watches authorized for those services before reading the binding store; broad changes, registry replacement and durable binding changes retain their freshness checks.
- Account delivery-mute edits read and merge the current scope list in the terminal Account operation, then resolve their changed/disposition result through `transactionResult`. Compatible entry alone does not serialize list replacements. Session delivery-mute edits retain their Session resource lock before reading and merging.
- In 0.3 development, raw Account KV writes coalesce on `kv/self`. The Account change publisher unions retained key-address hints under its existing publication fence and compaction budget; an existing full or unknown hint stays broad after later exact-key writes. This preserves invalidation coverage for readers that have not consumed the earlier write. Hints contain addresses, never values. Plugin Account KV already publishes a whole-envelope `dataKv` full hint and keeps that separate contract.
- Connected Account delivery uses the [Connected Service Account update contract](./compatibility.md#connected-service-account-updates-unreleased-03). The durable row supplies the consumer's invalidation, including from a reconnect checkpoint.
- Entity deletion preserves the change's durable kind, entity id, hint and cursor. Nullable entity links reflect final materialized existence, matching their existing `ON DELETE SET NULL` semantics even when deletion followed the queued intent during domain work. They are not a reason to drop the removal invalidation.
- Complete non-database awaits—imports, asynchronous crypto, RPC and provider calls—before the transaction. Immutable Collection-contract preparation precedes admission; mutable intent, quota and readiness checks remain protected. Account-owned settings/feed writes join terminal publication where an earlier Account update would invert resource locking. Refusal and failed result projection roll back domain rows, counters and change rows together. This is an internal development-source transaction contract; it changes no cursor schema or client wire format. See [PostgreSQL row locking](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS), [MySQL locking reads](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html), and [SQLite transactions](https://www.sqlite.org/lang_transaction.html).
- Sessions and artifacts maintain their own `seq` for per-object ordering.

## Presence and activity

The current development server has separate session and machine presence owners:

- Machine heartbeats commit through `recordMachineAlive` in `sources/app/presence`. An admitted socket renews an already-active Machine with one conditional Machine-row write, preserving installation, lifecycle and monotonic-time fences. Renewal takes no Account publication lock, advances no Account cursor, publishes no Account feed change and sends no cluster or client message (released 0.2 UI clients are not a 0.3 consumer). Connect and offline recovery use `recordMachineAliveInTx` for their locked transition. An online/offline transition publishes once per recipient Account, including initial activation without inventing a historical outage. A semantic daemon-state writer recovering the Machine publishes its state and the return under the same Account lock; unchanged encoded daemon state returns before publication admission. After commit, the Machine deadline owner moves its existing timer to the admitted observation's expiry; continuous local renewals do no expiry-query work. Bootstrap and peer observations enroll an earlier validation wake without postponing the current timer, so a retired Machine row cannot hide a recreated lifetime.
- Released `session-alive` events enter `sources/app/api/socket/sessionUpdateHandler.ts`. The adapter delegates authorization, registration, and conditional liveness writes to `createSessionPublisherPresence`; machine batching is not a second session-presence writer.
- Session heartbeat coalescing retains the latest whole server-received observation tuple until shared persistence admission, including a heartbeat received while its flush is queued. Its next flush deadline is the earlier of 60 seconds after the preceding write settles and half the configured session expiry after that write's observation time. This preserves the default write budget while bounding durable observation age for short expiries. Delayed writes retain the observation time rather than inventing a newer heartbeat. Close/disconnect clears pending work, and generation/fence checks prevent a replaced publisher from refreshing its successor. Database failures remain observable and use the adapter's retry backoff; coalescing cannot guarantee liveness during an outage.
- `runPresenceTimeoutTick` reads durable timestamps and conditionally expires the observed Session fence. Machine deadlines first read the current row; a peer renewal reschedules without opening an expiry transaction. A due row still locks and rereads before publishing the committed offline transition. Timeout defaults belong to the Protocol server-config registry; a flush cadence does not define expiry. Runtime activity snapshots describe agent activity separately from reachability.
- After realtime delivery is ready, the server enrolls persisted presence deadlines in the background. A failed enrollment logs the database error code when classified and reuses the existing deadline wake and retry delay. Machines that disconnected before restart can settle offline after the database recovers.

These are development-source semantics, not a claim that every published server already contains them.

The unreleased desktop island and pet share
`activity/delivery/sharedActivityProjection.ts`. Every admitted Session passes
through `classifyBotActivity` over the existing WorkStatus result, yielding
`needsYou`, `working`, or `quiet`. Exact-Home desktop-overlay delivery admission,
muting, audience and privacy apply before either presentation receives content,
including the mobile/app-shell pet. Neither presenter scans transcripts to infer
activity. The island's `visible` result is an admitted needs-you Session or a
nonempty N3-selected Bot face strip; ordinary working Sessions and quiet
completions remain reachable when opened without lifting rest. The pet maps that
same activity to sprite poses, retains independent enable/selection preferences,
and suppresses its tray while the enabled island role is available. Dismissals
retain the shared attention-record identity; a later ask is a different record.

The development Session-awareness presenter keeps reported `background_active`
work in the shared Working bucket even when its observation freshness is stale.
The localized presenter says "awaiting updates" and retains paused motion;
observation age does not settle the work. List placement, Work filters and report
rollups consume the same presentation owner. Idle activity, offline presence,
archive and admitted requests keep their normal precedence. These are development
source semantics, not a statement about a published UI.

The development UI reconciles public lifecycle facts through
`sessionLifecycleProjection.ts` at full Session apply, list replacement, and list
patch publication. Full hydration uses the retained detail and the current
Home-qualified row before the existing detailed thinking-grace and resume owner
runs. The ready-event tuple and protocol runtime-activity revision merge therefore
survive older HTTP responses, including the first hydration of a cached row.
Device-local presence remains separate from durable `active` state. Pending flags
retain a newer cached observation tuple without fabricating detailed request
counts; detailed zero-count presentation keeps its existing null request-age
semantics. Metadata layout, access, safe locked titles, viewer unread state, and
content hydration keep their existing owners. The socket urgency classifier
publishes turn-status and runtime-status changes through its existing urgent path;
timestamp-only activity keeps its existing window.

Archive progress in the development UI belongs to the transient
`SessionsDomain.sessionArchiveOperations` map, keyed by Home-qualified
`SessionAddress`. Direct, stop-and-archive, and bulk UI actions claim it after
confirmation; object-identity settlement cannot retire a later operation.
The UI Action adapter borrows that exact admission object. Report Stop and Archive
share child admission within the same invocation; terminal children release their
own progress while the lead remains pending until its caller settles. Invocation
cleanup releases remaining owned admissions without replacing the domain owner
or serializing these objects into Action inputs.
Existing row and index projections derive Archiving presentation and pending
visibility from that owner, without changing authoritative membership or generic
attention retention. Home identity discovery resolves retained aliases through
the existing profile owner. Archive and unarchive completion patch the captured
Home's rows and memberships; a focus change cannot write a same-id Session on
another Home. Account replacement or logout retires the affected Home's pending
operations; focus changes and same-account reauthentication preserve them.

The archive network stage has one 75-second lifetime through carrier acquisition,
readiness, request headers, and response consumption. Stop completes before that
clock starts; unarchive retains its existing request lifecycle. The HTTP owner consumes the
archive response while cancellation and captured authority remain live, and the
operation applies local results only after that request returns. Timeout or
caller/account cancellation releases UI admission. A timeout can follow a server
commit, so it is a failure to confirm completion, not evidence that the server
rolled the write back. Existing reachability startup and carrier custody keep
their own owners. Context settlement releases a carrier that arrives after caller
cancellation without cancelling a shared native dial. An active-session conflict
fails immediately; the UI does not poll or repeat Stop. A missing runner permits
one authoritative archive attempt.
Accepted Stop and ordinary disconnect do not establish runner exit: inactive
state still requires acknowledged, fenced publisher Close, a proven machine Stop,
or the existing presence-expiry path.

## Storage and persistence
### Database (Prisma)
In 0.3 development source, `sources/storage/prisma.ts` constructs runtime and
maintenance clients with `errorFormat: 'minimal'` for every database provider.
This disables Prisma's per-query source call-site capture in development and QA,
while retaining error messages, codes and metadata for `inTx` and the shared HTTP
error handler. Server diagnostics do not depend on Prisma source snippets.

Embedded PostgreSQL connections use the storage-owned
`pgliteFramedSocketServer.mjs` transport in development source. It assembles
complete PostgreSQL protocol messages before passing them to PGlite; TCP chunks
may split a large bound payload or contain several messages. Runtime and
migration entry points share this transport.

Prisma models live in `prisma/schema.prisma`. Key tables:

```mermaid
erDiagram
    Account ||--o{ Session : owns
    Account ||--o{ Machine : owns
    Account ||--o{ Artifact : owns
    Account ||--o{ UserKVStore : owns
    Account ||--o{ UsageReport : tracks
    Account ||--o{ UserRelationship : has
    Account ||--o{ UserFeedItem : receives

    Session ||--o{ SessionMessage : contains
    Session ||--o{ AccessKey : grants

    Machine ||--o{ AccessKey : receives

    Account {
        string publicKey
        string profile
        int seq
    }

    Session {
        string metadata
        int seq
    }

    Machine {
        string metadata
        string daemonState
    }

    Artifact {
        string header
        bytes body
        string key
    }
```

- `Account`: public key identity, profile, settings, seq counters.
- `Session` + `SessionMessage`: explicit plain or encrypted metadata/message content
  selected by the persisted Session mode.
- `Machine`: explicit plain or encrypted metadata and daemon state selected by the
  persisted Machine representation.
- `Artifact`: explicit plain or encrypted header/body plus its mode/key marker.
- In current 0.3 development, a `review.v1` Artifact keeps its title, comparison,
  round history and qualified run references in that content. Its one-to-one
  `ReviewMetadata` relation holds only source identifiers, subject/source kinds,
  current round, lifecycle state and timestamps for discovery. Source identity
  includes `originRunId`, the Run whose comparison opened a Review. It records
  provenance at creation after the existing Run read check. It conveys no access
  to either record. It also includes `workflowRunId`, the Workflow run that
  created the Review. A direct
  composed Review publishes without that id while its Workflow is being admitted;
  after `workflow.run.start` succeeds, the existing Artifact update attaches the
  id once without restarting the round. A refused start leaves no unborn run id. Each round
  also records `sourceSessionId`, the Session whose changes it reviews, and
  `sourceSessionSeq`, that Session's message seq read by the server when the
  round started. Session-scoped Review admission retains that source even when
  a habit or trigger launches detached reviewers without a comparison capture;
  an explicit comparison Session remains the source when present.
  `listUnreviewedSessionChangedFilesV1` decides which Session
  changes no completed round covered. The existing
  Artifact mutation calls `writeReviewRoundState` in the content transaction:
  one start and one whole-round settlement, including reviews with no findings.
  Historical rounds stay in the sealed content; there is no round table or
  per-reviewer progress mirror. Later rounds preserve the Review's creation
  source identity, and conflicting content writes surface the existing Artifact
  version conflict without a hidden round retry.
- `AccessKey`: encrypted per-session-per-machine access keys.
- `UserKVStore`: domain-owned opaque bytes with optimistic versions; each domain,
  such as Todo, owns its plain/encrypted envelope.
- `UsageReport`: usage aggregation per session/key.
- `UserRelationship` + `UserFeedItem`: social graph and feed.

### Cloud operator economics (0.3 development)

Cloud Plans enables a server-only revenue and cost source. Verified Polar orders,
refunds and dispute transitions, plus authenticated RevenueCat events, write
idempotent `BillingRevenueEntry` movements. RevenueCat event IDs distinguish charged
renewals even when their transaction IDs match. The ledger preserves a correction's
purchase timestamp so it can link the correction to the matching charge in either
delivery order and reconcile referral eligibility in the same transaction. Financial
rows keep their amounts after Account erasure, while the Account foreign key is set
to null.

`PlanSubscriberPeriod` keeps when an Account or Team starts and stops paying for a
plan. `subscriberPeriods.ts` writes it in the transaction that applies a verified
provider answer, next to `PlanSubscriberOccupancy`, so a repeated event finds the row
as it should be and writes nothing. A subject has one open row: with several paid
subscriptions the highest plan counts, and a Team is one subscriber whatever its
seats. Another plan closes the row and opens the next, both marked as a change. A
subscription the provider still retries stays open; a planned end counts when it
happens, and a refund only when it ends the plan. Trials, sandbox purchases, shared
family purchases and granted plans aren't recorded. The table holds months, not times,
and no provider id. Account and Team erasure end the open row and remove its subject.
Whoever already paid when the table was created is recorded with the next provider
answer and the start it gives. The same plan paid again in the month it ended reopens
its row, because a store can report a renewal late; a gap across a month boundary
stays an end and a new start. If the former Account is read again after a Store
restore but before the Store reports the transfer, its end can appear one month late,
because the row can't tell that purchase from a second one that really ended then.

`OperatorCostRateVersion` is the persisted rate authority. Deployment configuration
can seed version 1 once. An active Home owner can inspect rate history and append a
card based on the version they read. A saved card takes effect when the server
commits it, and the same transaction records its version in Activity.

The retention worker records Artifact and Account-prefix Backup Vault bytes on
the UTC day it observes them. It can also settle late Voice usage on the preceding
day using the storage amounts already recorded for that day.

Economics Overview returns period totals without Account rows. Overview,
Account detail, and CSV reconcile indexed Voice usage with daily costs using
the rate effective at the conversation time. Missing daily snapshots mark costs as
incomplete. Account erasure flushes saved Voice usage before the source rows
cascade, removes the personal rollup key and retains amounts in period totals
and exports. Economics reads and rate edits require an active Home owner.

The operator analysis Action projects those same facts for an explicit UTC
period. It groups observed activity by the Account's recorded plan or signup
month. Accounts with comparable USD figures are ranked by recorded cost less
net revenue, including profitable and break-even Accounts. Alerts count only
Accounts whose cost exceeds net revenue. Revenue stays grouped by currency, and
Accounts with other revenue currencies are counted separately from the ranking.
Overview and Alerts account for observed Accounts with revenue and no cost
snapshots. The statement leaves profit unreported if costs are unmeasured and
labels profit based on partially measured costs as estimated. Ranked payer
status uses the period's positive gross revenue, even when fees absorb it.
The period reader also projects whether the UTC month is open or the ledger
has a pending verified movement in the period. CSV includes the cost
coverage mask and reports a zero total only when cost measurement is complete.
By Plan uses the recorded product from verified settled movements when it can
identify the payment plan or add-on. Rows attributed to the Account's current
plan are labelled as such, including Account service costs. Cohorts count
retained Accounts by their UTC signup month and count their first positive
settled payment before the selected period end. Cohort churn is unavailable
where retained access and renewal facts are insufficient. CSV for either tab
uses the same group projection. The owner-wide default export still provides
account-level period facts and fixed costs.

By Plan also returns the subscriptions of each recorded month in the period: started,
ended and paying at the month's end (now, while it is open) per plan, with Teams apart.
`recordedSince` names the first recorded month. Earlier months aren't in the answer or
in the CSV, and the App says that they aren't recorded.

Home Economics admission requires an active Home owner and the server's
paid-plans decision.

### Transactions and retries

```mermaid
flowchart TD
    Start([inTx call]) --> Begin[Begin Transaction]
    Begin --> |Explicit isolation or ReadCommitted default| Exec[Execute Operations]
    Exec --> Commit{Commit}

    Commit --> |Success| After[afterTx callbacks]
    After --> Emit[Emit Socket Updates]
    Emit --> Done([Complete])

    Commit --> |Confirmed conflict or stale fenced audience| Retry{Retry?}
    Retry --> |Yes| Begin
    Retry --> |Recovery exhausted| Fail([Typed conflict error])
```

`inTx()` wraps Prisma transactions with:

- In 0.3 development source, ReadCommitted is the PostgreSQL/MySQL default. Named cross-row invariants retain Serializable. `inReadSnapshot` owns the read-only coherent-view policy: PostgreSQL RepeatableRead without SSI predicate locks, retaining the existing MySQL and SQLite isolation/read-snapshot behavior. Content capture, Home configuration, directory listing and standalone Session recipient census consume this policy; their composing writers retain their own transactions.
- Account cursor publication does not make Serializable a writer default. A PostgreSQL snapshot taken before an unrelated cursor advance cannot later lock or update that Account version, even when the writer's domain rows do not conflict. RepeatableRead writers have the same concurrent-update failure. Use ReadCommitted when the canonical resource locks, conditional writes and current admission rechecks protect the complete mutation; terminal rechecks run through `beforeAccountChangePublication` after the ordered Account locks and acquire no further resource locks. Retain stronger isolation only for a named rule the existing guards do not cover. A coherent multi-query read, same-row stale overwrite and cross-row write skew require different proofs; an isolation comment or unique row identity does not establish that proof. See [PostgreSQL transaction isolation](https://www.postgresql.org/docs/16/transaction-iso.html).
- Home-directory upsert, delete, preferred-Home assignment and issuer-link replacement/deletion use the existing exclusive Account admission before capturing descriptor revisions, first-Home preference or displaced issuer binding. Standalone writers use ReadCommitted; composed sign-in writers select their strongest complete audience at entry and reuse that admission. Descriptor monotonicity, preference existence and exact displaced-binding approval invalidation remain with the directory owner rather than transport wrappers. Fresh native provisioning with an invitation admits the existing Team audience and prospective Account together before any provisioning write, so invitation acceptance does not discover a wider cohort after admission.
- RepeatableRead admits read-only serialization anomalies: a stable view need not match any serial ordering with overlapping writers ([PostgreSQL isolation](https://www.postgresql.org/docs/16/transaction-iso.html#XACT-REPEATABLE-READ)). The content owner captures admission, content and mode/key bindings together once. Finite admitted work finishes under that capture; a new request independently admits current authority. The Home owner promises a request/job configuration snapshot, with mutation admission in its own transaction. Neither read owner certifies cross-transaction business invariants or serial ordering with writers.
- `singleStatementRead: true` (with `readOnly: true`) declares that the callback issues exactly one read statement. PostgreSQL and MySQL run it on the primary client with no transaction, because the frame costs more CPU than the read; SQLite keeps its read snapshot. Signed-credential Account currentness, Account Settings and encryption GETs, the changes-feed cursor read and the PostgreSQL Home configuration snapshot use it. A second statement, `afterTx` or a `prepare` fence needs a real transaction, and `inTx` refuses the option with `prepare` or a deadline/timeout. These reads carry only an operator's `statement_timeout`, like any direct query; the transaction statement budget never applied to them before their SQLite read-snapshot migration. A cancelled read (SQLSTATE `57014`/`55P03`) projects through the same typed 503 codes as a transaction.
- PostgreSQL `readOnly: true` declares `SET TRANSACTION READ ONLY` before the caller's queries on every attempt. Persistent-table writes then fail; isolation, retry and deadline accounting stay with `inTx`. It does not enable `DEFERRABLE`, which can block snapshot acquisition ([PostgreSQL transaction modes](https://www.postgresql.org/docs/16/sql-set-transaction.html)).
- Automatic retry on `P2034`, PostgreSQL serialization/deadlock failures and stale fenced audiences, using the existing provider-owned recovery budget.
- In current 0.3 development source, Artifact grant, revoke and recipient-key-envelope HTTP mutations use named ReadCommitted transactions. Their shared Artifact owner admits the complete Account audience before locking the Artifact parent, fences mode/key authority changes and rechecks recipients after admission and at terminal publication. This avoids invalidating a Serializable snapshot when an unrelated Artifact, Session or Account publisher advances the same Account cursor. Quota-enabled writers consume the existing `serializing` admission cohort.
- Optional `prepare` runs before each attempt and returns a transactional fence, invoked after the wrapper's PostgreSQL SHOW/SET utility commands and before callback reads. In current 0.3 development source, HTTP Session Archive/Unarchive and ordinary Layout-1 tag create/rejoin prepare their complete publication audience, then lock and recheck it before admission reads. Discussion Archive/Restore uses the same lifecycle through its canonical Discussion audience owner, including participant and Follow-destination Sessions; changed ownership or an expanded audience replays preparation. These archive operations and fenced tag admission use ReadCommitted. Initial Folder/Tag placement holds Account content admission through assignment commit; the organization deletion owners take exclusive Account admission before reading their tree or assignments, preserving active-resource predicates without certifying unrelated cursor writes. Creation-time direct/Team grant admission retains its canonical eligibility reader after terminal Account locking. Discussion participant policy is captured at request admission; slot binding and Follow publication remain transactional. A tag identity appearing or changing during preparation replays discovery before rejoin. Composed resource rules stay with their admission owners; each remaining isolation opt-in needs its own invariant proof. Other callers keep their existing path and budgets.
- Public Profile publication, consent updates and withdrawal share one exclusive Account admission reader, including identity-driven withdrawal. Moderation and handle reclaim admit the complete Home-governance audience before authorizing the operator. Account-local Profile transfer preparation and activation take the existing exclusive Account admission before checking their complete row census, including the canonical import shared-resource classification; foreign Artifact/Secret inventories retain their separate admission requirements. These are development-source transaction choices; public requests, responses and stored formats are unchanged.
- Session organization counts, hierarchy and whole-order replacement share the existing exclusive Account admission through `organization/changes.ts`, before reading the aggregate. Session-specific operations admit their complete Session audience at that strongest intent initially; nested import owners reuse it without widening or upgrading. Creation placement retains its opposing content admission. Private reply-progress HTTP/socket writers instead use the existing exact original-JSON CAS and current linked admission at ReadCommitted; they allocate no Account cursor and do not introduce a second progress owner.
- `afterTx()` to emit socket updates after commit.

In 0.3 development source, PostgreSQL transactions share one absolute operation deadline across preparation, local admission, native acquisition, callback SQL and retry backoff. `inTx` uses the caller's deadline when supplied; otherwise it derives one at entry from the configured maxWait plus timeout (normally 10 + 15 seconds). Retries never renew that allowance. Whole-transaction replay is limited to structured concurrency aborts (`P2034`, SQLSTATE `40001`/`40P01`) and explicit domain replay requests, within the existing retry cap and backoff. Expired `P2028`, internal execution expiry, statement cancellation (`57014`) and ordinary lock timeout (`55P03`) settle without another attempt. Expired execution and statement/lock-budget expiry use `database_transaction_timeout` HTTP 503; exhausted conflicts use `database_transaction_conflict_exhausted`. Cancellation without evidence of expiry retains its rollback classification; unknown commit outcomes remain distinct. SQLite retains its own retry budget.

Local admission and native transaction acquisition consume the same acquisition budget. Callback entry rechecks that budget before user work, including when a transaction pooler delays BEGIN beyond Prisma's own pool wait. An expired PostgreSQL entry settles without running user work, `afterTx` or another acquisition attempt. Request-deadline and acquisition exhaustion both project through the shared HTTP error mapper as 503 `database_connection_unavailable`. This entry check prevents a late commit; it does not interrupt a BEGIN still queued at the pooler.

For a mapped PostgreSQL acquisition timeout, the existing `storage-tx` warning carries the request ID when available and names the phase as `local-admission` or `transaction-start`. The primary server pool snapshot reports `totalCount`, `idleCount`, `waitingCount`, `max`, and `pool_timeout` in seconds. The snapshot describes the instant the server handles the failure. A timed-out waiter may have already left the queue. The warning uses the default log signal, even with trace instrumentation disabled.

Account publication holds its row locks through commit. The required lock order is the complete prospective Account audience in id order before Session write locks or the retained owner-metadata fence. Session discovery includes retained grants on unpublished Sessions and inactive Accounts, so later publication or reactivation cannot introduce an unfenced reader. The same census covers manager Follow destinations, managed source Sessions and requested lifecycle Automation publications. After acquisition, the canonical Session helper rechecks the audience; an expanded audience rolls back and replays the whole transaction instead of extending locks out of order. Grant/membership/Account-status writers fence their affected Session audiences before mutation. Pending admission similarly rechecks its selected Machine/controller after acquisition.

Workflow publication composes Run/watchers, review Sessions, Automation and eligible managed-controller audiences before any owner-mode or domain write fence. Session lifecycle producers include that composed audience before their first lock. These helpers acquire locks only; `markAccountsChanged` remains the single cursor-allocation/publication owner. A Session-only presence touch that allocates no Account cursor needs no Account prelock. Serializable alone does not prevent Account/Session deadlocks.

The storage-owned `transactionErrors` classifier recognizes conflict exhaustion, acquisition failure and deadline expiry; transports retain their own envelopes. Provider catalog and Artifact mutations preserve typed HTTP 503 refusals. Pending operations use their existing `transaction-unavailable` result, and Machine admission projects the existing `session_input_storage_unavailable` rejection. Raw connection failures do not establish rollback. SQLite transport/execution ambiguity remains an unknown outcome even if a later attempt rolls back or fails acquisition; caller deadlines retain their typed error and original cause. Diagnostics report the transaction class and last driver's SQLSTATE/code, failed-statement relation and fixed conflict-message summary when available. Unknown driver messages, SQL, parameters and driver DETAIL are omitted; a failed-statement relation does not identify the conflicting relation.

In development source, the Account admission owner sets PostgreSQL `application_name` once per managed write attempt, immediately before its first Account lock. It uses one transaction-local utility `SET LOCAL`, preserving the caller's first-snapshot ordering; `SELECT set_config` would establish a Serializable snapshot early. The value is the existing transaction class followed by the validated web-latency request id, or `unattributed` without that trace context. PostgreSQL's 63-byte limit shortens the class prefix when needed while retaining the full request id. Commit or rollback restores the backend's previous application name. Transactions without Account admission, unmanaged callers, SQLite and MySQL receive no attribution statement. A matching loaded server with `HAPPIER_WEB_LATENCY_TRACE=1` is required to join idle Account holders to request traces; transaction age and last SQL alone do not establish lock-hold duration or its cause.

The same opt-in development trace distinguishes Session RPC connection, issue and ACK wait; runner outbox persistence, delivery-slot admission and transcript socket ACK; and server publisher queue admission versus execution. `socket.transcript-observation.ack` marks the successful observation response immediately before invoking its callback, not proof that the caller received it. Actor resolution and realtime/ready publication can follow that marker, so the complete socket-handler span is not an ACK latency. Successful `db.*` spans require trace-level server logs; other phase summaries use debug. Request roots are process-local: join the caller, runner and server using the owned Session and a single unambiguous original operation, not an assumed shared UUID. The default Session RPC ACK budget is 20 seconds after connection; whole-command time additionally includes startup and admission outside that wait.

Development source adds one content-free `db.transaction.phases` record per managed interactive `inTx` attempt with `HAPPIER_WEB_LATENCY_TRACE=1` and `HAPPIER_SERVER_LOG_LEVEL=trace`. It records the original entry/deadline, configured and bounded allowances, local admission submit/acquire, native callback start/end, publication completion and native settlement; unreached phases are null. Existing SQL spans carry the same request id and attempt id, so their durations and completion timestamps distinguish SQL from gaps between statements. Settlement uses the transaction owner's existing certainty (`committed`, `rolled-back`, `not-started` or `unknown`); P2028 discovery is a fixed query, batch query, or commit label, with numeric native timeout/elapsed and SQLSTATE when exposed. No SQL, parameters or raw Prisma messages enter these records. Disabled capture adds no trace state, clock or timer work. This capture does not itself identify a lock holder or explain time in client/event-loop gaps; those require contemporaneous evidence.

The Availability materialization inventory selects additional statement detail under those same trace settings. The `plugin-availability.inventory` attempt joins the PostgreSQL pool checkout and its starting pool snapshot to the named Account, Machine, installation and release reads. Driver query spans carry the number of returned rows and include PostgreSQL execution, network delivery, pg/adapter conversion and time waiting for the JavaScript event loop. An executor-only duration needs PostgreSQL evidence such as an isolated execution plan. The packed-installation statement counts database groups. Its unpack, grouping and admission spans count logical installations and show the application work around the reads. The trace carries phase labels, counts and timings without statement or inventory values.

Exhaustion diagnostics distinguish Prisma P2028 as `acquisition-unavailable`, `expired-timeout`, `transaction-not-found` or `unclassified` in `prismaTransactionErrorKind`, using the existing recovery classifiers. Acquisition exhaustion records `outcome: acquisition-unavailable`; execution or statement-budget expiry records `outcome: deadline-exceeded`; other confirmed rollback exhaustion records `outcome: conflict-exhausted`. These labels do not change retry or outcome-certainty policy, and never include raw Prisma messages. Team restore and credential deletion supply `teams.restore` and `teams.credentials.delete` transaction classes to this same owner and Account admission label.

This development-source pattern is used for multi-write operations like batch KV mutation and session deletion.

Home-login redemption prepares required authenticated descriptor publication before opening its Serializable link/approval/Account/token transaction. Preparation owns the publication queue, native status observation and durable continuity IO. Immediately before issuance, the descriptor owner rechecks the running Home's identity, configured authentication origin/ingress and current endpoint lifecycle/key without IO. A destination change during admission is rejected; descriptor revision and routing hints do not change credential identity. Continuity records preserve publication ordering and cannot replace the running endpoint's lifecycle authority.

In 0.3 development source, Home approval creation, expiry shortening and decisions publish a content-free Account change through that transaction owner. A visible approval reader demands its Homes through the existing Account-change subscriptions and concurrent Home connection lifecycle, including Homes outside the selected view. Connection-only demand does not acquire Session or Machine inventories and ends with the last visible observer; selecting the Home upgrades the same connection. Readers revalidate on Account wakes, reconnect and foreground. Discovery polling remains pending live proof of this replacement; hidden readers withdraw both polling and connection demand. These wakes never authorize approval, issuance or revocation: the existing fresh authority checks still decide every effect.

### Blob storage

`storage/blob/files.ts` selects local disk or S3-compatible storage through
`HAPPIER_FILES_BACKEND`. `uploadImage` processes public uploads and records their
metadata in `UploadedFile`. In S3 mode, public objects use `S3_BUCKET` and
`S3_PUBLIC_URL`.

The files lifecycle probes public and private S3 separately at startup. If the
public probe fails or its configuration is invalid, the lifecycle retains a
typed unavailable state and writes one startup warning with its reason. Auth,
API and Session readiness proceed. `GET /v1/features` exposes the two states in
`capabilities.fileStorage`. An unavailable public bucket rejects public
file operations and a separately healthy private bucket remains usable. An
unavailable private bucket rejects private content access and uploads whose
destination is that backend. Fix the storage fault and restart the Home to
probe again.

In 0.3 development, private Artifact bytes and new Account Pet assets use the
selected private backend. For S3, provision `S3_PRIVATE_BUCKET` separately from
`S3_BUCKET` and leave anonymous access disabled. A binary Artifact upload on a
Home with no private bucket returns HTTP 503 with `private_storage_unavailable`
and reason `s3_private_bucket_missing`.
Pets imported while the Home uses local storage keep disk-owned locators,
including after a switch to S3. Keep the original private volume available
for reads and erasure.

Ordinary binary Artifact uploads by the owning Account use a read snapshot to
refuse an over-budget upload before private storage IO when limits are set.
The existing serialized mutation still enforces the limit. When concurrent
uploads pass the snapshot and one later exceeds quota, the server returns HTTP
413 and discards that upload through the existing private file custody owner.

In 0.3 development, `artifactStorageService.ts` composes the Account storage
inventory from the records that own each kind of data. The Account read uses
the authenticated Account. A Discussion read uses the existing Discussion
read admission and charges live attachments to the Discussion owner. The
database computes the scope summary and returns one size-ordered page with a
cursor. Rows carry storage locations and byte counts. Attachment rows carry
the Discussion, message and attachment IDs and the viewer's removal
permission. The removal Action and inventory use the same Discussion authority
check, which admits the message author and Discussion owner. Artifact rows
carry the viewer's per-Artifact trim permission from the revision policy.
Clients resolve attachment names from
the owning message content and open encrypted envelopes with their keys.
The Discussion messages endpoint can read one exact message ID or a sequence
page.
The Artifact budget includes current content, retained versions and stored
file blobs counted once per Artifact. Pets and plugin collections use their
own budgets. See [Artifact and storage Actions](./actions.md#ordinary-account-artifacts-development).

A Home-generated Account sign-in notice can be written at the Account's Artifact
limit. Its bytes count toward usage, and the per-document limit still applies.
Backup Vault and moderation notices follow ordinary Account limit admission.

### Redis
A Redis client is initialized in `main.ts` and pinged at startup. It can be expanded for caching or pub/sub if needed.

## Data confidentiality model

```mermaid
graph TB
    subgraph "Mode-aware persisted content"
        C1[Session metadata]
        C2[Agent state]
        C3[Daemon state]
        C4[Message content]
        C5[Artifacts]
        C6[KV values]
    end

    subgraph "Server-readable values"
        S1[GitHub OAuth tokens]
        S2[Connected-service credentials]
        S3[Plain settings]
        S4[Plain sensitive artifacts]
    end

    C1 & C2 & C3 & C4 & C5 & C6 --> |plain envelopes or opaque E2EE| DB[(Postgres)]
    S1 & S2 & S3 & S4 --> |optional at-rest KeyTree from HANDY_MASTER_SECRET| DB

    style C1 fill:#e1f5fe
    style C2 fill:#e1f5fe
    style C3 fill:#e1f5fe
    style C4 fill:#e1f5fe
    style C5 fill:#e1f5fe
    style C6 fill:#e1f5fe
    style S1 fill:#fff3e0
    style S2 fill:#fff3e0
    style S3 fill:#fff3e0
    style S4 fill:#fff3e0
```

- E2EE content remains opaque ciphertext to the server. Plain-account and
  plain-Session content is intentionally server-readable and uses strict domain
  envelopes, sometimes base64-encoded by byte-oriented routes.
- Artifacts and domain-owned KV values may be plain or encrypted; base64 is transport
  encoding and does not imply confidentiality.
- The server encrypts service tokens and may seal selected plaintext Settings,
  Connected Service credentials, and Artifact content using the KeyTree derived from
  `HANDY_MASTER_SECRET`. This persistence-only sealing is not E2EE and never appears
  on the public wire.

## Integrations
- **GitHub**: OAuth connect + webhook verification, optional if env vars are set.
- **AI vendors**: encrypted token storage for `openai`, `anthropic`, `gemini`.
- **Voice**: RevenueCat subscription check + ElevenLabs token minting.
- **Push tokens**: stored for later notification delivery.

## Observability

In 0.3 development source, Prisma validation failures reaching the global HTTP
error handler return the opaque HTTP 500 envelope with code
`database_query_validation_failed`. The existing shared-QA/latency query extension
captures model and operation at the query boundary. `storage/prismaErrors.ts`
projects recognized validation sentences into field/argument names only; request
logs and sanitized exception monitoring never receive the invocation or its
values. Failures outside that extension retain unknown model/operation rather
than inferring them from query text. This diagnostic is distinct from shared-QA
P2021/P2022 schema mismatch guidance and adds no retry or database write.

- `/health` route checks DB connectivity.
- Metrics server exposes `/metrics` for Prometheus.
- HTTP request counters and duration histograms are captured via Fastify hooks.
- WebSocket event counters and connection gauges are in `metrics2.ts`.

## Key implementation references
- Entrypoint: `apps/server/sources/main.ts`
- API server: `apps/server/sources/app/api/api.ts`
- Socket server: `apps/server/sources/app/api/socket.ts`
- Event routing: `apps/server/sources/app/events/eventRouter.ts`
- Presence: `apps/server/sources/app/presence`
- Storage: `apps/server/sources/storage`
- Prisma schema: `apps/server/prisma/schema.prisma`
