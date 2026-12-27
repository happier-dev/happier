// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFile, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildStackHarnessEnv, writeLoggedJsonBin } from './testkit/core/fake_bin_harness.mjs';
import { runNodeCapture } from './testkit/core/run_node_capture.mjs';
import { writeFakeServerDatabaseOwner } from './testkit/core/server_database_fixture.mjs';
import { readEnvObjectFromFile, readEnvValueFromFile } from './utils/env/read.mjs';

async function createMigrationFixture(t, { sourceProvider, targetProvider, targetDatabaseUrl, repositoryDir }) {
  const root = await mkdtemp(join(tmpdir(), 'hstack-migrate-provider-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const storageDir = join(root, 'storage');
  const fromEnvPath = join(storageDir, 'from', 'env');
  const toEnvPath = join(storageDir, 'to', 'env');
  await mkdir(join(storageDir, 'from'), { recursive: true });
  await mkdir(join(storageDir, 'to'), { recursive: true });
  await writeFile(fromEnvPath, [
    'HAPPIER_STACK_SERVER_COMPONENT=happier-server-light',
    ...(repositoryDir ? [`HAPPIER_STACK_REPO_DIR=${repositoryDir}`] : []),
    ...(sourceProvider == null ? [] : [`HAPPIER_DB_PROVIDER=${sourceProvider}`]),
    '',
  ].join('\n'), 'utf8');
  await writeFile(toEnvPath, [
    'HAPPIER_STACK_SERVER_COMPONENT=happier-server',
    ...(repositoryDir ? [`HAPPIER_STACK_REPO_DIR=${repositoryDir}`] : []),
    `HAPPIER_DB_PROVIDER=${targetProvider}`,
    ...(targetDatabaseUrl ? [`DATABASE_URL=${targetDatabaseUrl}`] : []),
    '',
  ].join('\n'), 'utf8');
  return {
    env: {
      ...process.env,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_STACK_ENV_FILE: join(root, 'nonexistent-active-env'),
    },
    fromEnvPath,
    toEnvPath,
    sourceDataDir: join(storageDir, 'from', 'server-light'),
    targetDataDir: join(storageDir, 'to', 'happier-server'),
  };
}

async function runMigration(fixture, ...args) {
  return await runNodeCapture([
    '--conditions=happier-source', '--import', new URL('../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href,
    join(import.meta.dirname, 'migrate.mjs'),
    'light-to-server',
    '--from-stack=from',
    '--to-stack=to',
    '--json',
    ...args,
  ], { cwd: join(import.meta.dirname, '..'), env: fixture.env });
}

test('light-to-server rejects the default SQLite source before side effects', async (t) => {
  const fixture = await createMigrationFixture(t, { sourceProvider: null, targetProvider: 'postgres' });
  const before = await readFile(fixture.toEnvPath, 'utf8');
  const result = await runMigration(fixture);
  assert.notEqual(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(`${result.stdout}\n${result.stderr}`, /supported.*pglite.*postgres|pglite.*postgres.*supported/i);
  assert.equal(await readFile(fixture.toEnvPath, 'utf8'), before);
});

test('light-to-server rejects a MySQL target before side effects', async (t) => {
  const fixture = await createMigrationFixture(t, {
    sourceProvider: 'pglite',
    targetProvider: 'mysql',
    targetDatabaseUrl: 'mysql://operator:secret@db.example.test:3306/happier',
  });
  const before = await readFile(fixture.toEnvPath, 'utf8');
  const result = await runMigration(fixture);
  assert.notEqual(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(`${result.stdout}\n${result.stderr}`, /supported.*pglite.*postgres|pglite.*postgres.*supported/i);
  assert.equal(await readFile(fixture.toEnvPath, 'utf8'), before);
});

test('light-to-server preserves the target master secret when it cannot admit the target database', async (t) => {
  const fixture = await createMigrationFixture(t, {
    sourceProvider: 'pglite',
    targetProvider: 'postgres',
    targetDatabaseUrl: 'mysql://db.example.test/happier',
  });
  await appendFile(fixture.toEnvPath, 'HAPPIER_STACK_MANAGED_INFRA=0\n');
  const targetSecretPath = join(fixture.targetDataDir, 'handy-master-secret.txt');
  await mkdir(fixture.sourceDataDir, { recursive: true });
  await mkdir(fixture.targetDataDir, { recursive: true });
  await writeFile(join(fixture.sourceDataDir, 'handy-master-secret.txt'), 'source-secret\n');
  await writeFile(targetSecretPath, 'target-secret\n');

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /postgres DATABASE_URL must use postgres/);
  assert.equal(await readFile(targetSecretPath, 'utf8'), 'target-secret\n');
});

async function createCopyFixture(t, targetSessionCount, targetAccountCount = 0, { managedDatabase = false, primaryTeamId = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hstack-migrate-copy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositoryDir = join(root, 'repo');
  const serverDir = join(repositoryDir, 'apps', 'server');
  const copiedSessionPath = join(root, 'copied-session');
  // Stand in for database I/O and process dependencies. The command still runs
  // the real database copy task, including its nonempty-target decision.
  await writeFakeServerDatabaseOwner({
    serverDir,
    createClientSource: `
      const session = {
        count: async () => {
          const blockedEnv = process.env.HSTACK_TEST_BLOCK_RECOVERY_ENV;
          if (blockedEnv && provider === 'postgres') {
            const { mkdir, rename } = await import('node:fs/promises');
            await rename(blockedEnv, blockedEnv + '.saved');
            await mkdir(blockedEnv);
          }
          return ${targetSessionCount};
        },
        findMany: async () => provider === 'pglite' ? [{ id: 'source-session', primaryTeamId: ${JSON.stringify(primaryTeamId)} }] : [],
        createMany: async () => {
          const { writeFile } = await import('node:fs/promises');
          await writeFile(${JSON.stringify(copiedSessionPath)}, 'copied');
          return { count: 1 };
        },
      };
      const empty = { findMany: async () => [], count: async () => 0 };
      const account = { ...empty, count: async () => ${targetAccountCount} };
      return { session, sessionMessage: empty, account, machine: empty,
        sessionGrant: { findFirst: async () => null }, simpleCache: { findUnique: async () => null },
        accountIdentity: empty, accountEmail: empty, accountPasswordCredential: empty, accountSignIn: empty,
        accessKey: empty, sessionDataKeyEnvelope: empty, sessionPendingMessage: empty,
        async $queryRaw() { return [{ acquired: true }]; },
        async $transaction(run) { return await run(this); }, async $disconnect() {} };
    `,
  });
  await writeFile(join(serverDir, 'sources', 'storage', 'openPgliteDatabase.ts'),
    'export async function openPgliteDatabase() { return { async close() {} }; }\n');
  for (const [module, name] of [
    ['modules/serverKeyring.ts', 'readServerKeyrings'],
    ['app/serverIdentity/serverIdentity.ts', 'carryServerIdentityIntoDatabaseCopy'],
  ]) {
    const path = join(serverDir, 'sources', module);
    await mkdir(dirname(path), { recursive: true });
    const owner = new URL(`../../server/sources/${module}`, import.meta.url);
    await writeFile(path, `export { ${name} } from ${JSON.stringify(owner.href)};\n`);
  }
  await writeFile(join(serverDir, 'scripts', 'runTsx.mjs'), `
    const configArg = process.argv.indexOf('--tsconfig') + 1;
    process.argv[configArg] = ${JSON.stringify(fileURLToPath(new URL('../../server/tsconfig.exec.json', import.meta.url)))};
    await import(${JSON.stringify(new URL('../../server/scripts/runTsx.mjs', import.meta.url).href)});
  `);
  await writeFile(join(serverDir, 'sources', 'storage', 'pgliteFramedSocketServer.mjs'), `
    export class FramedPgliteSocketServer {
      async start() {}
      async stop() {}
      getServerConn() { return 'postgresql://db.example.test/source'; }
    }
  `);
  const docker = writeLoggedJsonBin({
    root, name: 'docker', logEnvVar: 'HSTACK_TEST_DOCKER_LOG',
    body: 'if (process.argv.at(-1) === "ping") console.log("PONG");',
  });
  const pnpm = writeLoggedJsonBin({
    root, name: 'pnpm',
    body: `
      if (process.argv.includes("--version")) console.log("12.28.0");
      if (process.argv.includes("migrate:deploy") && process.env.HAPPIER_DB_PROVIDER === "postgres") {
        console.log("Prisma schema loaded");
      }
      if (process.argv.includes("migrate:deploy") && process.env.HAPPIER_DB_PROVIDER === "postgres"
          && process.env.DIRECT_URL === "postgresql://db.example.test/unrelated") process.exit(1);
      if (process.argv.includes("migrate:deploy") && process.env.HAPPIER_DB_PROVIDER === "pglite"
          && process.env.HSTACK_TEST_CHANGE_TARGET_ENV) {
        const [path, updates] = JSON.parse(process.env.HSTACK_TEST_CHANGE_TARGET_ENV);
        const { readFileSync, writeFileSync } = require('node:fs');
        const lines = readFileSync(path, 'utf8').split('\\n')
          .filter(line => !Object.hasOwn(updates, line.split('=')[0]));
        const entries = Object.entries(updates).map(([key, value]) => key + '=' + value);
        writeFileSync(path, [...lines, ...entries, ''].join('\\n'));
      }
    `,
  });
  const fixture = await createMigrationFixture(t, {
    repositoryDir, sourceProvider: 'pglite', targetProvider: 'postgres',
    targetDatabaseUrl: managedDatabase ? undefined : 'postgresql://db.example.test/target',
  });
  fixture.env = buildStackHarnessEnv({
    baseEnv: fixture.env,
    binDirs: [docker.binDir],
    extraEnv: { npm_execpath: pnpm.binPath },
  });
  const sourceDbDir = join(fixture.sourceDataDir, 'pglite');
  const targetSecretPath = join(fixture.targetDataDir, 'handy-master-secret.txt');
  await mkdir(sourceDbDir, { recursive: true });
  await mkdir(fixture.targetDataDir, { recursive: true });
  await writeFile(join(sourceDbDir, 'PG_VERSION'), '19\n');
  await writeFile(join(fixture.sourceDataDir, 'handy-master-secret.txt'), 'source-secret\n');
  await writeFile(targetSecretPath, 'target-secret\n');
  return { ...fixture, targetSecretPath, copiedSessionPath };
}

test('light-to-server reports a Team migration refusal to the operator even with force', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 0, { primaryTeamId: 'source-team' });
  const result = await runMigration(fixture, '--force');

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /Team-linked Sessions.*keep.*source stack/i);
  assert.match(result.stderr, /EMIGRATIONTEAMSESSIONS/);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
});

test('light-to-server installs and pins the source master secret', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  const result = await runMigration(fixture);

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.equal(JSON.parse(result.stdout).migrated.sessions, 1);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'source-secret\n');
  assert.equal(await readEnvValueFromFile(fixture.toEnvPath, 'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE'), fixture.targetSecretPath);
});

