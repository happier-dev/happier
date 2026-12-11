import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { setTimeout as delay } from 'node:timers/promises';

import { ensureEnvFileMutated } from '../../env/env_file.mjs';
import { readEnvObjectFromFile } from '../../env/read.mjs';
import { getServerLightDataDirFromEnvOrDefault } from '../../stack/dirs.mjs';
import { resolveServerFilesBackend } from '../apply_runtime_server_database_env.mjs';
import { sanitizeDnsLabel } from '../../net/dns.mjs';
import { pickNextFreeTcpPort } from '../../net/ports.mjs';
import { pmExecScript } from '../../proc/pm.mjs';
import { run, runCapture } from '../../proc/proc.mjs';
import { randomToken } from '../../crypto/tokens.mjs';
import { coercePort, INFRA_RESERVED_PORT_KEYS } from '../port.mjs';
import {
  applyEffectiveDbProviderEnv,
  isCanonicalManagedPostgresAuthority,
} from '../effective_db_provider.mjs';

const readEnvObject = readEnvObjectFromFile;

export function resolveManagedServerMasterSecretPath(baseDir, configuredPath) {
  return configuredPath?.trim() || join(baseDir, 'happier-server', 'handy-master-secret.txt');
}

export async function readManagedServerMasterSecretFile(path) {
  return existsSync(path) ? (await readFile(path, 'utf-8')).trim() : '';
}

async function ensureMasterSecretFile({ path, generate }) {
  const existing = await readManagedServerMasterSecretFile(path);
  if (existing) return existing;
  const next = String(generate()).trim();
  await mkdir(join(path, '..'), { recursive: true }).catch(() => {});
  await writeFile(path, next + '\n', 'utf-8');
  return next;
}

function composeProjectName(stackName) {
  return sanitizeDnsLabel(`happier-stacks-${stackName}-happier-server`, { fallback: 'happier-stacks-happier-server' });
}

export async function stopHappyServerManagedInfra({ stackName, baseDir, removeVolumes = false }) {
  const infraDir = join(baseDir, 'happier-server', 'infra');
  const composePath = join(infraDir, 'docker-compose.yml');
  if (!existsSync(composePath)) {
    return { ok: true, skipped: true, reason: 'missing_compose', composePath };
  }

  try {
    await ensureDockerCompose();
  } catch (e) {
    return {
      ok: false,
      skipped: true,
      reason: 'docker_unavailable',
      error: e instanceof Error ? e.message : String(e),
      composePath,
    };
  }

  const projectName = composeProjectName(stackName);
  const args = ['down', '--remove-orphans', ...(removeVolumes ? ['--volumes'] : [])];
  await dockerCompose({ composePath, projectName, args, options: { cwd: baseDir } });
  return { ok: true, skipped: false, projectName, composePath };
}

function buildComposeYaml({
  infraDir,
  postgres,
  pgPort,
  pgUser,
  pgPassword,
  pgDb,
  redisPort,
}) {
  // Keep it explicit (no env substitution); we generate this file per stack.
  const postgresService = postgres ? `  postgres:
    image: ${postgres.image}
    environment:
      POSTGRES_USER: ${pgUser}
      POSTGRES_PASSWORD: ${pgPassword}
      POSTGRES_DB: ${pgDb}
    ports:
      - "127.0.0.1:${pgPort}:5432"
    volumes:
      - "${join(infraDir, postgres.dataDirectory)}:${postgres.mountPath}"
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${pgUser} -d ${pgDb}"]
      interval: 2s
      timeout: 3s
      retries: 30

` : '';

  return `services:
${postgresService}  redis:
    image: redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
    command: ["redis-server", "--appendonly", "yes"]
    ports:
      - "127.0.0.1:${redisPort}:6379"
    volumes:
      - "${join(infraDir, 'redis')}:/data"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 2s
      timeout: 3s
      retries: 30
`;
}

