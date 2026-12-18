import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { retainedDatabasePreflightPhase, withHostStackDatabaseConnection } from './prepareSourceRuntimeReload.mjs';
import { applyRuntimeServerDatabaseEnv } from '../../utils/server/apply_runtime_server_database_env.mjs';

const POSTGRES_URL = 'postgresql://qa:secret@127.0.0.1:55432/happier';

async function hostStack(t, lines) {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'placed-reload-db-'));
  t.after(() => rm(stackBaseDir, { recursive: true, force: true }));
  if (lines)
    await writeFile(join(stackBaseDir, 'env'), `${lines.join('\n')}\n`);
  return stackBaseDir;
}

// The placed reload worker receives the non-secret server projection; the
// placed start retained the database connection in the host's Stack env file.
test('a placed PostgreSQL reload preflight reads the host-retained database connection', async (t) => {
  const stackBaseDir = await hostStack(t, [
    `DATABASE_URL=${POSTGRES_URL}`,
    'HAPPIER_STACK_SERVER_PORT=4321',
  ]);
  const projected = {
    HAPPIER_DB_PROVIDER: 'postgres',
    HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light',
  };
  assert.throws(
    () =>
      applyRuntimeServerDatabaseEnv({
        env: { ...projected },
        serverDir: stackBaseDir,
      }),
    /postgres requires a compatible explicit DATABASE_URL/u,
  );

  const { env, retainedHostStack } = await withHostStackDatabaseConnection({
    stackBaseDir,
    env: projected,
  });
  assert.equal(retainedHostStack, true);
  assert.equal(env.DATABASE_URL, POSTGRES_URL);
  // Only the connection crosses: the host file's ports and URLs stay out of the replacement smoke.
  assert.equal(env.HAPPIER_STACK_SERVER_PORT, undefined);
  assert.doesNotThrow(() =>
    applyRuntimeServerDatabaseEnv({ env: { ...env }, serverDir: stackBaseDir }),
  );
});

test('an explicit worker connection wins, and a host without a retained file is unchanged', async (t) => {
  const stackBaseDir = await hostStack(t, [
    'DATABASE_URL=postgresql://other@127.0.0.1:1/x',
  ]);
  const explicit = {
    HAPPIER_DB_PROVIDER: 'postgres',
    DATABASE_URL: POSTGRES_URL,
  };
  assert.equal(
    (await withHostStackDatabaseConnection({ stackBaseDir, env: explicit }))
      .env.DATABASE_URL,
    POSTGRES_URL,
  );

  const bare = await hostStack(t, null);
  const env = { HAPPIER_DB_PROVIDER: 'sqlite' };
  assert.deepEqual(
    await withHostStackDatabaseConnection({ stackBaseDir: bare, env }),
    { env, retainedHostStack: false },
  );
});

// A first placed start has no retained Stack yet: target initialization writes the
// host env after preparation, and the server start preflights against it then.
test('the reload worker preflights a retained database only when the host retains a Stack', () => {
  const server = { serverComponent: 'happier-server-light', dbProvider: 'postgres' };
  const shared = { HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'repo-dev' };
  assert.equal(retainedDatabasePreflightPhase({ server, env: {} }), 'after');
  assert.equal(retainedDatabasePreflightPhase({ server, env: shared }), 'before');
  assert.equal(retainedDatabasePreflightPhase({ server, env: shared, retainedHostStack: false }), null);
  assert.equal(retainedDatabasePreflightPhase({ server: null, env: shared }), null);
  assert.equal(retainedDatabasePreflightPhase({ server: { ...server, env: { HAPPIER_STACK_SHARED_DB_SOURCE_STACK: '' } },
    env: shared }), 'after');
});