test('light-to-server reports the committed database when the optional public file copy fails', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  const result = await runMigration(fixture, '--include-files');

  assert.equal(await readFile(fixture.copiedSessionPath, 'utf8'), 'copied');
  assert.equal(result.code, 1);
  const outcome = JSON.parse(result.stdout);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error, 'public_files_copy_failed');
  assert.equal(outcome.migrated.sessions, 1);
  assert.equal(outcome.filesMirrored, false);
});

test('light-to-server preserves the startup signing and storage keyrings with their previous keys', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  const signing = { active: { id: 'auth-current', secret: 'auth-current-secret' },
    previous: [{ id: 'auth-old', secret: 'auth-old-secret' }] };
  const storage = { active: { id: 'storage-current', secret: 'storage-current-secret' },
    previous: [{ id: 'storage-old', secret: 'storage-old-secret' }] };
  await writeFile(join(fixture.sourceDataDir, 'server-auth-keyring.json'), JSON.stringify(signing, null, 2));
  await writeFile(join(fixture.sourceDataDir, 'server-storage-keyring.json'), JSON.stringify(storage, null, 2));

  const result = await runMigration(fixture);

  assert.equal(result.code, 0, result.stderr);
  const targetEnv = await readEnvObjectFromFile(fixture.toEnvPath);
  assert.deepEqual(JSON.parse(targetEnv.HAPPIER_SERVER_AUTH_KEYRING), signing);
  assert.deepEqual(JSON.parse(targetEnv.HAPPIER_SERVER_STORAGE_KEYRING), storage);
  assert.equal((await stat(fixture.toEnvPath)).mode & 0o077, 0);
});

