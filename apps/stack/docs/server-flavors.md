# Server flavors: `happier-server-light` vs `happier-server`

hstack supports two server “flavors”. You can switch between them globally (main stack) or per stack.

## What’s the difference?

Both flavors use the **same server codebase** (the monorepo server package, typically `apps/server`), but run with different backends and storage assumptions.

### `happier-server-light` (recommended default)

- **No Docker required**
- Uses **SQLite by default** (stack-local file), with optional embedded Postgres via PGlite
- Stores local public files under the stack directory
- Best choice for a stable “main” stack and quick local installs

Light stacks are isolated by default:

```
~/.happier/stacks/<stack>/server-light/files
~/.happier/stacks/<stack>/server-light/pglite
~/.happier/stacks/<stack>/server-light/happier-server-light.sqlite
```

Key env vars (stored in the stack env file):

- `HAPPIER_SERVER_LIGHT_DATA_DIR`
- `HAPPIER_SERVER_LIGHT_FILES_DIR`
- `HAPPIER_SERVER_LIGHT_DB_DIR`

### Operator-provided Postgres (0.3 development)

The light flavor also accepts `HAPPIER_DB_PROVIDER=postgres` with an explicit
`DATABASE_URL` using `postgres://` or `postgresql://`. It keeps local public/private
files and the existing at-rest master secret; Redis and S3 are not required.
Provision Postgres separately. Use the Stack env owner to set both values before
restarting, and supply credentials through a private input rather than command
arguments or logs. Switching the provider does not copy SQLite data.

Retain the original SQLite file and URL for an explicit rollback: stop the affected
writers, set `HAPPIER_DB_PROVIDER=sqlite` and the original `DATABASE_URL`, then restart.
Once Postgres has accepted writes, repointing to the old SQLite file alone loses
those new writes; reconcile that delta before rollback.

`hstack stack env <consumer> shared-db <source>` remains the single shared-db preset.
It stores a source-env reference and puts the consumer server on the source server
host. At startup the consumer reads the source's provider, URL, master secret and
file paths there; credentials are not copied into consumer settings or remote
commands. SQLite and Postgres are supported, and provider/URL disagreement fails
closed. Reapplying the same source preserves retained QA state; adopting a different
source still requires a fresh consumer. Shared consumers skip migrations and metrics;
the source owns canonical migration deployment. This is development behavior, not
a statement that a retained database has been cut over.

For Postgres behind transaction-mode PgBouncer, keep runtime `DATABASE_URL` pointed
at the pooler and set optional `DIRECT_URL` in the same private source env authority
to PostgreSQL's direct endpoint for the same database/schema. PostgreSQL migration
deployment (including startup migrations, ledger reads and backfills) uses
`DIRECT_URL` as its migration-local `DATABASE_URL` when nonblank; absent, empty or
whitespace-only values keep the existing `DATABASE_URL`. Runtime server connections
remain pooled. Shared consumers still skip migrations and do not copy the source's
`DIRECT_URL`; the source remains the sole migrator. SQLite, PGlite and MySQL ignore
this Postgres override. No Prisma `directUrl` setting is required. Supply these
values privately, never in command arguments or logs.

### `happier-server` (full server)

- Docker-managed infra per stack (Postgres + Redis)
- Closer to “production-like” behavior
- Useful when you need Redis/S3 semantics or want to reproduce full-server-only issues

## Full server infra (no AWS required)

`happier-server` requires:

- Postgres (`DATABASE_URL`)
- Redis (`REDIS_URL`)

hstack manages Postgres and Redis per stack using Docker Compose. Files
store locally in the stack’s `server-light/files` directory by default.
To opt into an external S3-compatible service, set `HAPPIER_FILES_BACKEND=s3`
and configure the `S3_*` settings for your service and buckets.

This happens automatically when you run `hstack start/dev --server=happier-server` (or when a stack uses `happier-server`),
unless you disable it with:

```bash
export HAPPIER_STACK_MANAGED_INFRA=0
```