async function ensureDockerCompose() {
  const waitMsRaw = (process.env.HAPPIER_STACK_DOCKER_WAIT_MS ?? '').trim();
  const waitMs = waitMsRaw ? Number(waitMsRaw) : process.stdout.isTTY ? 0 : 60_000;
  const deadline = waitMs > 0 ? Date.now() + waitMs : Date.now();

  try {
    await runCapture('docker', ['compose', 'version'], { timeoutMs: 10_000 });
  } catch (e) {
    const msg = e?.message ? String(e.message) : String(e);
    throw new Error(
      `[infra] docker compose is required for managed happier-server stacks.\n` +
        `Fix: install Docker Desktop and ensure \`docker compose\` works.\n` +
        `Details: ${msg}`
    );
  }

  const autostartRaw = (process.env.HAPPIER_STACK_DOCKER_AUTOSTART ?? '').trim();
  const autostart = autostartRaw ? autostartRaw !== '0' : !process.stdout.isTTY;

  // Ensure the Docker daemon is ready (launchd/SwiftBar often runs before Docker Desktop starts).
  // If not ready, wait up to waitMs (non-interactive default: 60s) to avoid restart loops.
  while (true) {
    try {
      await runCapture('docker', ['info'], { timeoutMs: 10_000 });
      return;
    } catch (e) {
      if (autostart) {
        await maybeStartDockerDaemon().catch(() => {});
      }
      if (Date.now() >= deadline) {
        const msg = e?.message ? String(e.message) : String(e);
        throw new Error(
          `[infra] docker is installed but the daemon is not ready.\n` +
            `Fix: start Docker Desktop, or disable managed infra (HAPPIER_STACK_MANAGED_INFRA=0).\n` +
            `You can also increase wait time with HAPPIER_STACK_DOCKER_WAIT_MS, or disable auto-start with HAPPIER_STACK_DOCKER_AUTOSTART=0.\n` +
            `Details: ${msg}`
        );
      }
      // eslint-disable-next-line no-await-in-loop
      await delay(1000);
    }
  }
}

async function maybeStartDockerDaemon() {
  // Best-effort. This may be a no-op depending on platform/permissions.
  if (process.platform === 'darwin') {
    const app = (process.env.HAPPIER_STACK_DOCKER_APP ?? '/Applications/Docker.app').trim();
    // `open` exits quickly; Docker Desktop will start in the background.
    await runCapture('open', ['-gj', '-a', app], { timeoutMs: 5_000 }).catch(() => {});
    return;
  }

  if (process.platform === 'linux') {
    // Rootless / Docker Desktop / system Docker can differ. Try a few user-scope units first.
    const candidates = ['docker.service', 'docker.socket', 'docker-desktop.service', 'docker-desktop'];
    for (const unit of candidates) {
      // eslint-disable-next-line no-await-in-loop
      await runCapture('systemctl', ['--user', 'start', unit], { timeoutMs: 5_000 }).catch(() => {});
    }
    // As a last resort, try system scope (may fail without sudo; ignore).
    await runCapture('systemctl', ['start', 'docker'], { timeoutMs: 5_000 }).catch(() => {});
  }
}

async function dockerCompose({ composePath, projectName, args, options = {}, quiet = false, retries = 0 }) {
  const cmdArgs = ['compose', '-f', composePath, '-p', projectName, ...args];
  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      if (quiet) {
        // Capture stderr so callers can surface it in structured JSON errors.
        await runCapture('docker', cmdArgs, { timeoutMs: 120_000, ...options });
      } else {
        await run('docker', cmdArgs, { ...options, stdio: options?.stdio ?? 'inherit' });
      }
      return;
    } catch (e) {
      if (attempt >= retries) throw e;
      attempt += 1;
      // eslint-disable-next-line no-await-in-loop
      await delay(800);
    }
  }
}