test('light-to-server refuses a recovery set that would make the target fail to start', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  const signing = JSON.stringify({ active: { id: 'auth-current', secret: 'shared-secret' } });
  const storage = JSON.stringify({ active: { id: 'storage-current', secret: 'shared-secret' } });
  await appendFile(fixture.fromEnvPath, `HAPPIER_SERVER_AUTH_KEYRING=${signing}\n`);
  await appendFile(fixture.toEnvPath, `HAPPIER_SERVER_STORAGE_KEYRING=${storage}\n`);
  const targetEnvBefore = await readFile(fixture.toEnvPath, 'utf8');

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Auth signing key must differ from storage sealing keys/);
  assert.equal(await readFile(fixture.toEnvPath, 'utf8'), targetEnvBefore);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
});

test('light-to-server preserves the startup signing and storage keyrings of an occupied target with a different sealing key', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 1);
  const source = JSON.stringify({ active: { id: 'source', secret: 'source-storage-secret' } });
  const target = JSON.stringify({ active: { id: 'target', secret: 'target-storage-secret' } });
  await writeFile(fixture.targetSecretPath, 'source-secret\n');
  await appendFile(fixture.fromEnvPath, `HAPPIER_SERVER_STORAGE_KEYRING=${source}\n`);
  await appendFile(fixture.toEnvPath, `HAPPIER_SERVER_STORAGE_KEYRING=${target}\n`);

  const result = await runMigration(fixture, '--force');

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /target HAPPIER_SERVER_STORAGE_KEYRING differs from the source/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
  assert.equal(await readEnvValueFromFile(fixture.toEnvPath, 'HAPPIER_SERVER_STORAGE_KEYRING'), target);
});

