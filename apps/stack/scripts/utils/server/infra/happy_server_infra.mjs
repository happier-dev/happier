import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { ensureEnvFileMutated } from '../../env/env_file.mjs';
import { readEnvObjectFromFile } from '../../env/read.mjs';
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

async function ensureTextFile({ path, generate }) {
  if (existsSync(path)) {
    const v = (await readFile(path, 'utf-8')).trim();
    if (v) return v;
  }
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
  minioPort,
  minioConsolePort,
  s3AccessKey,
  s3SecretKey,
  s3Bucket,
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

  minio:
    image: minio/minio:latest
    command: ["server", "/data", "--console-address", ":9001"]
    environment:
      MINIO_ROOT_USER: ${s3AccessKey}
      MINIO_ROOT_PASSWORD: ${s3SecretKey}
    ports:
      - "127.0.0.1:${minioPort}:9000"
      - "127.0.0.1:${minioConsolePort}:9001"
    volumes:
      - "${join(infraDir, 'minio')}:/data"

  minio-init:
    image: minio/mc:latest
    depends_on:
      - minio
    entrypoint: ["/bin/sh", "-lc"]
    command: >
      mc alias set local http://minio:9000 ${s3AccessKey} ${s3SecretKey} &&
      mc mb -p local/${s3Bucket} || true &&
      mc anonymous set download local/${s3Bucket} || true
    restart: "no"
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

async function waitForMinioReady({ composePath, projectName }) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      // Minio doesn't ship a healthcheck in our compose; exec'ing a trivial command is a good enough
      // readiness proxy for running/accepting execs before we run minio-init.
      await runCapture('docker', ['compose', '-f', composePath, '-p', projectName, 'exec', '-T', 'minio', 'sh', '-lc', 'echo ok'], {
        timeoutMs: 5_000,
      });
      return;
    } catch {
      // ignore
    }
    // eslint-disable-next-line no-await-in-loop
    await delay(600);
  }
  throw new Error('[infra] timed out waiting for minio to become ready');
}

