// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';

import { startLocalDaemonWithAuth, stopLocalDaemon } from './daemon.mjs';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { stopStackWithEnv } from './utils/stack/stop.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';

test('lifecycle refuses to touch a fake host outside the test home', async t => {
  const fixture = await createTempFixture(t);
  const isolationRoot = fixture.path('isolated');
  const hostDir = fixture.path('isolated-host');
  const stackName = 'fake-host';
  const env = sanitizeStackTestRunnerEnv({}, { isolatedStackRoot: isolationRoot });
  const cliEntrypoint = fixture.path('isolated-host', 'cli.mjs');
  const marker = fixture.path('isolated-host', 'invoked');
  await mkdir(isolationRoot);
  await mkdir(hostDir);
  await writeFile(cliEntrypoint, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'called');`);
  const daemonInput = {
    cliBin: cliEntrypoint,
    cliEntrypoint,
    cliHomeDir: hostDir,
    internalServerUrl: 'http://127.0.0.1:1',
    stackName,
    env,
  };
  const error = { code: 'HAPPIER_STACK_TEST_SCOPE' };
  await assert.rejects(stopLocalDaemon(daemonInput), error);
  await assert.rejects(startLocalDaemonWithAuth(daemonInput), error);
  await assert.rejects(stopStackWithEnv({ rootDir: fixture.root, baseDir: hostDir, stackName, env, noDocker: true }), error);
  assert.equal(existsSync(marker), false);

  const linkedHome = fixture.path('isolated', 'linked-cli');
  await symlink(hostDir, linkedHome, 'junction');
  await assert.rejects(stopLocalDaemon({ ...daemonInput, cliHomeDir: linkedHome }), error);

  // The same retirement path accepts an owned fixture with no daemon to retire.
  const cliHomeDir = fixture.path('isolated', 'cli');
  const missingCli = fixture.path('isolated', 'missing.mjs');
  await assert.rejects(stopLocalDaemon({
    ...daemonInput,
    cliHomeDir,
    env: { ...env, HAPPIER_HOME_DIR: hostDir },
  }), error);
  await stopLocalDaemon({ ...daemonInput, cliBin: missingCli, cliEntrypoint: missingCli, cliHomeDir });
});