test('light-to-server leaves the target secret and its env setting intact when the target contains data', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 1);
  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /target database is not empty .*sessions=1, messages=0/);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
  assert.doesNotMatch(await readFile(fixture.toEnvPath, 'utf8'), /^HAPPIER_STACK_HANDY_MASTER_SECRET_FILE=/m);
});

test('light-to-server refuses an account-only target without copying or changing its master secret', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 1);
  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /target database is not empty .*accounts=1/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
  assert.doesNotMatch(await readFile(fixture.toEnvPath, 'utf8'), /^HAPPIER_STACK_HANDY_MASTER_SECRET_FILE=/m);
});

test('light-to-server refuses a forced merge into an account-only target with a different effective master secret', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 1);
  fixture.env.HANDY_MASTER_SECRET = 'source-secret';
  const result = await runMigration(fixture, '--force');

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /cannot merge.*effective master secret/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
});

test('light-to-server selects the named stack database when the shell has a different database configured', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 0, { managedDatabase: true });
  fixture.env.DATABASE_URL = 'mysql://db.example.test/unrelated';
  fixture.env.DIRECT_URL = 'postgresql://db.example.test/unrelated';

  const result = await runMigration(fixture);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).migrated.sessions, 1);
  assert.match(await readFile(join(fixture.targetDataDir, 'infra', 'docker-compose.yml'), 'utf8'), /postgres:18-alpine/);
});

test('light-to-server rejects a standalone target DIRECT_URL before preparing infrastructure', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 0, { managedDatabase: true });
  await appendFile(fixture.toEnvPath, 'DIRECT_URL=postgresql://db.example.test/direct\n');

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /target DIRECT_URL requires DATABASE_URL/);
  await assert.rejects(readFile(join(fixture.targetDataDir, 'infra', 'docker-compose.yml')), { code: 'ENOENT' });
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
});

test('light-to-server allows a forced merge into an account-only target with a matching fallback master secret', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 1);
  await writeFile(fixture.targetSecretPath, 'source-secret\n');
  const result = await runMigration(fixture, '--force');

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).migrated.sessions, 1);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'source-secret\n');
});

test('light-to-server rejects a forced merge when the configured target master secret changes during staging', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 1);
  await appendFile(fixture.toEnvPath, 'HANDY_MASTER_SECRET=source-secret\n');
  fixture.env.HSTACK_TEST_CHANGE_TARGET_ENV = JSON.stringify([fixture.toEnvPath, { HANDY_MASTER_SECRET: 'rotated-secret' }]);

  const result = await runMigration(fixture, '--force');

  assert.equal(await readEnvValueFromFile(fixture.toEnvPath, 'HANDY_MASTER_SECRET'), 'rotated-secret');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /cannot merge.*effective master secret/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
});

test('light-to-server rejects a forced merge when the target switches databases during staging', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 1);
  await appendFile(fixture.toEnvPath, 'HANDY_MASTER_SECRET=target-secret\n');
  const otherDatabaseUrl = 'postgresql://db.example.test/other-target';
  fixture.env.HSTACK_TEST_CHANGE_TARGET_ENV = JSON.stringify([fixture.toEnvPath, {
    DATABASE_URL: otherDatabaseUrl, HANDY_MASTER_SECRET: 'source-secret',
  }]);

  const result = await runMigration(fixture, '--force');

  assert.equal(await readEnvValueFromFile(fixture.toEnvPath, 'DATABASE_URL'), otherDatabaseUrl);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /target database configuration changed during staging/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
});

