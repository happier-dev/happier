// needs built packages
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import {
  applyHappyServerMigrations,
  ensureHappyServerManagedInfra,
} from './happy_server_infra.mjs';

function parseEnvText(text) {
  return Object.fromEntries(String(text).split('\n').flatMap((line) => {
    const index = line.indexOf('=');
    return index > 0 ? [[line.slice(0, index), line.slice(index + 1)]] : [];
  }));
}

test('stack migration dispatch uses the direct child connection while runtime stays pooled', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'happier-stack-migration-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const yarnBoundary = join(dir, 'yarn.cjs');
  await writeFile(yarnBoundary, `process.stdout.write(JSON.stringify({
    direct: process.env.DATABASE_URL === 'direct-connection',
    pooled: process.env.DATABASE_URL === 'runtime-connection',
    script: process.argv.at(-1),
  }));`);
  const serverDir = fileURLToPath(new URL('../../../../../server/', import.meta.url));
  for (const [directUrl, usesDirect] of [['direct-connection', true], [undefined, false], ['', false]]) {
    const env = { ...process.env, HAPPIER_DB_PROVIDER: 'postgres',
      DATABASE_URL: 'runtime-connection', DIRECT_URL: directUrl, npm_execpath: yarnBoundary };
    await applyHappyServerMigrations({ serverDir, env }, {
      pmExecScriptImpl: async input => {
        assert.equal(input.script, 'migrate:deploy');
        const result = spawnSync(process.execPath, ['--import', 'tsx', resolve(serverDir, 'scripts/migrate.deploy.ts')], {
          cwd: serverDir, env: input.env, encoding: 'utf8',
        });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), { direct: usesDirect, pooled: !usesDirect, script: 'migrate:full:deploy' });
      },
    });
    assert.equal(env.DATABASE_URL === 'runtime-connection', true);
  }
});

