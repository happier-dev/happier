// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import test from 'node:test';

import { createTempFixture } from '../testkit/core/temp_fixture.mjs';

const exec = promisify(execFile);

test('Home deployment commands use the direct server entry without a compiled selection', async (t) => {
  const fixture = await createTempFixture(t);
  const stackName = 'direct-home';
  const storageDir = fixture.path('storage');
  const repoDir = fixture.path('repo');
  const stackDir = fixture.path('storage', stackName);
  await mkdir(stackDir, { recursive: true });
  await mkdir(fixture.path('repo/apps/server/sources'), { recursive: true });
  await mkdir(fixture.path('repo/packages/cli-common'), { recursive: true });
  await writeFile(fixture.path('repo/packages/cli-common/registerSourceRuntime.mjs'), '');
  await writeFile(fixture.path('repo/apps/server/sources/main.light.ts'), `
    console.log(JSON.stringify({ args: process.argv.slice(2), migrations: process.env.RUN_MIGRATIONS,
      dataDir: process.env.HAPPIER_SERVER_LIGHT_DATA_DIR }));
  `);
  const dataDir = fixture.path('home-data');
  await writeFile(fixture.path('storage', stackName, 'env'), [
    'HAPPIER_STACK_RUNTIME_MODE=direct',
    `HAPPIER_STACK_REPO_DIR=${repoDir}`,
    `HAPPIER_SERVER_LIGHT_DATA_DIR=${dataDir}`,
  ].join('\n'));

  const command = new URL('./stack_home_command.mjs', import.meta.url);
  for (const [argv, serverArg] of [
    [['claim-owner', '--account=fixture-account'], '--claim-home-owner=fixture-account'],
    [['print-claim-code'], '--print-home-claim-code'],
  ]) {
    const { stdout } = await exec(process.execPath, [
      '--conditions=happier-source', '--import', new URL('../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href,
      '--input-type=module', '-e',
      `import { runStackHomeCommand } from ${JSON.stringify(command.href)};
       await runStackHomeCommand(${JSON.stringify({ rootDir: fixture.path('repo/apps/stack'), stackName, argv })});`,
    ], { env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: storageDir } });
    assert.deepEqual(JSON.parse(stdout), { args: [serverArg], migrations: 'false', dataDir });
  }
});
