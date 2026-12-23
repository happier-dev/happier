# Happier Server

Synchronization backend for Happier clients with explicit E2EE and plaintext storage
modes.

## What is Happier?

Happier Server synchronizes Sessions and account data across devices. E2EE content is
client-encrypted and opaque to the server. Plain-account and plain-Session content is
server-readable by design and remains protected by authentication, authorization,
recipient projection, and TLS.

## Features

- 🔐 **Explicit privacy modes** - E2EE content stays opaque; plaintext content is
  intentionally server-readable
- 🎯 **Minimal Surface** - Only essential features for secure sync, nothing more
- 🕵️ **Privacy First** - No analytics, no tracking, no data mining
- 📖 **Source available** - Public code you can audit and self-host for free (FSL-1.1-MIT, each version becomes MIT after two years)
- 🔑 **Multiple auth methods** - Device-key challenge plus configured OAuth/OIDC,
  GitHub, or mTLS methods
- ⚡ **Real-time Sync** - WebSocket-based synchronization across all your devices
- 📱 **Multi-device** - Seamless session management across phones, tablets, and computers
- 🤝 **Session Sharing** - Collaborate on conversations with granular access control
- 🔔 **Push Notifications** - Notify when coding Agents finish tasks or need
  permissions, subject to the selected content mode and projection policy
- 🌐 **Distributed Ready** - Built to scale horizontally when needed

## How It Works

For an E2EE Session, clients generate keys locally and send opaque ciphertext. For a
plain Session, clients send an explicit plain content envelope and the server can
process it. Account, Session, server-at-rest, device-local, and transport keys have
separate owners; a bearer token is never converted into an encryption key.

Genuine plaintext accounts are token-only and hold zero Account E2EE material.
Mode-aware readers and storage are being expanded before activation; the complete
token-only external-auth/UI/daemon onboarding flow is not production-active until the
remaining account-data migrations and composed checks land. Do not infer activation
from environment variables or schemas alone.

### Session Sharing

Happier Server supports secure collaboration through two sharing methods:

**Direct Sharing**: Share sessions with specific users by username, with three access levels:
- **View**: Read-only access to messages
- **Edit**: Can send messages but cannot manage sharing
- **Admin**: Full access including sharing management

**Public Links**: Generate shareable URLs for broader access:
- Always read-only for security
- Optional expiration dates and usage limits
- Consent-based access logging (IP/UA only logged with explicit consent)

E2EE sharing distributes encrypted Session data keys to authorized recipients. Plain
Session sharing uses server authorization and recipient projection without a Session
data key.

## Hosting

**You don't need to self-host.** The hosted Happier Server at `api.happier.dev` and
self-hosted deployments use the same mode-aware contracts. The privacy guarantee
depends on the selected mode: E2EE content is opaque to the server; plain content is
readable by the live server. Self-hosting changes who operates that server, not the
meaning of either mode.

## Server flavors

Happier Server supports two flavors that share the same API + internal logic. Flavors are **presets** (defaults); you can override individual backends via env vars.

- **full** (default, recommended for production): Postgres (default) or MySQL 8.0.17+ + Redis (required for multi-replica Socket.IO) + S3/Minio-compatible public file storage (default) or local files (`HAPPIER_FILES_BACKEND=local`).
- **light** (recommended for self-hosting/testing): SQLite (default) or embedded Postgres via PGlite + local public file storage served by the server under `GET /files/*`.

## Required environment (full flavor)

For the complete runtime environment-variable reference (including advanced/internal toggles and legacy aliases), see:

- [Server environment variables](../docs/content/docs/self-hosting/env.mdx)
- canonical template: `apps/server/.env.example`

The full flavor expects these env vars to be set:

- `HAPPIER_DB_PROVIDER` (optional, defaults to `postgres`). Supported: `postgres`, `mysql`, `pglite`, `sqlite`.
- `DATABASE_URL`, for example:
  - Postgres: `postgresql://user:pass@db.example.com:5432/happy?sslmode=require`
  - MySQL 8.0.17+: `mysql://user:pass@db.example.com:3306/happy`