test('mysql managed infra keeps shared services without allocating or waiting for postgres', async (t) => {
  const baseDir = await mkdtemp(join(tmpdir(), 'happier-mysql-infra-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  const allocatedStarts = [];
  const allocationReservations = [];
  let nextPort = 42_000;
  const dockerCalls = [];
  let postgresWaits = 0;
  let redisWaits = 0;
  const databaseUrl = 'mysql://operator:secret@db.example/happier';
  const envPath = join(baseDir, 'env');
  await writeFile(envPath, [
    'HAPPIER_DB_PROVIDER=mysql',
    `DATABASE_URL=${databaseUrl}`,
    'HAPPIER_STACK_PG_PORT=45432',
    'HAPPIER_STACK_PG_USER=stale-postgres-user',
    'HAPPIER_STACK_PG_PASSWORD=stale-postgres-password',
    'HAPPIER_STACK_PG_DATABASE=stale-postgres-database',
    '',
  ].join('\n'), 'utf8');

  const result = await ensureHappyServerManagedInfra(
    {
      stackName: 'mysql-provider-test',
      baseDir,
      serverPort: 3005,
      envPath,
      env: { HAPPIER_DB_PROVIDER: 'mysql', DATABASE_URL: databaseUrl },
      quiet: true,
    },
    {
      ensureDockerComposeImpl: async () => {},
      pickNextFreeTcpPortImpl: async (start, { reservedPorts }) => {
        allocatedStarts.push(start);
        allocationReservations.push(new Set(reservedPorts));
        return nextPort++;
      },
      dockerComposeImpl: async (input) => dockerCalls.push(input),
      waitForHealthyPostgresImpl: async () => { postgresWaits += 1; },
      waitForHealthyRedisImpl: async () => { redisWaits += 1; },
    },
  );

  const compose = await readFile(result.composePath, 'utf8');
  const persistedEnv = await readFile(envPath, 'utf8');
  assert.equal(result.env.DATABASE_URL, databaseUrl);
  assert.equal(result.env.HAPPIER_FILES_BACKEND, 'local');
  assert.equal(postgresWaits, 0);
  assert.equal(redisWaits, 1);
  assert.equal(allocatedStarts.length, 1);
  assert.ok(allocationReservations.every((ports) => !ports.has(45_432)));
  assert.equal(dockerCalls.length, 1);
  assert.doesNotMatch(compose, /^  postgres:/m);
  assert.match(compose, /^  redis:/m);
  assert.doesNotMatch(compose, /^  minio(?:-init)?:/m);
  assert.equal(parseEnvText(persistedEnv).DATABASE_URL, databaseUrl);
  assert.doesNotMatch(persistedEnv, /^HAPPIER_STACK_PG_/m);
  assert.doesNotMatch(persistedEnv, /^HAPPIER_STACK_REDIS_PORT=/m);
  assert.match(persistedEnv, /^HAPPIER_STACK_HANDY_MASTER_SECRET_FILE=/m);
  assert.doesNotMatch(persistedEnv, /^S3_/m);
});

test('external postgres authority keeps shared services without allocating or waiting for managed postgres', async (t) => {
  const baseDir = await mkdtemp(join(tmpdir(), 'happier-external-postgres-infra-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  const allocatedStarts = [];
  const allocationReservations = [];
  let nextPort = 43_000;
  const dockerCalls = [];
  let postgresWaits = 0;
  let redisWaits = 0;
  const databaseUrl = 'postgresql://operator:secret@db.example/happier?sslmode=require';
  const storage = {
    HAPPIER_FILES_BACKEND: 's3',
    S3_HOST: 's3.example.test',
    S3_PORT: '9443',
    S3_BUCKET: 'public',
    S3_PUBLIC_URL: 'https://files.example.test/public',
  };
  const envPath = join(baseDir, 'env');
  await writeFile(envPath, [
    'HAPPIER_DB_PROVIDER=postgres',
    `DATABASE_URL=${databaseUrl}`,
    ...Object.entries(storage).map(([key, value]) => `${key}=${value}`),
    'HAPPIER_STACK_PG_PORT=45432',
    'HAPPIER_STACK_PG_USER=stale-postgres-user',
    'HAPPIER_STACK_PG_PASSWORD=stale-postgres-password',
    'HAPPIER_STACK_PG_DATABASE=stale-postgres-database',
    '',
  ].join('\n'), 'utf8');

  const result = await ensureHappyServerManagedInfra(
    {
      stackName: 'external-postgres-provider-test',
      baseDir,
      serverPort: 3005,
      envPath,
      env: { HAPPIER_DB_PROVIDER: 'postgres', DATABASE_URL: databaseUrl },
      quiet: true,
    },
    {
      ensureDockerComposeImpl: async () => {},
      pickNextFreeTcpPortImpl: async (start, { reservedPorts }) => {
        allocatedStarts.push(start);
        allocationReservations.push(new Set(reservedPorts));
        return nextPort++;
      },
      dockerComposeImpl: async (input) => dockerCalls.push(input),
      waitForHealthyPostgresImpl: async () => { postgresWaits += 1; },
      waitForHealthyRedisImpl: async () => { redisWaits += 1; },
    },
  );

  const compose = await readFile(result.composePath, 'utf8');
  const persistedEnv = await readFile(envPath, 'utf8');
  assert.equal(result.env.DATABASE_URL, databaseUrl);
  assert.equal(postgresWaits, 0);
  assert.equal(redisWaits, 1);
  assert.equal(allocatedStarts.length, 1);
  assert.ok(allocationReservations.every((ports) => !ports.has(45_432)));
  assert.equal(dockerCalls.length, 1);
  assert.doesNotMatch(compose, /^  postgres:/m);
  assert.match(compose, /^  redis:/m);
  assert.doesNotMatch(compose, /^  minio(?:-init)?:/m);
  assert.equal(parseEnvText(persistedEnv).DATABASE_URL, databaseUrl);
  assert.doesNotMatch(persistedEnv, /^HAPPIER_STACK_PG_/m);
  assert.doesNotMatch(persistedEnv, /^HAPPIER_STACK_REDIS_PORT=/m);
  assert.match(persistedEnv, /^HAPPIER_STACK_HANDY_MASTER_SECRET_FILE=/m);
  const effective = { ...parseEnvText(persistedEnv), ...result.env };
  for (const [key, value] of Object.entries(storage)) {
    assert.equal(effective[key], value);
  }
  assert.equal(effective.S3_ACCESS_KEY, undefined);
  assert.equal(effective.S3_SECRET_KEY, undefined);
});

for (const { caseName, stateDirectory, major, mountPath } of [
  { caseName: 'fresh', stateDirectory: 'pgdata-18', major: 18, mountPath: '/var/lib/postgresql' },
  { caseName: 'retained', stateDirectory: 'pgdata', major: 16, mountPath: '/var/lib/postgresql/data' },
]) {
  test(`postgres managed infra keeps the ${caseName} database image and mount across restart`, async (t) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-postgres-infra-'));
    t.after(() => rm(baseDir, { recursive: true, force: true }));

    const statePath = join(baseDir, 'happier-server', 'infra', stateDirectory);
    if (caseName === 'retained') await mkdir(statePath, { recursive: true });

    const envPath = join(baseDir, 'env');
    await writeFile(envPath, [
      'HAPPIER_DB_PROVIDER=postgres',
      'HAPPIER_STACK_PG_USER=postgres-user',
      'HAPPIER_STACK_PG_PASSWORD=postgres-password',
      'HAPPIER_STACK_PG_DATABASE=postgres-database',
      '',
    ].join('\n'), 'utf8');

    const allocatedStarts = [];
    let nextPort = 42_000;
    const dockerCalls = [];
    const postgresWaits = [];
    let redisWaits = 0;

    const result = await ensureHappyServerManagedInfra(
      {
        stackName: 'main',
        baseDir,
        serverPort: 3005,
        envPath,
        env: { HAPPIER_DB_PROVIDER: 'postgres' },
        quiet: true,
      },
      {
        ensureDockerComposeImpl: async () => {},
        pickNextFreeTcpPortImpl: async (start) => {
          allocatedStarts.push(start);
          return nextPort++;
        },
        dockerComposeImpl: async (input) => dockerCalls.push(input),
        waitForHealthyPostgresImpl: async (input) => postgresWaits.push(input),
        waitForHealthyRedisImpl: async () => { redisWaits += 1; },
      },
    );

    const compose = await readFile(result.composePath, 'utf8');
    const persistedEnv = await readFile(envPath, 'utf8');
    assert.deepEqual(allocatedStarts, [4_005, 42_001]);
    assert.equal(postgresWaits.length, 1);
    assert.equal(postgresWaits[0].pgUser, 'postgres-user');
    assert.equal(postgresWaits[0].pgDb, 'postgres-database');
    assert.equal(redisWaits, 1);
    assert.equal(dockerCalls.length, 1);
    assert.match(compose, new RegExp(`^    image: postgres:${major}-alpine@sha256:[a-f0-9]{64}$`, 'm'));
    assert.ok(compose.includes(`    - "${statePath}:${mountPath}"`));
    assert.match(compose, /^  redis:/m);
    assert.doesNotMatch(compose, /^  minio(?:-init)?:/m);
    assert.equal(
      result.env.DATABASE_URL,
      'postgresql://postgres-user:postgres-password@127.0.0.1:42000/postgres-database',
    );
    assert.match(persistedEnv, /^HAPPIER_STACK_PG_PORT=42000$/m);
    assert.match(persistedEnv, /^HAPPIER_STACK_PG_USER=postgres-user$/m);
    assert.match(persistedEnv, /^HAPPIER_STACK_PG_PASSWORD=postgres-password$/m);
    assert.match(persistedEnv, /^HAPPIER_STACK_PG_DATABASE=postgres-database$/m);

    // Docker creates the host directory when it starts a fresh database.
    await mkdir(statePath, { recursive: true });
    allocatedStarts.length = 0;
    dockerCalls.length = 0;
    postgresWaits.length = 0;
    redisWaits = 0;
    const restarted = await ensureHappyServerManagedInfra(
      {
        stackName: 'main',
        baseDir,
        serverPort: 3005,
        envPath,
        env: parseEnvText(persistedEnv),
        quiet: true,
      },
      {
        ensureDockerComposeImpl: async () => {},
        pickNextFreeTcpPortImpl: async (start) => {
          allocatedStarts.push(start);
          return nextPort++;
        },
        dockerComposeImpl: async (input) => dockerCalls.push(input),
        waitForHealthyPostgresImpl: async (input) => postgresWaits.push(input),
        waitForHealthyRedisImpl: async () => { redisWaits += 1; },
      },
    );

    assert.equal(restarted.env.DATABASE_URL, result.env.DATABASE_URL);
    assert.deepEqual(allocatedStarts, []);
    assert.equal(postgresWaits.length, 1);
    assert.equal(redisWaits, 1);
    assert.equal(dockerCalls.length, 1);
    assert.equal(await readFile(restarted.composePath, 'utf8'), compose);
  });
}

test('managed postgres does not start when both versioned data directories are present', async (t) => {
  const baseDir = await mkdtemp(join(tmpdir(), 'happier-postgres-ambiguous-infra-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  for (const directory of ['pgdata', 'pgdata-18']) {
    await mkdir(join(baseDir, 'happier-server', 'infra', directory), { recursive: true });
  }
  await assert.rejects(ensureHappyServerManagedInfra({
    stackName: 'main',
    baseDir,
    serverPort: 3005,
    env: { HAPPIER_DB_PROVIDER: 'postgres' },
  }, {
    ensureDockerComposeImpl: async () => {},
    dockerComposeImpl: async () => assert.fail('Compose attempted to start with two possible database directories'),
  }), /Both PostgreSQL 16/);
});

test('applyHappyServerMigrations delegates every provider to one canonical dispatcher', async () => {
  for (const dbProvider of ['postgres', 'mysql', 'sqlite', 'pglite']) {
    const calls = [];
    const quiet = dbProvider === 'mysql';
    const env = {
      HAPPIER_DB_PROVIDER: dbProvider,
      ...(dbProvider === 'mysql' ? { DATABASE_URL: 'mysql://operator/db' } : {}),
    };
    await applyHappyServerMigrations(
      { serverDir: '/server', env, dbProvider, quiet },
      { pmExecScriptImpl: async (input) => calls.push(input) },
    );

    assert.deepEqual(calls, [{
      dir: '/server',
      script: 'migrate:deploy',
      args: [],
      env,
      quiet,
    }]);
  }
});

test('managed infra requires an explicit storage choice before replacing a Compose project with retained MinIO data', async (t) => {
  const baseDir = await mkdtemp(join(tmpdir(), 'happier-legacy-minio-infra-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  const legacyDir = join(baseDir, 'happier-server', 'infra', 'minio');
  await mkdir(legacyDir, { recursive: true });
  const retained = join(legacyDir, 'fixture');
  await writeFile(retained, 'retained object');

  await assert.rejects(ensureHappyServerManagedInfra({
    stackName: 'legacy-minio',
    baseDir,
    serverPort: 3005,
    env: { HAPPIER_DB_PROVIDER: 'postgres' },
  }, {
    ensureDockerComposeImpl: async () => assert.fail('storage admission must precede Docker'),
  }), /retained MinIO data/);
  assert.equal(await readFile(retained, 'utf8'), 'retained object');
});
