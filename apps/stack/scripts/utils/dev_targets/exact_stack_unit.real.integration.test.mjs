// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildNativeAdmissionFixtureEnv } from '../../testkit/core/native_admission_fixture.mjs';
import { createAdmissionBroker } from '../proc/admission_broker.mjs';
import { requestAdmissionSample, runAdmittedTask } from '../proc/admission_client.mjs';
import { dependencyWriterEnv } from '../proc/dependency_consumption.mjs';
import { withJsonOwnerFileLock } from '../proc/jsonOwnerFileLock.mjs';

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL('../../../bin/hstack-run-stack-unit', import.meta.url));
const dependencyModule = new URL('../proc/dependency_consumption.mjs', import.meta.url).href;
const admissionModule = new URL('../proc/admission_client.mjs', import.meta.url).href;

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
    assert.match(status.cgroup, new RegExp(`/happier-jobs\\.slice/${unit.replaceAll('.', '\\.')}(?:\\n|$)`, 'u'));
    assert.notEqual(status.cgroup, payloadCgroup);
    assert.equal(status.slot, null);
    assert.equal(status.token, null);
  }, { lockPath });
});

test('a detached source reload needed by an admitted exact payload precedes ordinary reloads', {
  skip: process.platform !== 'linux' || process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { root } = await createTempFixture(t, { prefix: 'detached-reload-' });
  const admissionRoot = join(root, 'admission');
  const capacityKiB = 64 * 1024 * 1024;
  let availableMemoryKiB = capacityKiB;
  const broker = createAdmissionBroker({ root: admissionRoot, oldLockPath: join(root, 'legacy.lock'),
    sampleResources: async () => ({ availableMemoryKiB, totalMemoryKiB: capacityKiB }),
    readCpuCapacity: () => 64 });
  await broker.start();
  const env = buildNativeAdmissionFixtureEnv();
  delete env.HAPPIER_SOURCE_RELOAD_QUEUE_FIRST;
  delete env.HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST;
  const ordinaryTree = 'a'.repeat(40);
  const neededTree = 'b'.repeat(40);
  const bundleTree = 'c'.repeat(40);
  const staleTree = 'd'.repeat(40);
  const unavailableTree = 'e'.repeat(40);
  const units = [];
  const run = (tree, unitEnv, className = 'source-reload') => {
    const unit = `happier-detached-reload-test-${randomUUID()}.service`;
    const body = `
      import { runAdmittedTask } from ${JSON.stringify(admissionModule)};
      const { pid } = process;
      await runAdmittedTask({ root: process.argv[1], className: process.argv[3], floorKiB: 4096,
        machine: 'fixture', treeIds: [process.argv[2]] }, async env => {
        if (env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT !== String(pid)) throw new Error('inherited the parent slot');
      });
    `;
    const completion = exec('bash', [launcher, '--quiet', '--pipe', '--wait', '--collect',
      `--unit=${unit}`, '--property=MemoryMax=128M',
      '--', process.execPath, '--input-type=module', '--eval', body, admissionRoot, tree, className], { env: unitEnv });
    completion.catch(() => {});
    units.push({ unit, completion });
    return completion;
  };
  const waitForQueue = async count => {
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const sample = await requestAdmissionSample(admissionRoot, { kind: 'sample', includeQueue: true });
      if (sample.queue.waiting.length === count) return sample;
      await delay(20, undefined, { signal });
    }
  };

  try {
    await runAdmittedTask({ root: admissionRoot, className: 'runtime-build', floorKiB: 4096,
      machine: 'fixture', env: { ...env, HAPPIER_DEV_TARGET_EXECUTION: '1' } }, async parent => {
      availableMemoryKiB = 0;
      const ordinary = run(ordinaryTree, env);
      await waitForQueue(1);
      const needed = run(neededTree, parent);
      await waitForQueue(2);
      const bundle = run(bundleTree, parent, 'source-bundle');
      await waitForQueue(3);
      const stale = run(staleTree, { ...parent, HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: '2' });
      await waitForQueue(4);
      const unavailable = run(unavailableTree, { ...parent, HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: join(root, 'absent') });
      const sample = await waitForQueue(5);
      assert.equal(sample.activeCount, 1, 'the detached reload must wait for independent capacity');
      assert.deepEqual(sample.queue.waiting.filter(row => row.queueFirst).flatMap(row => row.treeIds), [neededTree],
        'only the dependent source reload advances while the parent holds its own grant');
      const reloads = sample.queue.waiting.flatMap(row => row.treeIds).filter(tree => tree !== bundleTree);
      assert.deepEqual(reloads, [neededTree, ordinaryTree, staleTree, unavailableTree]);
      availableMemoryKiB = capacityKiB;
      await Promise.all([needed, ordinary, bundle, stale, unavailable]);
    });
  } finally {
    for (const { unit } of units) await exec('systemctl', ['--user', 'stop', unit]).catch(() => {});
    await Promise.allSettled(units.map(({ completion }) => completion));
    await broker.close();
  }
});