If disabled, provide `DATABASE_URL` and any required Redis settings, and
explicitly configure `HAPPIER_FILES_BACKEND` for your deployment.

If a stack has retained MinIO data, export and verify its objects before
explicitly choosing a files backend. For local storage, export public objects
under `server-light/files`, preserving their object keys as relative paths,
and set `HAPPIER_FILES_BACKEND=local`. For external S3, configure the
service and bucket it will use. Retain the old `happier-server/infra/minio`
data until existing files are accessible in the new setup.

## UI serving with `happier-server`

The upstream `happier-server` does not serve the built UI itself.

For a “one URL” UX (especially with Tailscale), hstack starts a lightweight **UI gateway** that:

- serves the built UI at `/` (if a build exists)
- reverse-proxies API calls to the backend server
- reverse-proxies realtime websocket upgrades (`/v1/updates`)
- reverse-proxies public file requests to the backend server

This means `hstack start --server=happier-server` can still work end-to-end without requiring AWS S3 or a separate nginx setup.

## Migrating between flavors (light ⇢ full)

hstack includes an **experimental** migration helper that can copy core chat data from a
`happier-server-light` stack into a `happier-server` stack (Docker Postgres):

```bash
hstack migrate light-to-server --from-stack=main --to-stack=full1
```

Optional: copy local public files to a target that uses local file storage:

```bash
hstack migrate light-to-server --from-stack=main --to-stack=full1 --include-files
```

Notes:
- For an external S3 target, copy public files to your bucket separately.
- This preserves IDs (session URLs remain valid on the target server).
- It also copies the `HANDY_MASTER_SECRET` from the source stack into the target stack’s secret file so auth tokens remain valid.

## Prisma behavior (why start is safer under LaunchAgents)

- **`hstack start`** is “production-like”. It avoids running heavyweight schema sync loops under launchd KeepAlive.
- **`hstack dev`** is for rapid iteration:
  - for `happier-server`: hstack runs `prisma migrate deploy` by default (configurable via `HAPPIER_STACK_PRISMA_MIGRATE`).
  - for `happier-server-light`:
    - SQLite uses the server package’s canonical `migrate:sqlite:deploy` script.
    - PGlite uses the server package’s `migrate:light:deploy` script.
    - External Postgres uses the canonical Postgres migration/launch path.

Important: for a given run (`hstack start` / `hstack dev`) you choose **one** flavor.

## How to switch (main stack)

Use the `srv` helper (persisted in `~/.happier/stacks/main/env` by default, or in your stack env file when using `hstack stack ...`):

```bash
hstack srv status
hstack srv use happier-server-light
hstack srv use happier-server
hstack srv use --interactive
```

This persists `HAPPIER_STACK_SERVER_COMPONENT`.

## How to switch for a specific stack

Use the stack wrapper:

```bash
hstack stack srv exp1 -- status
hstack stack srv exp1 -- use happier-server-light
hstack stack srv exp1 -- use happier-server
hstack stack srv exp1 -- use --interactive
```

This updates the stack env file (typically `~/.happier/stacks/<name>/env`).

## One-off overrides (do not persist)

You can override the server flavor for a single run:

```bash
hstack start --server=happier-server-light
hstack start --server=happier-server

hstack dev --server=happier-server-light
hstack dev --server=happier-server
```

## Flavor vs repo selection

There are two separate concepts:

- **Flavor selection**: which server flavor hstack runs
  - controlled by `HAPPIER_STACK_SERVER_COMPONENT` (via `hstack srv use ...`)
- **Repo selection**: which monorepo checkout/worktree the stack runs from
  - controlled by `HAPPIER_STACK_REPO_DIR` (via `hstack wt use ...` / `hstack stack wt <stack> -- use ...`)

## SQLite note

SQLite is the default DB for `happier-server-light`. You can opt into embedded Postgres (PGlite) by setting `HAPPIER_DB_PROVIDER=pglite` in the stack env.