test('light-to-server prefers the configured source master secret to the source file', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  await appendFile(fixture.fromEnvPath, 'HANDY_MASTER_SECRET=direct-source-secret\n');

  const result = await runMigration(fixture);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).migrated.sessions, 1);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'direct-source-secret\n');
});

test('light-to-server refuses a different configured target master secret before copying data', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  await appendFile(fixture.toEnvPath, 'HANDY_MASTER_SECRET=direct-target-secret\n');

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /target HANDY_MASTER_SECRET differs from the source master secret/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
});

test('light-to-server accepts the matching configured target master secret without replacing its fallback file', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  await appendFile(fixture.toEnvPath, 'HANDY_MASTER_SECRET=source-secret\n');

  const result = await runMigration(fixture);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).migrated.sessions, 1);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
});

test('light-to-server refuses a direct source key the target would trim before copying data', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  await appendFile(fixture.fromEnvPath, 'HANDY_MASTER_SECRET=" source-secret "\n');

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /target cannot preserve the source master secret verbatim/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
});

test('light-to-server refuses an unmanaged target whose startup will ignore the secret file', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  await appendFile(fixture.toEnvPath, 'HAPPIER_STACK_MANAGED_INFRA=0\n');

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /unmanaged target must configure HANDY_MASTER_SECRET/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
});

test('light-to-server uses the explicit database and verbatim key of an unmanaged target without Docker', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  const dockerLog = join(fixture.targetDataDir, 'docker.log');
  fixture.env.HSTACK_TEST_DOCKER_LOG = dockerLog;
  await appendFile(fixture.fromEnvPath, 'HANDY_MASTER_SECRET=" source-secret "\n');
  await appendFile(fixture.toEnvPath, 'HAPPIER_STACK_MANAGED_INFRA=0\nHANDY_MASTER_SECRET=" source-secret "\n');

  const result = await runMigration(fixture);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).migrated.sessions, 1);
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
  await assert.rejects(stat(dockerLog), { code: 'ENOENT' });
});

test('light-to-server requires an explicit database for an unmanaged target', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0, 0, { managedDatabase: true });
  const dockerLog = join(fixture.targetDataDir, 'docker.log');
  fixture.env.HSTACK_TEST_DOCKER_LOG = dockerLog;
  await appendFile(fixture.toEnvPath, 'HAPPIER_STACK_MANAGED_INFRA=0\nHANDY_MASTER_SECRET=source-secret\n');
  const before = await readFile(fixture.toEnvPath, 'utf8');

  const result = await runMigration(fixture);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /unmanaged target.*DATABASE_URL/);
  assert.equal(await readFile(fixture.toEnvPath, 'utf8'), before);
  await assert.rejects(stat(dockerLog), { code: 'ENOENT' });
  await assert.rejects(stat(fixture.copiedSessionPath), { code: 'ENOENT' });
});

for (const state of ['missing', 'empty']) {
  test(`light-to-server refuses a source master secret that is ${state} before copying data`, { skip: process.platform === 'win32' }, async (t) => {
    const fixture = await createCopyFixture(t, 0);
    const sourcePath = join(fixture.sourceDataDir, 'handy-master-secret.txt');
    if (state === 'missing') await rm(sourcePath);
    else await writeFile(sourcePath, '\n');

    const result = await runMigration(fixture);

    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /source at-rest secret is (unavailable|empty)/);
    await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
    assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
  });
}

test('light-to-server leaves the destination empty when the master secret cannot be installed', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  const blockedPath = join(fixture.targetDataDir, 'directory');
  await mkdir(blockedPath);
  await appendFile(fixture.toEnvPath, `HAPPIER_STACK_HANDY_MASTER_SECRET_FILE=${blockedPath}\n`);

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /could not install the target master secret/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
  assert.equal(await readFile(fixture.targetSecretPath, 'utf8'), 'target-secret\n');
});

test('light-to-server leaves the destination empty when the recovery env cannot be updated', { skip: process.platform === 'win32' }, async (t) => {
  const fixture = await createCopyFixture(t, 0);
  fixture.env.HSTACK_TEST_BLOCK_RECOVERY_ENV = fixture.toEnvPath;
  await appendFile(fixture.toEnvPath, 'HANDY_MASTER_SECRET=source-secret\n');
  await writeFile(join(fixture.sourceDataDir, 'server-storage-keyring.json'),
    JSON.stringify({ active: { id: 'storage', secret: 'storage-secret' } }));

  const result = await runMigration(fixture);

  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /EISDIR/);
  await assert.rejects(readFile(fixture.copiedSessionPath), { code: 'ENOENT' });
});
