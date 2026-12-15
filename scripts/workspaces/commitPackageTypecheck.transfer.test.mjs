// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runExactTreeValidation } from './commitPackageTypecheck.mjs';

test('exact source transfers serialize per worker and release before dispatch completes', { timeout: 10_000 }, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-worker-transfer-'));
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const waitKey = 'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED';
  const originalEnv = new Map([homeKey, waitKey].map(key => [key, process.env[key]]));
  process.env[homeKey] = repo;
  // This fixture simulates a controller launching transfers before worker admission.
  delete process.env[waitKey];
  t.after(async () => {
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(repo, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('-c', 'user.name=Worker Transfer Test', '-c', 'user.email=transfer@example.invalid',
    'commit', '--quiet', '--allow-empty', '-m', 'fixture');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const firstPush = Promise.withResolvers();
  const releaseFirstPush = Promise.withResolvers();
  const otherWorkerPush = Promise.withResolvers();
  const secondDispatch = Promise.withResolvers();
  let activeOnNl1 = 0;
  let peakOnNl1 = 0;
  let workerPushes = 0;
  let workerDispatches = 0;
  let otherWorkerOverlapped = false;
  const transport = {
    ssh: alias => ({ alias }),
    listRefs: async () => '',
    push: async ({ alias }) => {
      if (alias === 'windows1-linux') {
        otherWorkerOverlapped = activeOnNl1 > 0;
        otherWorkerPush.resolve();
        return { status: 0 };
      }
      workerPushes += 1;
      activeOnNl1 += 1;
      peakOnNl1 = Math.max(peakOnNl1, activeOnNl1);
      firstPush.resolve();
      await releaseFirstPush.promise;
      activeOnNl1 -= 1;
      return { status: 0 };
    },
    dispatch: async worker => {
      if (worker === 'nl1' && ++workerDispatches === 1) await secondDispatch.promise;
      else if (worker === 'nl1') secondDispatch.resolve();
      return { status: 0 };
    },
  };
  const submit = (worker, state, signal = t.signal) => runExactTreeValidation({
    repo, workers: [worker], transport, request: { green: tree, resourceClass: 'focused-validation' },
    env: { HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, state) }, signal,
  });

  const first = submit('nl1', 'state');
  await firstPush.promise;
  const queued = submit('nl1', 'other-state');
  const controller = new AbortController();
  const cancelled = assert.rejects(submit('nl1', 'cancelled-state', controller.signal), { name: 'AbortError' });
  const independent = submit('windows1-linux', 'state');
  await Promise.race([independent, otherWorkerPush.promise]);
  controller.abort();
  releaseFirstPush.resolve();

  const results = await Promise.all([first, queued, independent]);
  await cancelled;
  for (const result of results) assert.equal(result.status, 0, JSON.stringify(result));
  assert.equal(peakOnNl1, 1, 'same-worker Git pushes must not overlap');
  assert.equal(workerPushes, 2, 'cancelled waiters must not start a Git push');
  assert.equal(workerDispatches, 2);
  assert.equal(otherWorkerOverlapped, true);
});
