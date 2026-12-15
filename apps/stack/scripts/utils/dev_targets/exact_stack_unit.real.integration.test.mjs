import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { dependencyWriterEnv } from '../proc/dependency_consumption.mjs';
import { withJsonOwnerFileLock } from '../proc/jsonOwnerFileLock.mjs';

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL('../../../bin/hstack-run-stack-unit', import.meta.url));
const dependencyModule = new URL('../proc/dependency_consumption.mjs', import.meta.url).href;

test('a separate Stack unit consumes an exact payload’s locked dependencies and receives independent admission', {
  skip: process.platform !== 'linux' || process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { root } = await createTempFixture(t, { prefix: 'exact-stack-unit-' });
  const lockPath = join(root, '.project', 'tmp', 'dependency-install.lock');
  const payloadCgroup = await readFile('/proc/self/cgroup', 'utf8');
  const consume = `
    import { readFile } from 'node:fs/promises';
    import { withDependencyReadLock } from ${JSON.stringify(dependencyModule)};

    try {
      // The exact payload waits for readiness while it holds this writer.
      // Report the busy boundary instead of leaving a cyclic fixture running.
      await withDependencyReadLock({ lockPath: process.argv[1], env: process.env, wait: false }, async () => {
        process.stdout.write(JSON.stringify({
          cgroup: await readFile('/proc/self/cgroup', 'utf8'),
          slot: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT ?? null,
          token: process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN ?? null,
        }));
      });
    } catch (error) {
      console.log(JSON.stringify({ dependencyFailure: error.code }));
    }
  `;

  await withJsonOwnerFileLock(async ({ owner }) => {
    const env = dependencyWriterEnv(lockPath, owner, {
      ...process.env,
      HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: 'parent-slot',
      HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN: 'parent-token',
    });
    const unit = `happier-exact-stack-test-${randomUUID()}.service`;
    const { stdout } = await exec('bash', [launcher, '--quiet', '--pipe', '--wait', '--collect',
      `--unit=${unit}`, '--property=MemoryMax=128M',
      '--', process.execPath, '--input-type=module', '--eval', consume, lockPath], { env });
    const status = JSON.parse(stdout);
    assert.equal(status.dependencyFailure, undefined, 'the Stack unit must not wait on its exact payload’s dependency writer');
    assert.match(status.cgroup, new RegExp(`/${unit.replaceAll('.', '\\.')}(?:\\n|$)`, 'u'));
    assert.notEqual(status.cgroup, payloadCgroup);
    assert.equal(status.slot, null);
    assert.equal(status.token, null);
  }, { lockPath });
});
