# Deployment

This document records the server implementation behind deployment. Operator recipes and configuration are owned by the published [self-hosting guide](../apps/docs/content/docs/self-hosting/index.mdx), including [Docker and Kubernetes](../apps/docs/content/docs/self-hosting/docker.mdx#kubernetes).

## Runtime overview
- **App server:** Fastify + Socket.IO. Published `relay-server` images run the packaged server binary and embed the web UI; source-based `server` images use the repository start script.
- **Database:** selected independently by `HAPPIER_DB_PROVIDER`; prebuilt images include SQLite and Postgres.
- **Socket fanout:** in-memory by default; optional Redis Streams for multiple API replicas and split workers.
- **Files:** S3-compatible storage or local disk, selected by `HAPPIER_FILES_BACKEND`.
- **Metrics:** Optional Prometheus `/metrics` server on a separate port.

In current development source, source-based server images install the production dependency closure after generation and compilation. Generated Prisma clients and native runtime dependencies remain in the image; development-only Redis validation tools are excluded.

Run `yarn --cwd apps/server validate:redis-adapter` from a development checkout to check fanout. Set `REDIS_URL` to use an existing Redis instance, or let the development dependency acquire and start a temporary instance. The root package configuration defers that acquisition until validation runs, so ordinary dependency installation does not require Redis build tools.

## Services for the full Postgres/S3 recipe
1. **Postgres**
   - Owns persisted data in this recipe; light SQLite deployments use persistent local storage instead.
   - Configure via `DATABASE_URL`.

2. **Redis**
   - Optional for one `SERVER_ROLE=all` process. Startup pings Redis only when the Redis socket adapter is enabled.
   - Multi-replica API and split-worker deployments need `REDIS_URL` and `HAPPIER_SOCKET_ADAPTER=redis-streams`, plus load-balancer affinity for HTTP polling.

3. **S3-compatible storage**
   - Used for avatars and other uploaded assets.
   - Configure via `S3_HOST`, `S3_PORT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_PUBLIC_URL`, `S3_USE_SSL`.

## Environment variables
**Required for the full Postgres/S3 recipe**
- `DATABASE_URL`: Postgres connection string.
- `HANDY_MASTER_SECRET`: master key for auth tokens and server-side encryption.
- `S3_HOST`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_PUBLIC_URL`: object storage config.

**Common**
- `PORT`: API server port (default `3005`).
- `METRICS_ENABLED`: set to `false` to disable metrics server.
- `METRICS_PORT`: metrics server port (default `9090`).
- `S3_PORT`: optional S3 port.
- `S3_USE_SSL`: `true`/`false` (default `true`).
- `S3_PUBLIC_READ_ACL`: `true` uploads each public file with a `public-read` object ACL, for S3 services
  without bucket policies (OVHcloud). Default `false`; AWS buckets with ACLs disabled reject it.

**Optional integrations**
- GitHub (OAuth + optional org allowlist enforcement)
  - OAuth (used for linking a GitHub identity and for GitHub-only signup when enabled):
    - `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
    - `GITHUB_REDIRECT_URL` (preferred) or legacy `GITHUB_REDIRECT_URI`
      - Set this to your server callback: `https://YOUR_SERVER/v1/oauth/github/callback`
    - Optional: `GITHUB_STORE_ACCESS_TOKEN` (`true` to persist encrypted user tokens; default `false`)
  - Auth policy / enforcement (enterprise / self-hosting restrictions):
    - `AUTH_ANONYMOUS_SIGNUP_ENABLED` (default `true`)
    - `AUTH_SIGNUP_PROVIDERS` (e.g. `github`)
    - `AUTH_REQUIRED_LOGIN_PROVIDERS` (e.g. `github`)
    - `AUTH_GITHUB_ALLOWED_USERS` (CSV list of lowercase GitHub logins)
    - `AUTH_GITHUB_ALLOWED_ORGS` (CSV list of lowercase org slugs)
    - `AUTH_GITHUB_ORG_MATCH` (`any`/`all`, default `any`)
    - `AUTH_OFFBOARDING_ENABLED` (default `true` when allowlists are set)
    - `AUTH_OFFBOARDING_INTERVAL_SECONDS` (default `600`)
    - `AUTH_OFFBOARDING_MODE` (`per-request-cache`)
    - `AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE` (`github_app` recommended when org allowlist is set, or `oauth_user_token`)
  - GitHub App mode for org membership checks (recommended; avoids relying on user OAuth tokens):
    - `AUTH_GITHUB_APP_ID`
    - `AUTH_GITHUB_APP_PRIVATE_KEY` (PEM)
    - `AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG` (e.g. `acme=123,other=456`)
- Voice (server-minted ElevenLabs conversation tokens via `POST /v1/voice/token`):
  - Required: `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID_PROD`. Setting both turns hosted voice on; there is no subscription check.
  - Optional controls:
    - `HAPPIER_FEATURE_VOICE__ENABLED` (`true`/`false`, default `true`)
    - `VOICE_FREE_SESSIONS_PER_MONTH` (default `0` = unlimited; per-Account monthly session cap on the operator's ElevenLabs bill)
    - `VOICE_FREE_MINUTES_PER_MONTH` (default `0` = unlimited; per-Account monthly minute cap on the operator's ElevenLabs bill)
    - `VOICE_MAX_CONCURRENT_SESSIONS` (default `1`)
    - `VOICE_MAX_SESSION_SECONDS` (default `1200`, min `30`)
    - `VOICE_MAX_MINUTES_PER_DAY` (default `0` = unlimited; global per-user guardrail)
    - `VOICE_TOKEN_MAX_PER_MINUTE` (default `10`, `0` disables rate limiting)
    - `VOICE_COMPLETE_MAX_PER_MINUTE` (default `60`, `0` disables rate limiting)
    - `VOICE_LEASE_CLEANUP` (`true`/`false`, default `false`)
    - `VOICE_LEASE_RETENTION_DAYS` (default `30`, clamp 7–365)
    - `VOICE_LEASE_CLEANUP_INTERVAL_MS` (default `21600000` = 6h, min `10000`)
- Logging format (development source): `HAPPIER_SERVER_LOG_FORMAT=json` opts Node into structured stdout; unset or invalid values retain pretty output. See the published self-hosting environment reference for logging settings.
- Sentry native CPU profiling (development source): `SENTRY_PROFILE_SESSION_SAMPLE_RATE` defaults to `0`. A positive rate enables the native integration on Node. Bun-based servers cannot load the V8 profiler; they emit a `profiling-unavailable` warning and retain Sentry error capture. Native profiling is not available in Bun-compiled server binaries.
- Debug logging: `DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING` (enables file logging + dev log endpoint).

## Docker image
A single multi-target Dockerfile is provided at `Dockerfile`.

Build targets:
- API server: `server`
- Worker: `server-worker`
- Website: `website`
- Webapp: `webapp`
- Docs: `docs`

Key notes:
- The server defaults to port `3005` (set `PORT` explicitly in container environments).
- The image includes FFmpeg and Python for media processing.
- The server entrypoint (`apps/server/scripts/run-server.sh`) runs `prisma migrate deploy` on startup by default (set `RUN_MIGRATIONS=0` to disable). On Postgres, it retries on advisory-lock contention.
- Health-managed and multi-replica deployments should run `/opt/happier/server/happier-server-migrate` from the prebuilt image as a single pre-deploy operation, then start API and worker replicas with `RUN_MIGRATIONS=0`. For source-based `server` images, use `run-server --migrate-only`. Both operations exit before server startup.
- PostgreSQL advisory locks serialize concurrent migrators but cannot preserve a migration when the owning container is terminated. The pre-deploy operation's lifetime and timeout must be independent from application startup health checks.
- If the platform cannot block application rollout on a pre-deploy operation, use exactly one API migration owner (`RUN_MIGRATIONS=1`), disable migrations on all workers and other replicas, and configure start-first rollout, rollback on failure, and a health startup grace long enough for the largest expected migration. Separate auto-deploy webhooks are not an ordering mechanism.

## Kubernetes manifests
The canonical [Kubernetes recipe](../apps/docs/content/docs/self-hosting/docker.mdx#kubernetes) explains the examples in `apps/server/deploy`:

- `config.yaml`: explicit full/Postgres/S3, memory-adapter, single-process configuration.
- `migrate.yaml`: one pre-deploy Job using the packaged migrator; create and await it before rollout.
- `server.yaml`: one `Recreate` Deployment and a Service on `3005`; numeric UID/GID 1000, startup/liveness `/health`, database readiness `/ready`.
- `happy-redis.yaml`: optional private-network Redis example for multi-replica deployments; not a default dependency.

Both migrator and server consume `happier-server-config` and `happier-server-env`; no External Secrets CRD is required. Pin the same validated image digest in both manifests. The metrics listener on `9090` supplies worker probes but is not exposed through the API Service. Database and S3 data are external; the pod's `/data` is temporary in this recipe and must be replaced by retained storage for SQLite or local files.

## Local dev helpers
The server package includes scripts for local infrastructure:
- `yarn workspace @happier-dev/server db` (Postgres in Docker)
- `yarn workspace @happier-dev/server redis`
- `yarn workspace @happier-dev/server s3` + `s3:init`

Use `.env`/`.env.dev` to load local settings when running `yarn workspace @happier-dev/server dev`.

## Implementation references
- Entrypoint: `apps/server/sources/main.ts`
- Dockerfile: `Dockerfile`
- Kubernetes manifests: `apps/server/deploy`
- Env usage: `apps/server/sources` (`rg -n "process.env"`)
