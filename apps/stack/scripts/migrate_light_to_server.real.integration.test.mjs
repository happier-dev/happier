import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

import {
  buildDatabaseUrlForContainer,
  buildDbContainerPlan,
  parseDockerPortLine,
  sanitizeDockerEnv,
} from '../../../packages/tests/scripts/extended-db-docker.plan.mjs';
import { runCommandCapture } from './testkit/core/run_node_capture.mjs';
import { applyHappyServerMigrations } from './utils/server/infra/happy_server_infra.mjs';
import { runServerDatabaseTask } from './utils/server/server_database_task.mjs';

const serverDir = join(import.meta.dirname, '../../server');

async function startDisposablePostgres(t) {
  const plan = buildDbContainerPlan({ db: 'postgres' });
  const docker = args => runCommandCapture('docker', args, { env: sanitizeDockerEnv(process.env) });
  const checkedDocker = async args => {
    const result = await docker(args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  const container = await checkedDocker([
    'run', '-d', '--rm', '--name', plan.name, '-p', plan.ports.publishSpec,
    ...Object.entries(plan.env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    'postgres:17.12-alpine',
  ]);
  t.after(() => checkedDocker(['rm', '-f', '-v', container]));
  const exec = args => ['exec', container, ...args];
  const connection = ['-h', '127.0.0.1', '-U', plan.env.POSTGRES_USER, '-d', plan.env.POSTGRES_DB];
  const deadline = Date.now() + 30_000;
  for (;;) {
    const ready = await docker(exec(['pg_isready', ...connection]));
    if (ready.code === 0) break;
    assert.ok(Date.now() < deadline, ready.stderr || ready.stdout);
    await delay(250);
  }
  const binding = parseDockerPortLine(await checkedDocker(['port', container, `${plan.ports.containerPort}/tcp`]));
  return {
    url: buildDatabaseUrlForContainer({ db: 'postgres', ...binding }),
    sql: query => checkedDocker(exec(['psql', ...connection, '-At', '-v', 'ON_ERROR_STOP=1', '-c', query])),
  };
}

test('Light database copy to PostgreSQL derives generated values and commits all rows together', {
  skip: process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'happier-light-postgres-copy-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const pgliteDbDir = join(temp, 'pglite');
  const target = await startDisposablePostgres(t);
  t.diagnostic(await target.sql('SHOW server_version'));
  await applyHappyServerMigrations({
    serverDir, dbProvider: 'postgres', quiet: true,
    env: { ...process.env, DATABASE_URL: target.url, DIRECT_URL: target.url },
  });
  await applyHappyServerMigrations({
    serverDir, dbProvider: 'pglite', quiet: true,
    env: { ...process.env, HAPPY_SERVER_LIGHT_DATA_DIR: temp, HAPPY_SERVER_LIGHT_DB_DIR: pgliteDbDir,
      HAPPIER_SERVER_LIGHT_DATA_DIR: temp, HAPPIER_SERVER_LIGHT_DB_DIR: pgliteDbDir },
  });
  const { PGlite } = createRequire(join(serverDir, 'package.json'))('@electric-sql/pglite');
  const writeSource = async sql => {
    const source = await PGlite.create(pgliteDbDir);
    try { await source.exec(sql); }
    finally { await source.close(); }
  };
  await writeSource(`
    INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account-id', 'account-key', now());
    INSERT INTO "Session" ("id", "accountId", "tag", "metadata", "seq", "updatedAt")
      VALUES ('session-id', 'account-id', 'tag', '{}', 1, now());
    INSERT INTO "SessionDataKeyEnvelope" ("sessionId", "recipientAccountId", "encryptedDataKey")
      VALUES ('session-id', 'account-id', decode('010203', 'hex'));
    INSERT INTO "SessionMessage" ("id", "sessionId", "seq", "content", "updatedAt")
      VALUES ('message-id', 'session-id', 1, '{"t":"encrypted","c":"YWJj"}', now());
  `);
  const copy = () => runServerDatabaseTask({
    serverDir, provider: 'postgres', task: 'copy-light-to-server',
    source: { provider: 'pglite', pgliteDbDir },
    target: { provider: 'postgres', databaseUrl: target.url },
  });
  const counts = () => target.sql(`SELECT
    (SELECT count(*) FROM "Account"),
    (SELECT count(*) FROM "Session"),
    (SELECT count(*) FROM "SessionMessage"),
    (SELECT count(*) FROM "Machine"),
    (SELECT count(*) FROM "AccessKey")`);

  await t.test('copies the Account, Session, Message, and session key envelope and lets PostgreSQL derive attention', async () => {
    assert.deepEqual(await copy(), { accounts: 1, machines: 0, sessions: 1, accessKeys: 0, messages: 1 });
    assert.equal(await counts(), '1|1|1|0|0');
    assert.equal(await target.sql(`SELECT "needsAttention" FROM "Session" WHERE "id" = 'session-id'`), 't');
    assert.equal(await target.sql(`SELECT "content"->>'c' FROM "SessionMessage" WHERE "id" = 'message-id'`), 'YWJj');
    assert.equal(await target.sql(`SELECT encode("encryptedDataKey", 'hex') FROM "SessionDataKeyEnvelope"
      WHERE "sessionId" = 'session-id' AND "recipientAccountId" = 'account-id'`), '010203');
  });

  await t.test('rolls back earlier writes on a late failure and can safely retry', async () => {
    await target.sql(`TRUNCATE "Account" CASCADE;
      ALTER TABLE "SessionMessage" ADD CONSTRAINT "copy_regression_refusal" CHECK ("id" <> 'message-id')`);
    await writeSource(`
      INSERT INTO "Machine" ("id", "accountId", "metadata", "updatedAt")
        VALUES ('machine-id', 'account-id', '{}', now());
      INSERT INTO "AccessKey" ("id", "accountId", "machineId", "sessionId", "data", "updatedAt")
        VALUES ('access-key-id', 'account-id', 'machine-id', 'session-id', 'test-key', now());
    `);
    const error = await copy().then(() => null, cause => cause);
    assert.equal(await counts(), '0|0|0|0|0');
    assert.match(error?.message ?? '', /copy_regression_refusal/);
    await target.sql(`ALTER TABLE "SessionMessage" DROP CONSTRAINT "copy_regression_refusal"`);
    assert.deepEqual(await copy(), { accounts: 1, machines: 1, sessions: 1, accessKeys: 1, messages: 1 });
    assert.equal(await counts(), '1|1|1|1|1');
  });
});