async function waitForHealthyPostgres({ composePath, projectName, pgUser, pgDb }) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      await runCapture(
        'docker',
        ['compose', '-f', composePath, '-p', projectName, 'exec', '-T', 'postgres', 'pg_isready', '-U', pgUser, '-d', pgDb],
        { timeoutMs: 5_000 }
      );
      return;
    } catch {
      // ignore
    }
    // eslint-disable-next-line no-await-in-loop
    await delay(800);
  }
  throw new Error('[infra] timed out waiting for postgres to become ready');
}

async function waitForHealthyRedis({ composePath, projectName }) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const out = await runCapture('docker', ['compose', '-f', composePath, '-p', projectName, 'exec', '-T', 'redis', 'redis-cli', 'ping'], {
        timeoutMs: 5_000,
      });
      if (out.trim().toUpperCase().includes('PONG')) {
        return;
      }
    } catch {
      // ignore
    }
    // eslint-disable-next-line no-await-in-loop
    await delay(600);
  }
  throw new Error('[infra] timed out waiting for redis to become ready');
}

export async function ensureHappyServerManagedInfra({
  stackName,
  baseDir,
  serverPort,
  envPath,
  env = process.env,
  quiet = false,
  dbProvider,
  prepareMasterSecret = true,
}, {
  ensureDockerComposeImpl = ensureDockerCompose,
  pickNextFreeTcpPortImpl = pickNextFreeTcpPort,
  dockerComposeImpl = dockerCompose,
  waitForHealthyPostgresImpl = waitForHealthyPostgres,
  waitForHealthyRedisImpl = waitForHealthyRedis,
} = {}) {
  const effectiveDbProvider = applyEffectiveDbProviderEnv({
    serverComponentName: 'happier-server',
    env: dbProvider == null ? env : { HAPPIER_DB_PROVIDER: dbProvider },
    targetEnv: { ...env },
  });
  const infraDir = join(baseDir, 'happier-server', 'infra');
  const existingEnv = envPath ? await readEnvObject(envPath) : {};
  const storageEnv = { ...existingEnv, ...env };
  const filesBackend = resolveServerFilesBackend({ env: storageEnv, serverComponentName: 'happier-server' });
  if (!readServerConfig(storageEnv, SERVER_CONFIG.HAPPIER_FILES_BACKEND) && existsSync(join(infraDir, 'minio'))) {
    throw new Error('[infra] This stack has retained MinIO data. Migrate its objects and explicitly select local storage or configure an external S3 backend before starting.');
  }
  const reservedPorts = new Set();
  const explicitDatabaseUrl = env.DATABASE_URL ?? existingEnv.DATABASE_URL;
  const normalizedExplicitDatabaseUrl = String(explicitDatabaseUrl ?? '').trim();
  if (effectiveDbProvider === 'mysql' && !normalizedExplicitDatabaseUrl) {
    throw new Error('[infra] mysql requires an explicit DATABASE_URL');
  }
  const explicitPostgresUrl = effectiveDbProvider === 'postgres' && normalizedExplicitDatabaseUrl;
  if (explicitPostgresUrl) {
    let protocol = '';
    try {
      protocol = new URL(explicitDatabaseUrl).protocol;
    } catch {
      protocol = '';
    }
    if (!['postgres:', 'postgresql:'].includes(protocol)) {
      throw new Error('[infra] postgres DATABASE_URL must use postgres:// or postgresql://');
    }
  }
  const postgresAuthorityEnv = { ...existingEnv, ...env };
  const managedPostgres = effectiveDbProvider === 'postgres' && (
    !explicitPostgresUrl ||
    isCanonicalManagedPostgresAuthority({ databaseUrl: explicitDatabaseUrl, env: postgresAuthorityEnv })
  );
  await ensureDockerComposeImpl();
  await mkdir(infraDir, { recursive: true });

  let postgres = null;
  if (managedPostgres) {
    // The generator historically gave every PostgreSQL 16 cluster the same host directory.
    // Check directory names so host access to postgres-owned cluster files is unnecessary.
    const entries = await readdir(infraDir);
    const hasPostgres16 = entries.includes('pgdata');
    if (hasPostgres16 && entries.includes('pgdata-18')) {
      throw new Error('[infra] Both PostgreSQL 16 (pgdata) and 18 (pgdata-18) directories exist. Choose the active cluster and move the other directory to a backup location before starting managed PostgreSQL.');
    }
    postgres = hasPostgres16 ? {
      image: 'postgres:16-alpine@sha256:a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf',
      dataDirectory: 'pgdata',
      mountPath: '/var/lib/postgresql/data',
    } : {
      image: 'postgres:18-alpine@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411',
      dataDirectory: 'pgdata-18',
      mountPath: '/var/lib/postgresql',
    };
  }

  // Reserve known ports (if present) to avoid picking duplicates when auto-filling.
  for (const key of INFRA_RESERVED_PORT_KEYS) {
    if (!managedPostgres && key === 'HAPPIER_STACK_PG_PORT') continue;
    const p = coercePort(existingEnv[key] ?? env[key]);
    if (p) reservedPorts.add(p);
  }
  if (Number.isFinite(serverPort) && serverPort > 0) reservedPorts.add(serverPort);

  const pinnedPgPort = coercePort(existingEnv.HAPPIER_STACK_PG_PORT ?? env.HAPPIER_STACK_PG_PORT);
  const pgPort = managedPostgres
    ? pinnedPgPort ?? (await pickNextFreeTcpPortImpl(serverPort + 1000, { reservedPorts }))
    : null;
  if (pgPort != null) reservedPorts.add(pgPort);
  const redisPort =
    coercePort(existingEnv.HAPPIER_STACK_REDIS_PORT ?? env.HAPPIER_STACK_REDIS_PORT) ??
    (await pickNextFreeTcpPortImpl(pgPort != null ? pgPort + 1 : serverPort + 1000, { reservedPorts }));
  const pgUser = managedPostgres ? (existingEnv.HAPPIER_STACK_PG_USER ?? env.HAPPIER_STACK_PG_USER ?? 'handy').trim() || 'handy' : null;
  const pgPassword = managedPostgres ? (existingEnv.HAPPIER_STACK_PG_PASSWORD ?? env.HAPPIER_STACK_PG_PASSWORD ?? '').trim() || randomToken(24) : null;
  const pgDb = managedPostgres ? (existingEnv.HAPPIER_STACK_PG_DATABASE ?? env.HAPPIER_STACK_PG_DATABASE ?? 'handy').trim() || 'handy' : null;

  const secretFile = resolveManagedServerMasterSecretPath(
    baseDir, existingEnv.HAPPIER_STACK_HANDY_MASTER_SECRET_FILE ?? env.HAPPIER_STACK_HANDY_MASTER_SECRET_FILE,
  );
  const handyMasterSecret = prepareMasterSecret
    ? (existingEnv.HANDY_MASTER_SECRET ?? env.HANDY_MASTER_SECRET ?? '').trim()
      || await ensureMasterSecretFile({ path: secretFile, generate: () => randomToken(32) })
    : undefined;

  const databaseUrl = managedPostgres
    ? `postgresql://${encodeURIComponent(pgUser)}:${encodeURIComponent(pgPassword)}@127.0.0.1:${pgPort}/${encodeURIComponent(pgDb)}`
    : explicitDatabaseUrl;
  const redisUrl = `redis://127.0.0.1:${redisPort}`;
  if (envPath) {
    // Ephemeral stacks should not pin ports in env files. In stack runtime, callers set
    // HAPPIER_STACK_EPHEMERAL_PORTS=1 (via stack.runtime.json overlay) while the stack owner is alive.
    //
    // For offline tooling (e.g. auth seeding) we still want to preserve the invariant:
    // - non-main stacks are ephemeral-by-default unless the user explicitly pinned ports already.
    const runtimeEphemeral = (env.HAPPIER_STACK_EPHEMERAL_PORTS ?? '').toString().trim() === '1';
    const alreadyPinnedPorts =
      (managedPostgres && Boolean((existingEnv.HAPPIER_STACK_PG_PORT ?? '').trim())) ||
      Boolean((existingEnv.HAPPIER_STACK_REDIS_PORT ?? '').trim());
    const ephemeralPorts = runtimeEphemeral || (stackName !== 'main' && !alreadyPinnedPorts);
    await ensureEnvFileMutated({
      envPath,
      removeKeys: managedPostgres
        ? []
        : [
            'HAPPIER_STACK_PG_PORT',
            'HAPPIER_STACK_PG_USER',
            'HAPPIER_STACK_PG_PASSWORD',
            'HAPPIER_STACK_PG_DATABASE',
          ],
      updates: [
        // Stable credentials/files: persist these so restarts keep the same DB credentials.
        ...(managedPostgres ? [
          { key: 'HAPPIER_STACK_PG_USER', value: pgUser },
          { key: 'HAPPIER_STACK_PG_PASSWORD', value: pgPassword },
          { key: 'HAPPIER_STACK_PG_DATABASE', value: pgDb },
        ] : []),
        ...(prepareMasterSecret ? [{ key: 'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', value: secretFile }] : []),
        // Ports + derived URLs: persist only when ports are explicitly pinned (non-ephemeral mode).
        ...(ephemeralPorts
          ? []
          : [
              ...(managedPostgres ? [{ key: 'HAPPIER_STACK_PG_PORT', value: String(pgPort) }] : []),
              { key: 'HAPPIER_STACK_REDIS_PORT', value: String(redisPort) },
              // Vars consumed by happier-server:
              { key: 'DATABASE_URL', value: databaseUrl },
              { key: 'REDIS_URL', value: redisUrl },
            ]),
      ],
    });
  }

  const composePath = join(infraDir, 'docker-compose.yml');
  const projectName = composeProjectName(stackName);
  const yaml = buildComposeYaml({
    infraDir,
    secretFile,
    postgres,
    pgPort,
    pgUser,
    pgPassword,
    pgDb,
    redisPort,
  });
  await writeFile(composePath, yaml, 'utf-8');

  await dockerComposeImpl({
    composePath,
    projectName,
    args: ['up', '-d', '--remove-orphans'],
    options: { cwd: baseDir, stdio: quiet ? 'ignore' : 'inherit' },
    quiet,
  });
  if (managedPostgres) {
    await waitForHealthyPostgresImpl({ composePath, projectName, pgUser, pgDb });
  }
  await waitForHealthyRedisImpl({ composePath, projectName });

  return {
    composePath,
    projectName,
    infraDir,
    secretFile,
    unpinnedPostgresPort: pinnedPgPort == null ? pgPort : null,
    env: {
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      HAPPIER_FILES_BACKEND: filesBackend,
      ...(filesBackend === 'local' ? {
        HAPPIER_SERVER_LIGHT_DATA_DIR: getServerLightDataDirFromEnvOrDefault({
          stackBaseDir: baseDir,
          env: {
            ...storageEnv,
            HAPPIER_SERVER_LIGHT_DATA_DIR: storageEnv.HAPPIER_SERVER_LIGHT_DATA_DIR || storageEnv.HAPPY_SERVER_LIGHT_DATA_DIR,
          },
        }),
      } : {}),
      ...(prepareMasterSecret ? { HANDY_MASTER_SECRET: handyMasterSecret } : {}),
    },
  };
}

export async function applyHappyServerMigrations(
  { serverDir, env, quiet = false, dbProvider },
  { pmExecScriptImpl = pmExecScript } = {},
) {
  const effectiveDbProvider = applyEffectiveDbProviderEnv({
    serverComponentName: 'happier-server',
    env: dbProvider == null ? env : { HAPPIER_DB_PROVIDER: dbProvider },
    targetEnv: { ...env },
  });
  await pmExecScriptImpl({
    dir: serverDir,
    script: 'migrate:deploy',
    args: [],
    env: { ...env, HAPPIER_DB_PROVIDER: effectiveDbProvider },
    quiet,
  });
}