- `HANDY_MASTER_SECRET` (used to derive auth/encryption secrets). Keep it stable and
  back it up with the database. For existing installs, follow the
  [server key rotation guidance](../docs/content/docs/self-hosting/env.mdx#server-key-rotation).
- Public file storage:
  - Choose a backend via `HAPPIER_FILES_BACKEND=local|s3` (default: `s3` in full flavor, `local` in light flavor)
  - If `HAPPIER_FILES_BACKEND=local` (filesystem-backed public files), the server stores files under `~/.happier/server-light/files` by default.
    - Override the directory with `HAPPIER_SERVER_LIGHT_FILES_DIR=/absolute/path`.
    - Files are served by the API under `GET /files/*` (same public route used by light flavor).
    - Ensure the server process has read/write permissions for the selected directory.
  - If `HAPPIER_FILES_BACKEND=s3` (S3/Minio), configure:
    - `S3_HOST`
    - `S3_PORT` (optional)
    - `S3_USE_SSL` (`true`/`false`, defaults to `true`)
    - `S3_BUCKET`
    - `S3_PUBLIC_URL` (base URL used to build file URLs)
    - `S3_ACCESS_KEY`
    - `S3_SECRET_KEY`

Optional (recommended for multi-core / multi-replica):

- `REDIS_URL` + `HAPPIER_SOCKET_ADAPTER=redis-streams`

### Bug report feature controls

Happier clients read bug-report settings from `GET /v1/features`. Configure these env vars to control behavior:

- `HAPPIER_FEATURE_BUG_REPORTS__ENABLED` (default `1`)
- `HAPPIER_FEATURE_BUG_REPORTS__PROVIDER_URL` (default `https://reports.happier.dev`)
  - If set to an invalid URL, provider submission is disabled (`providerUrl=null`) instead of failing open.
- `HAPPIER_FEATURE_BUG_REPORTS__DEFAULT_INCLUDE_DIAGNOSTICS` (default `1`)
- `HAPPIER_FEATURE_BUG_REPORTS__MAX_ARTIFACT_BYTES` (default `10485760`)
- `HAPPIER_FEATURE_BUG_REPORTS__UPLOAD_TIMEOUT_MS` (default `120000`)
- `HAPPIER_FEATURE_BUG_REPORTS__CONTEXT_WINDOW_MS` (default `1800000`; min `1000`, max `86400000`)
- `HAPPIER_FEATURE_BUG_REPORTS__ACCEPTED_ARTIFACT_KINDS` (comma-separated allowlist)

Server diagnostics (used by bug reports when enabled):

- `HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED` (default `0`)
- `HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE` (default `owner`, allowed: `authenticated`, `owner`)
- `HAPPIER_SERVER_OWNER_USER_IDS` (comma-separated account ids allowed for owner-only server features)
- `HAPPIER_BUG_REPORTS_SERVER_LOG_PATH` (optional explicit path; fallback uses `HAPPIER_SELF_HOST_LOG_DIR/server.log`)
- `HAPPIER_BUG_REPORTS_SERVER_LOG_MAX_BYTES` (default `262144`, max tail bytes read per snapshot request)
- `HAPPIER_DIAGNOSTICS_BUG_REPORT_SNAPSHOT_RATE_LIMIT_MAX` (default `30`)
- `HAPPIER_DIAGNOSTICS_BUG_REPORT_SNAPSHOT_RATE_LIMIT_WINDOW` (default `1 minute`)

To fully disable server log exfiltration for self-hosted deployments:

1. Keep `HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED=0`.
2. Remove `server` from `HAPPIER_FEATURE_BUG_REPORTS__ACCEPTED_ARTIFACT_KINDS`.

For shared multi-user servers, keep diagnostics enabled with owner-only access (default):

1. Keep `HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE=owner` (or leave unset).
2. Set `HAPPIER_SERVER_OWNER_USER_IDS=<owner-id-1>,<owner-id-2>`.

If `HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE=owner` and `HAPPIER_SERVER_OWNER_USER_IDS` is not set, the diagnostics endpoint returns `403` by design.

`HAPPIER_SERVER_OWNER_USER_IDS` uses Happier account ids (owners can copy theirs from Settings → Account in the app).

### Example `.env` (full flavor, production)

For a new installation, create a private `.env` with a generated master secret.
The command preserves any existing `.env` file.

```bash
(umask 077; set -C; secret=$(openssl rand -hex 32) && printf 'HANDY_MASTER_SECRET=%s\n' "$secret" > .env)
```

Add the following to that file and fill in your deployment settings. Keep the
same master secret across restarts and upgrades.

```dotenv
# Required: DB
# HAPPIER_DB_PROVIDER=postgres  # default
DATABASE_URL=postgresql://happy:happy@127.0.0.1:5432/happy?sslmode=require

# Required: public file storage (S3 / Minio)
HAPPIER_FILES_BACKEND=s3
S3_HOST=127.0.0.1
S3_PORT=9000
S3_USE_SSL=false
S3_BUCKET=happy-public
S3_PUBLIC_URL=http://127.0.0.1:9000/happy-public
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin

# Optional: enable multi-replica Socket.IO fanout + cluster RPC routing
# (required if you run more than one API replica)
REDIS_URL=redis://127.0.0.1:6379
HAPPIER_SOCKET_ADAPTER=redis-streams
HAPPIER_SOCKET_ADAPTER_MAXLEN=200000
HAPPIER_SOCKET_ADAPTER_READ_COUNT=2000

# Optional: process role when scaling (unset => "all")
# SERVER_ROLE=api
# SERVER_ROLE=worker

# Optional: ports
PORT=3005
METRICS_ENABLED=true
METRICS_PORT=9090

# Optional: instance id for logs/registry
# HAPPIER_INSTANCE_ID=api-1
```

Development 0.3 supports AWS web identity (including EKS IRSA): omit both
`S3_ACCESS_KEY` and `S3_SECRET_KEY` and set `AWS_ROLE_ARN` and
`AWS_WEB_IDENTITY_TOKEN_FILE`. MinIO obtains and refreshes temporary STS
credentials for the shared public/private S3 client. Set `AWS_REGION` for regional
STS, including GovCloud; `S3_REGION` remains the S3 signing region. Setting either
static key still requires both. See the [environment reference](../docs/content/docs/self-hosting/env.mdx#s3-credentials-from-aws-web-identity)
for configuration and private-bucket permissions.

### Example `.env` (light flavor, self-hosting)

```bash
# Optional: where light flavor stores its local data (DB + files + secrets).
# If unset, defaults to ~/.happy/server-light
HAPPIER_SERVER_LIGHT_DATA_DIR=/var/lib/happy/server-light

# Optional: DB provider for light flavor (defaults to SQLite)
# HAPPIER_DB_PROVIDER=sqlite
# HAPPIER_DB_PROVIDER=pglite

# Optional: ports
PORT=3005
METRICS_PORT=9090

# Light generates and persists a master secret when HANDY_MASTER_SECRET is unset.
```

### TLS note (light flavor only)

When the light flavor uses PGlite, Happier serves the embedded database on `127.0.0.1` and connects to it with `sslmode=disable`.

This does **not** affect the full flavor. If your production Postgres requires TLS, keep using a normal `postgresql://...` `DATABASE_URL` (the server will not force-disable TLS for real Postgres URLs).

### PGlite data upgrade in 0.3 development builds

The first PGlite 0.6 start upgrades the old PostgreSQL 17 database to PostgreSQL 19 at the configured path. Startup resumes or retries an interrupted upgrade. Keep the `<database directory>.pg17-backup` next to the database directory the configured path resolves to if you may need to restore the previous runtime and its data.

To smoke-test changes to the PGlite dependencies, run `pnpm --dir apps/server run migrate:light:deploy` followed by `pnpm --dir apps/server run start:light` against a disposable configured database directory.

## Production scaling (multi-core / multi-replica)

Happy Server scales by running **multiple API processes** (one Node.js process uses one CPU core effectively for JS work). To scale safely with Socket.IO, you must use a shared adapter and a load balancer configuration that keeps long-lived websocket sessions stable.

### Roles (API vs worker)

The server can run in three modes:

- `SERVER_ROLE` unset → **all** (default): runs API + realtime + background loops in a single process (simple deployments / dev).
- `SERVER_ROLE=api`: runs HTTP + Socket.IO (accepts client connections) + metrics server.
- `SERVER_ROLE=worker`: runs background loops (timeouts, DB metrics updater) and publishes realtime events via Redis adapter; does **not** accept client connections.

Recommended production topology:

- **N× API replicas** with `SERVER_ROLE=api`
- **1× worker replica** with `SERVER_ROLE=worker`

### Redis adapter (required when running >1 API)

When running more than one API process/replica, enable the Socket.IO Redis Streams adapter:

- `REDIS_URL=redis://...`
- `HAPPIER_SOCKET_ADAPTER=redis-streams`

To explicitly disable it (single-process mode), leave it unset or set:

- `HAPPIER_SOCKET_ADAPTER=memory`

This enables:

- room-based fanout for `update` / `ephemeral` events
- cluster-aware Socket.IO RPC routing: ordinary room fanout uses Redis Streams,
  while cross-node request/discovery and acknowledgement traffic uses Redis
  Pub/Sub
- adapter / RPC / presence / runtime metrics on `/metrics`
- socket auth / reconnect / disconnect / transport-upgrade metrics on `/metrics`
- fanout and app-owned Redis command metrics on `/metrics`

Each Redis-backed API process opens four transport connections: the root
publisher/command client, one blocking Stream reader, one Pub/Sub subscriber,
and one dedicated exact relay-admission client named
`happier-socket-cluster:relay-admission`. Include all four per API replica when
sizing a managed Redis connection limit. The adapter-only ACL is not enough
for relay admission, which also needs its narrow one-time claim key and
`SET`/`GET`/`DEL`/`EVAL` command surface. See the canonical
[Socket.IO Redis cluster transport](../../docs/deployment.md#socketio-redis-cluster-transport)
runbook before deploying more than one API replica.

Presence stream (when Redis adapter is enabled):

- `HAPPIER_SOCKET_ADAPTER_MAXLEN` (alias: `HAPPY_SOCKET_ADAPTER_MAXLEN`, default: `200000`)
  - Redis Streams adapter trim target for Socket.IO cluster traffic
- `HAPPIER_SOCKET_ADAPTER_READ_COUNT` (alias: `HAPPY_SOCKET_ADAPTER_READ_COUNT`, default: `2000`)
  - Redis Streams adapter `XREAD` batch size for cross-replica fanout
- `HAPPIER_RPC_METHOD_AVAILABILITY_GRACE_MS` (default: `750`)
  - reconnect grace window for scoped RPC methods before returning `METHOD_NOT_AVAILABLE`
- `HAPPIER_RPC_METHOD_AVAILABILITY_POLL_MS` (default: `25`)
  - poll interval used while waiting for scoped RPC listeners to reappear during the grace window
- `HAPPIER_PRESENCE_STREAM_MAXLEN` (alias: `HAPPY_PRESENCE_STREAM_MAXLEN`, default: `100000`)
  - uses Redis `XADD ... MAXLEN ~ N` trimming for the `presence:alive:v1` stream to prevent unbounded growth
  - set to `0` to disable trimming (not recommended in production)
- `HAPPIER_PRESENCE_WORKER_READ_COUNT` (default: `200`)
  - entries read per presence stream read

Important:

- When you run `SERVER_ROLE=api` with the Redis adapter enabled, durable presence is **published** by API processes but **consumed** (and written to the DB) by a `SERVER_ROLE=worker` process. If you do not run a worker replica, durable presence updates will not be persisted.

### Example: multi-process on one host

For a quick local production-like test (requires Redis):

```bash
# Worker (no HTTP server; publishes events via Redis adapter; runs background loops)
SERVER_ROLE=worker HAPPIER_SOCKET_ADAPTER=redis-streams REDIS_URL=redis://127.0.0.1:6379 METRICS_PORT=0 pnpm run start

# API replicas (different PORTs on the same host; put a load balancer in front in real deployments)
SERVER_ROLE=api HAPPIER_SOCKET_ADAPTER=redis-streams REDIS_URL=redis://127.0.0.1:6379 PORT=3005 METRICS_PORT=0 pnpm run start
SERVER_ROLE=api HAPPIER_SOCKET_ADAPTER=redis-streams REDIS_URL=redis://127.0.0.1:6379 PORT=3006 METRICS_PORT=0 pnpm run start
```

### Sticky sessions (required for websocket load balancing)

If you run multiple API replicas behind a load balancer/ingress, you must configure **sticky sessions** so a given websocket client keeps talking to the same API pod/process after the initial upgrade. Without stickiness, reconnects and long-poll fallbacks can flap between replicas and degrade realtime behavior.

Also ensure the reverse-proxy idle timeout is greater than the Socket.IO `pingInterval + pingTimeout`. The current defaults require more than `60s`; use a higher timeout such as several minutes.

### DB connection pool sizing

With multiple API processes, total Postgres connections become roughly:

`(N_api + N_worker) × prisma_pool_size`

To avoid exhausting Postgres connections:

- pick a Postgres `max_connections` target (or pooler capacity),
- budget connections per process,
- keep per-process pools conservative (especially for websocket-heavy API processes).

Prisma pooling is typically configured via the database connection string / driver settings. A common pattern is to append a per-process limit (for example `connection_limit=<n>`) to `DATABASE_URL`, or to point `DATABASE_URL` at a pooler (PgBouncer) and keep the app-side pool small.

### Operational tips

- Set `HAPPIER_INSTANCE_ID` to something stable per process/pod for debugging (for example, Kubernetes `metadata.uid`). If unset, it is generated automatically at runtime.
- If you run API + worker processes on the same host, ensure their `PORT`/`METRICS_PORT` values do not conflict.
- To disable the metrics server (for example in some local multi-process setups), set `METRICS_ENABLED=false`. To avoid conflicts while keeping it enabled, set `METRICS_PORT=0` (random free port) or choose distinct ports per process.

### Observability pack

The repo-owned Prometheus + Grafana + Alertmanager pack for self-hosting lives in:

- `apps/server/observability/`

Use it when you want:

- Prometheus metric storage for `/metrics`
- provisioned Grafana dashboards
- baseline Prometheus alert rules
- a safe local/default Alertmanager config

For a full guide, see `apps/docs/content/docs/deployment/observability.mdx`.

### Choosing a flavor

- **full**: run `pnpm run start` (uses `sources/main.ts` → `startServer('full')`)
- **light**: run `pnpm run start:light` (uses `sources/main.light.ts` → `startServer('light')`)

For local development, `pnpm run dev:light` is the easiest entrypoint for the light flavor (it creates the local dirs and runs `prisma migrate deploy` against embedded Postgres (PGlite) before starting).

### Local development

#### Prerequisites

- Node.js + the repository-pinned pnpm
- Docker (required only for the full flavor local deps)

#### Full flavor (Postgres + Redis + S3/Minio)

This repo includes convenience scripts to start Postgres/Redis/Minio via Docker and then run migrations.

```bash
pnpm install

# Start dependencies
pnpm run db
pnpm run redis
pnpm run s3
pnpm run s3:init

# Apply migrations (uses `.env.dev`)
pnpm run migrate

# Start the server (loads `.env.dev`)
PORT=3005 pnpm run dev
```

Verify:

```bash
curl http://127.0.0.1:3005/health
```

Notes:

- If port `3005` is already in use, choose another: `PORT=3007 ...`.
- `pnpm run dev` does **not** kill anything by default. You can force-kills whatever is listening on the port by using: `PORT=3005 pnpm run dev --kill-port` (or `pnpm run dev:kill-port`).
- `pnpm run start` is production-style (it expects env vars already set in your environment).
- Minio cleanup: `pnpm run s3:down`.

#### Light flavor (SQLite + local files)

*The light flavor does not require Docker.* By default it uses SQLite persisted on disk and serves public files from disk under `GET /files/*`.

```bash
pnpm install

# Runs light migrations for the selected provider before starting (SQLite by default)
PORT=3005 pnpm run dev:light

# Optional: run the light flavor against embedded Postgres (PGlite):
HAPPIER_DB_PROVIDER=pglite PORT=3005 pnpm run dev:light
```

Verify:

```bash
curl http://127.0.0.1:3005/health
```

Notes:

- `pnpm run dev:light` runs migrations for the selected light DB provider before starting.
- If you want a clean slate for local dev/testing, delete the light data dir (default: `~/.happy/server-light`) or point the light flavor at a fresh dir via `HAPPIER_SERVER_LIGHT_DATA_DIR=/tmp/happy-server-light`.

### Prisma schema (providers)

- `prisma/schema.prisma` is the single source of truth for the data model.
- Provider-specific schemas are generated from it via `pnpm run schema:sync`:
  - SQLite: `prisma/sqlite/schema.prisma`
  - MySQL: `prisma/mysql/schema.prisma`

Migrations are provider-specific:

- Postgres (and embedded Postgres via PGlite):
  - migrations: `prisma/migrations/*`
  - deploy: `pnpm run migrate:full:deploy` (or `pnpm run migrate:light:deploy` for embedded PGlite)
- SQLite:
  - migrations: `prisma/sqlite/migrations/*`
  - deploy: `pnpm run migrate:sqlite:deploy` (expects `DATABASE_URL=file:...`)
- MySQL 8.0.17+:
  - migrations: `prisma/mysql/migrations/*`
  - deploy: `pnpm run migrate:mysql:deploy`
  - Before first applying
    `20260729102000_add_voice_conversation_grant_provenance`, stop every old
    API and worker writer and complete the
    [MySQL Voice grant-provenance rollout runbook](../../docs/release-process.md#mysql-voice-conversation-grant-provenance-rollout).
    A normal rolling deployment or direct migration without that preflight is
    unsafe. The canonical command checks the live trigger prerequisites before
    Prisma and requires the runbook's exact migration admission while the
    migration is pending.

DB portability contract suite:

- Spec location: `sources/storage/dbcontract/portability.dbcontract.spec.ts`
- Run only contract tests (not the full server suite):
  - Preferred local (Docker-provisioned):
    - Postgres: `pnpm run test:server:db-contract:postgres:docker` (repo root)
    - MySQL: `pnpm run test:server:db-contract:mysql:docker` (repo root)
  - Direct package command (existing DB URL):
    - Postgres: `HAPPIER_DB_PROVIDER=postgres DATABASE_URL=postgresql://... pnpm run test:server:db-contract`
    - MySQL: `HAPPIER_DB_PROVIDER=mysql DATABASE_URL=mysql://... pnpm run test:server:db-contract`

Light flavor note (SQLite vs PGlite):

- The default light DB is SQLite for maximum stability in local/self-host environments.
- Embedded Postgres (PGlite) is supported by setting `HAPPIER_DB_PROVIDER=pglite`.
- There is no built-in automatic migration between SQLite and PGlite databases; treat them as separate backends and migrate data explicitly if needed.

### Schema changes (developer workflow)

When you change the data model:

1. Edit `prisma/schema.prisma`
2. Create/update the migration:
   - `pnpm run migrate --name <name>` (writes to `prisma/migrations/*`)
3. Validate:
   - `pnpm run test`
   - Smoke test both flavors (`pnpm run dev` and `pnpm run dev:light`)

No-data-loss guidelines:

- Prefer “expand/contract”: add new columns/tables, backfill, switch code, and only remove old fields in a major version (or never).
- Be careful with renames. If you only need to rename the Prisma Client API, prefer `@map` / `@@map`.

Light defaults (when env vars are missing):

- data dir: `~/.happy/server-light`
- sqlite db file: `~/.happy/server-light/happier-server-light.sqlite`
- pglite db dir (when `HAPPIER_DB_PROVIDER=pglite`): `~/.happy/server-light/pglite`
- public files: `~/.happy/server-light/files/*`
- `HANDY_MASTER_SECRET` is generated (once) and persisted to `~/.happy/server-light/handy-master-secret.txt`

### Serve UI (optional, any flavor)

You can serve a prebuilt web UI bundle (static directory) from the server process. This is opt-in and does not affect the full flavor unless enabled.

- `HAPPY_SERVER_UI_DIR=/absolute/path/to/ui-build`
- `HAPPY_SERVER_UI_PREFIX=/` (default) or `/ui`

Notes:

- If `HAPPY_SERVER_UI_PREFIX=/`, the server serves the UI at `/` and uses an SPA fallback for unknown `GET` routes (it does **not** fallback for API paths like `/v1/*` or `/files/*`).
- If `HAPPY_SERVER_UI_PREFIX=/ui`, the UI is served under `/ui` and the server keeps its default `/` route.

## License

MIT - Use it, modify it, deploy it anywhere.
