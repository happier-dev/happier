// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, utimes } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

const sourceRuntime = fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
const maintenance = fileURLToPath(new URL('./run_worker_maintenance.mjs', import.meta.url));

test('scheduled maintenance applies tool-cache retention even when disk maintenance fails', async t => {
  const { root, path } = await createTempFixture(t);
  const expiredResult = path('cache', 'commit-typecheck', 'worker', 'results', 'expired');
  await mkdir(expiredResult, { recursive: true });
  const expired = new Date(Date.now() - 49 * 60 * 60 * 1000);
  await utimes(expiredResult, expired, expired);

  const result = spawnSync(process.execPath, ['--conditions=happier-source', '--import', sourceRuntime, maintenance], {
    cwd: root,
    env: { ...process.env, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_STACK_CANONICAL_HOME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: path('stacks'), HAPPIER_HOME_DIR: path('cli'), TMPDIR: root },
    encoding: 'utf8',
  });

  assert.equal(result.status, 76, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).typechecks.removed, [expiredResult]);
  await assert.rejects(lstat(expiredResult), { code: 'ENOENT' });
});