export async function ensureHappyServerManagedInfra({
  stackName,
  baseDir,
  serverPort,
  publicServerUrl,
  envPath,
  env = process.env,
  quiet = false,
  skipMinioInit = false,
  dbProvider,
}, {
  ensureDockerComposeImpl = ensureDockerCompose,
  pickNextFreeTcpPortImpl = pickNextFreeTcpPort,
  dockerComposeImpl = dockerCompose,
  waitForHealthyPostgresImpl = waitForHealthyPostgres,
  waitForHealthyRedisImpl = waitForHealthyRedis,
  waitForMinioReadyImpl = waitForMinioReady,
} = {}) {
  const effectiveDbProvider = applyEffectiveDbProviderEnv({
    serverComponentName: 'happier-server',
    env: dbProvider == null ? env : { HAPPIER_DB_PROVIDER: dbProvider },
    targetEnv: { ...env },
  });
  const infraDir = join(baseDir, 'happier-server', 'infra');
  const existingEnv = envPath ? await readEnvObject(envPath) : {};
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

  const pgPort = managedPostgres
    ? coercePort(existingEnv.HAPPIER_STACK_PG_PORT ?? env.HAPPIER_STACK_PG_PORT) ??
      (await pickNextFreeTcpPortImpl(serverPort + 1000, { reservedPorts }))
    : null;
  if (pgPort != null) reservedPorts.add(pgPort);
  const redisPort =
    coercePort(existingEnv.HAPPIER_STACK_REDIS_PORT ?? env.HAPPIER_STACK_REDIS_PORT) ??
    (await pickNextFreeTcpPortImpl(pgPort != null ? pgPort + 1 : serverPort + 1000, { reservedPorts }));
  reservedPorts.add(redisPort);
  const minioPort =
    coercePort(existingEnv.HAPPIER_STACK_MINIO_PORT ?? env.HAPPIER_STACK_MINIO_PORT) ??
    (await pickNextFreeTcpPortImpl(redisPort + 1, { reservedPorts }));
  reservedPorts.add(minioPort);
  const minioConsolePort =
    coercePort(existingEnv.HAPPIER_STACK_MINIO_CONSOLE_PORT ?? env.HAPPIER_STACK_MINIO_CONSOLE_PORT) ??
    (await pickNextFreeTcpPortImpl(minioPort + 1, { reservedPorts }));
  reservedPorts.add(minioConsolePort);

  const pgUser = managedPostgres ? (existingEnv.HAPPIER_STACK_PG_USER ?? env.HAPPIER_STACK_PG_USER ?? 'handy').trim() || 'handy' : null;
  const pgPassword = managedPostgres ? (existingEnv.HAPPIER_STACK_PG_PASSWORD ?? env.HAPPIER_STACK_PG_PASSWORD ?? '').trim() || randomToken(24) : null;
  const pgDb = managedPostgres ? (existingEnv.HAPPIER_STACK_PG_DATABASE ?? env.HAPPIER_STACK_PG_DATABASE ?? 'handy').trim() || 'handy' : null;

  const s3Bucket =
    (existingEnv.S3_BUCKET ?? env.S3_BUCKET ?? '').trim() || sanitizeDnsLabel(`happier-${stackName}`, { fallback: 'happier' });
  const s3AccessKey = (existingEnv.S3_ACCESS_KEY ?? env.S3_ACCESS_KEY ?? '').trim() || randomToken(12);
  const s3SecretKey = (existingEnv.S3_SECRET_KEY ?? env.S3_SECRET_KEY ?? '').trim() || randomToken(24);

  const secretFile = (existingEnv.HAPPIER_STACK_HANDY_MASTER_SECRET_FILE ?? env.HAPPIER_STACK_HANDY_MASTER_SECRET_FILE ?? '').trim()
    ? (existingEnv.HAPPIER_STACK_HANDY_MASTER_SECRET_FILE ?? env.HAPPIER_STACK_HANDY_MASTER_SECRET_FILE).trim()
    : join(baseDir, 'happier-server', 'handy-master-secret.txt');
  const handyMasterSecret = (existingEnv.HANDY_MASTER_SECRET ?? env.HANDY_MASTER_SECRET ?? '').trim()
    ? (existingEnv.HANDY_MASTER_SECRET ?? env.HANDY_MASTER_SECRET).trim()
    : await ensureTextFile({ path: secretFile, generate: () => randomToken(32) });

  const databaseUrl = managedPostgres
    ? `postgresql://${encodeURIComponent(pgUser)}:${encodeURIComponent(pgPassword)}@127.0.0.1:${pgPort}/${encodeURIComponent(pgDb)}`
    : explicitDatabaseUrl;
  const redisUrl = `redis://127.0.0.1:${redisPort}`;
  const s3Host = '127.0.0.1';
  const s3UseSsl = 'false';
  const pub = String(publicServerUrl ?? '').trim().replace(/\/+$/, '');
  if (!pub) {
    throw new Error('[infra] publicServerUrl is required for managed infra (to set S3_PUBLIC_URL)');
  }
  const s3PublicUrl = `${pub}/files`;

  if (envPath) {
    // Ephemeral stacks should not pin ports in env files. In stack runtime, callers set
    // HAPPIER_STACK_EPHEMERAL_PORTS=1 (via stack.runtime.json overlay) while the stack owner is alive.
    //
    // For offline tooling (e.g. auth seeding) we still want to preserve the invariant:
    // - non-main stacks are ephemeral-by-default unless the user explicitly pinned ports already.
    const runtimeEphemeral = (env.HAPPIER_STACK_EPHEMERAL_PORTS ?? '').toString().trim() === '1';
    const alreadyPinnedPorts =
      (managedPostgres && Boolean((existingEnv.HAPPIER_STACK_PG_PORT ?? '').trim())) ||
      Boolean((existingEnv.HAPPIER_STACK_REDIS_PORT ?? '').trim()) ||
      Boolean((existingEnv.HAPPIER_STACK_MINIO_PORT ?? '').trim()) ||
      Boolean((existingEnv.HAPPIER_STACK_MINIO_CONSOLE_PORT ?? '').trim());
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
        // Stable credentials/files: persist these so restarts keep the same DB/user and S3 creds.
        ...(managedPostgres ? [
          { key: 'HAPPIER_STACK_PG_USER', value: pgUser },
          { key: 'HAPPIER_STACK_PG_PASSWORD', value: pgPassword },
          { key: 'HAPPIER_STACK_PG_DATABASE', value: pgDb },
        ] : []),
        { key: 'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', value: secretFile },
        { key: 'S3_ACCESS_KEY', value: s3AccessKey },
        { key: 'S3_SECRET_KEY', value: s3SecretKey },
        { key: 'S3_BUCKET', value: s3Bucket },
        // Ports + derived URLs: persist only when ports are explicitly pinned (non-ephemeral mode).
        ...(ephemeralPorts
          ? []
          : [
              ...(managedPostgres ? [{ key: 'HAPPIER_STACK_PG_PORT', value: String(pgPort) }] : []),
              { key: 'HAPPIER_STACK_REDIS_PORT', value: String(redisPort) },
              { key: 'HAPPIER_STACK_MINIO_PORT', value: String(minioPort) },
              { key: 'HAPPIER_STACK_MINIO_CONSOLE_PORT', value: String(minioConsolePort) },
              // Vars consumed by happier-server:
              { key: 'DATABASE_URL', value: databaseUrl },
              { key: 'REDIS_URL', value: redisUrl },
              { key: 'S3_HOST', value: s3Host },
              { key: 'S3_PORT', value: String(minioPort) },
              { key: 'S3_USE_SSL', value: s3UseSsl },
              { key: 'S3_PUBLIC_URL', value: s3PublicUrl },
            ]),
      ],
    });
  }

  const composePath = join(infraDir, 'docker-compose.yml');
  const projectName = composeProjectName(stackName);
  const yaml = buildComposeYaml({
    infraDir,
    postgres,
    pgPort,
    pgUser,
    pgPassword,
    pgDb,
    redisPort,
    minioPort,
    minioConsolePort,
    s3AccessKey,
    s3SecretKey,
    s3Bucket,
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

  if (!skipMinioInit) {
    // Ensure bucket exists (idempotent). This can race with Minio startup; retry a few times.
    await waitForMinioReadyImpl({ composePath, projectName });
    await dockerComposeImpl({
      composePath,
      projectName,
      args: ['run', '--rm', '--no-deps', 'minio-init'],
      options: { cwd: baseDir, stdio: quiet ? 'ignore' : 'inherit' },
      quiet,
      retries: 3,
    });
  }

  return {
    composePath,
    projectName,
    infraDir,
    env: {
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      S3_HOST: s3Host,
      S3_PORT: String(minioPort),
      S3_USE_SSL: s3UseSsl,
      S3_ACCESS_KEY: s3AccessKey,
      S3_SECRET_KEY: s3SecretKey,
      S3_BUCKET: s3Bucket,
      S3_PUBLIC_URL: s3PublicUrl,
      HANDY_MASTER_SECRET: handyMasterSecret,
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
