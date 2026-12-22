import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_WORKSPACE_BUNDLE_LOCK_TIMEOUT_MS,
  WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE,
  WORKSPACE_BUNDLE_LOCK_TIMEOUT_ERROR_CODE,
  createWorkspaceBundleLockPriorityScope,
  observeWorkspaceBundleLockPriority,
  withWorkspaceBundleLock,
  withWorkspaceBundleLockSync,
} from './workspaceBundleLock.mjs';
import { withOptionalCliSharedDepsBuildLock } from '../../apps/cli/scripts/optionalWorkspaceBundleLock.mjs';
import { withPatchedProcessEnv } from '../../apps/stack/scripts/testkit/core/env_scope.mjs';
import { createWorkspaceBuildResourceObservation } from '../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs';

for (const mode of ['async', 'sync']) {
  test(`${mode} workspace bundle lock retains the producer refusal when its capture disappears`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-lock-capture-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const capture = join(root, 'captured-tree');
    const moved = join(root, 'removed-tree');
    const lockPath = join(capture, '.project', 'tmp', 'publication.lock');
    const withLock = mode === 'async' ? withWorkspaceBundleLock : withWorkspaceBundleLockSync;
    const verifyRefusal = (run, check) => mode === 'async' ? assert.rejects(run, check) : assert.throws(run, check);
    const reported = t.mock.method(console, 'error', () => {});
    const rendererRefusal = Object.assign(new Error('Action renderer refused its exact input'), { code: 'ERENDERERREFUSAL' });

    await verifyRefusal(() => withLock(() => {
      renameSync(capture, moved);
      throw rendererRefusal;
    }, { lockPath }), error => error === rendererRefusal);
    assert.match(reported.mock.calls.flatMap(call => call.arguments).join(' '), /ENOENT/u);

    // Without an earlier refusal, an unavailable capture must still fail.
    const otherCapture = join(root, 'second-capture');
    const otherLock = join(otherCapture, '.project', 'tmp', 'publication.lock');
    await verifyRefusal(() => withLock(() => renameSync(otherCapture, join(root, 'second-removed')),
      { lockPath: otherLock }), { code: 'ENOENT' });
  });
}

test('waiting workspace bundle lock retains cancellation when its capture disappears', async t => {
  const root = mkdtempSync(join(tmpdir(), 'happier-workspace-lock-waiter-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const capture = join(root, 'captured-tree');
  const lockPath = join(capture, '.project', 'tmp', 'publication.lock');
  const stop = new AbortController();
  const cancelled = new Error('Exact workspace publication stopped');
  const reported = t.mock.method(console, 'error', () => {});
  let waiterError;

  await assert.rejects(() => withWorkspaceBundleLock(async () => {
    await withWorkspaceBundleLock(() => assert.fail('The waiting publisher acquired the lock'), {
      lockPath,
      signal: stop.signal,
      onWait() {
        try {
          renameSync(capture, join(root, 'removed-tree'));
        } catch (error) {
          stop.abort(error);
          return;
        }
        stop.abort(cancelled);
      },
    }).catch(error => { waiterError = error; });
  }, { lockPath }), { code: 'ENOENT' });

  assert.equal(waiterError, cancelled);
  assert.match(reported.mock.calls.flatMap(call => call.arguments).join(' '), /ENOENT/u);
});

for (const mode of ['async', 'sync']) for (const ownerKind of ['lock', 'priority-claim']) {
  test(`workspace bundle ${mode} retires ${ownerKind} history without growing quarantine names`, () => {
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const root = fs.mkdtempSync(join(tmpdir(), 'workspace-reclaim-name-'));
const lockPath = join(root, 'publication.lock');
const ownerPath = lockPath + ${JSON.stringify(ownerKind === 'priority-claim' ? '.priority-claim' : '')};
const nativeRename = fs.renameSync;
fs.renameSync = (from, to) => {
  assert.equal((String(to).match(/\\.reclaim-/g) ?? []).length, 1,
    'retiring retained history must not append another quarantine suffix');
  return nativeRename(from, to);
};
syncBuiltinESMExports();
try {
  const owner = await import(${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)});
  for (let cleanup = 0; cleanup < 2; cleanup++) {
    // Include legacy nested history: retiring it must return to the base name.
    fs.writeFileSync(ownerPath + '.reclaim-history'.repeat(cleanup + 1), JSON.stringify({
      pid: 2147483000, createdAtMs: 1, updatedAtMs: 1,
    }));
    const result = ${mode === 'async' ? 'await owner.withWorkspaceBundleLock' : 'owner.withWorkspaceBundleLockSync'}(({ assertOwned }) => {
      assertOwned(); return 'published';
    }, { lockPath, wait: false });
    assert.equal(result, 'published');
    assert.deepEqual(fs.readdirSync(root), []);
  }
} finally {
  fs.renameSync = nativeRename;
  fs.rmSync(root, { recursive: true, force: true });
}
`;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  });
}

for (const mode of ['async', 'sync']) {
  test(`${mode} joint priority yields free resources while blocked and retains its age when ready`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'workspace-priority-convoy-'));
    const first = join(root, 'first.lock');
    const second = join(root, 'second.lock');
    const acquire = mode === 'async' ? withWorkspaceBundleLock : withWorkspaceBundleLockSync;
    let now = Date.now();
    t.mock.method(Date, 'now', () => ++now);
    let joint;
    let blockedSnapshot;
    const contenders = [];
    const options = lockPath => {
      const priorityScope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
      contenders.push(priorityScope);
      return { lockPath, wait: false, priorityScope };
    };
    const expectPriority = attempt => mode === 'async'
      ? assert.rejects(attempt, { code: 'EWORKSPACEBUNDLELOCKBUSY' })
      : assert.throws(attempt, { code: 'EWORKSPACEBUNDLELOCKBUSY' });
    try {
      // The holder is a different operation even though this controlled fixture
      // runs in one process. Only the clock is mocked; all leases are real.
      await withWorkspaceBundleLock(async () => {
        joint = createWorkspaceBundleLockPriorityScope({ resources: [{ path: first }, { path: second }] });
        joint.activate();
        blockedSnapshot = observeWorkspaceBundleLockPriority(second);
        assert.equal(await acquire(() => 'newer completed before first released', options(second)),
          'newer completed before first released');
      }, { lockPath: first, wait: false });

      assert.notEqual(observeWorkspaceBundleLockPriority(second), blockedSnapshot,
        'the existing observation must expose the sibling release that restores eligibility');
      // A stream of newer arrivals cannot erase the joint scope's original age.
      for (let arrival = 0; arrival < 3; arrival++) {
        await expectPriority(() => acquire(() => assert.fail('newer arrival passed a ready joint scope'), options(second)));
      }
      const runJoint = () => acquire(() => 'joint admitted', { lockPath: second, wait: false, priorityScope: joint });
      if (mode === 'async') {
        assert.equal(await acquire(async () => {
          await expectPriority(() => acquire(() => assert.fail('newer arrival passed a partially acquired joint scope'), options(second)));
          return runJoint();
        }, { lockPath: first, wait: false, priorityScope: joint }), 'joint admitted');
      } else {
        assert.equal(acquire(() => {
          assert.throws(() => acquire(() => assert.fail('newer arrival passed a partially acquired joint scope'), options(second)),
            { code: 'EWORKSPACEBUNDLELOCKBUSY' });
          return runJoint();
        }, { lockPath: first, wait: false, priorityScope: joint }), 'joint admitted');
      }
    } finally {
      for (const contender of contenders) contender.dispose();
      joint?.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const mode of ['async', 'sync']) for (const blocker of ['priority scope', 'priority claim']) {
  test(`workspace bundle ${mode} busy diagnostic identifies the ${blocker} with no base lease`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'workspace-busy-owner-'));
    const lockPath = join(root, 'publication.lock');
    let now = Date.now();
    t.mock.method(Date, 'now', () => now++);
    const predecessor = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    const contender = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    try {
      if (blocker === 'priority scope') predecessor.activate();
      else {
        let owner;
        withWorkspaceBundleLockSync(() => { owner = readFileSync(lockPath, 'utf8'); }, { lockPath });
        writeFileSync(`${lockPath}.priority-claim`, owner);
      }
      assert.equal(existsSync(lockPath), false);
      const options = { lockPath, wait: false, priorityScope: contender };
      const checkError = error => {
        assert.equal(error.code, WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE);
        assert.ok(error.message.includes(`pid=${process.pid}`), 'busy diagnostic must name the actual priority blocker');
        return true;
      };
      const publish = () => assert.fail('a live priority blocker must prevent publication');
      if (mode === 'async') await assert.rejects(withWorkspaceBundleLock(publish, options), checkError);
      else assert.throws(() => withWorkspaceBundleLockSync(publish, options), checkError);
    } finally {
      contender.dispose();
      predecessor.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('workspace admission observes a same-host owner dying with a fresh heartbeat and unchanged lock bytes', {
  timeout: 10_000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-dead-holder-observation-'));
  const lockPath = join(root, 'publication.lock');
  const source = `import {withWorkspaceBundleLock} from ${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)};
    await withWorkspaceBundleLock(async () => {
      process.stdin.once('data', () => process.exit(0));
      process.stdout.write('held');
      await new Promise(() => {});
    }, {lockPath: process.argv[1], startWorkspaceLockHeartbeatImpl: () => null});`;
  const owner = spawn(process.execPath, ['--input-type=module', '-e', source, lockPath], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(owner, 'close');
  try {
    await once(owner.stdout, 'data');
    const observation = createWorkspaceBuildResourceObservation({ locks: [{ path: lockPath }] });
    const liveSnapshot = observation.readSnapshot();
    const ownerValue = JSON.parse(readFileSync(lockPath, 'utf8'));
    writeFileSync(lockPath, JSON.stringify({ ...ownerValue, updatedAtMs: Date.now() + 1 }));
    assert.equal(observation.readSnapshot(), liveSnapshot, 'heartbeat writes do not retry admission');
    const rawBeforeDeath = readFileSync(lockPath, 'utf8');
    owner.stdin.end('exit');
    assert.equal((await exited)[0], 0);
    assert.equal(readFileSync(lockPath, 'utf8'), rawBeforeDeath, 'death leaves the fresh lease untouched');
    const deadSnapshot = observation.readSnapshot();
    assert.equal(await withWorkspaceBundleLock(() => 'reclaimed', { lockPath, wait: false }), 'reclaimed');
    assert.notEqual(deadSnapshot, liveSnapshot, 'the admission observer must expose canonical dead-owner reclamation');
  } finally {
    if (owner.exitCode === null) owner.stdin.end('exit');
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

// These temporary-lock fixtures exercise standalone contention. The routed
// runner's charged-payload restriction belongs to its real workspace leases,
// not these independent owners; joint admission is covered by its native suite.
withPatchedProcessEnv(test, { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: undefined });

test('an explicit unlimited async bootstrap wait preserves live legacy owners without hot polling', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-bootstrap-unlimited-'));
  const lockPath = join(root, 'bootstrap.lock');
  let nowMs = Date.now();
  t.mock.method(Date, 'now', () => nowMs);
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, createdAt: nowMs }));
  const waits = [];
  try {
    const result = await withWorkspaceBundleLock(() => 'admitted', {
      lockPath, timeoutMs: null, staleAfterMs: 300_000,
      // Clock and filesystem-change waiting are system boundaries; admission stays real.
      waitForLockChangeImpl: async ({ maxWaitMs }) => {
        waits.push(maxWaitMs);
        assert.ok(maxWaitMs > 1, 'an unlimited wait retains the directory-watch catch-up cadence');
        nowMs += DEFAULT_WORKSPACE_BUNDLE_LOCK_TIMEOUT_MS + 1;
        if (waits.length === 2) rmSync(lockPath);
      },
    });
    assert.equal(result, 'admitted');
    assert.equal(waits.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI publication adapter reenters the exact inherited joint lease supplied by its environment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-cli-joint-lease-'));
  const lockPath = join(root, 'publication.lock');
  try {
    for (const lockModulePath of [fileURLToPath(new URL('./workspaceBundleLock.mjs', import.meta.url)), join(root, 'absent.mjs')]) {
      let release, acquired, heldLockValue, waited = false;
      const ready = new Promise(resolveReady => { acquired = resolveReady; });
      const holder = withWorkspaceBundleLock(async context => {
        heldLockValue = context.heldLockValue;
        acquired();
        await new Promise(resolveRelease => { release = resolveRelease; });
        context.assertOwned();
      }, { lockPath });
      await ready;
      try {
        assert.equal(await withOptionalCliSharedDepsBuildLock(() => 'reused', {
          repoRoot: root, lockPath, lockModulePath,
          env: { ...process.env, HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: '',
            HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES: JSON.stringify([heldLockValue]) },
          onWait() { waited = true; release(); },
        }), 'reused');
        assert.equal(waited, false, 'adapter must reenter rather than wait for its own authenticated lease');
      } finally { release(); await holder; }
    }
    assert.equal(existsSync(lockPath), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a contended publication reuses its directory watch across fallback wakes and closes it on admission or cancellation', () => {
  for (const outcome of ['admission', 'cancellation']) {
    // Instrument only the native filesystem boundary in an isolated process.
    const script = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      const nativeWatch = fs.watch;
      let opened = 0, closed = 0;
      fs.watch = (...args) => {
        opened++;
        const watcher = nativeWatch(...args);
        const close = watcher.close.bind(watcher);
        watcher.close = () => { closed++; return close(); };
        return watcher;
      };
      syncBuiltinESMExports();
      const { withWorkspaceBundleLock } = await import(${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)});
      const root = fs.mkdtempSync(join(tmpdir(), 'workspace-watch-lifecycle-'));
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const lockPath = join(root, 'publication.lock');
      const holder = withWorkspaceBundleLock(() => gate, { lockPath });
      const controller = new AbortController();
      let wakes = 0;
      try {
        await withWorkspaceBundleLock(() => 'admitted', {
          lockPath, watchFallbackMs: 10, signal: controller.signal,
          onWait() {
            if (++wakes === 4) {
              if (${JSON.stringify(outcome)} === 'cancellation') controller.abort(new Error('canceled'));
              else release();
            }
          },
        });
        if (${JSON.stringify(outcome)} === 'cancellation') throw new Error('cancellation was ignored');
      } catch (error) {
        if (${JSON.stringify(outcome)} !== 'cancellation' || error.message !== 'canceled') throw error;
      } finally {
        release(); await holder; fs.rmSync(root, { recursive: true, force: true });
      }
      console.log(JSON.stringify({ opened, closed, wakes }));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const evidence = JSON.parse(result.stdout.trim());
    assert.ok(evidence.wakes >= 4);
    assert.equal(evidence.opened, 1, `${outcome}: fallback wakes must not re-register FSEvents clients`);
    assert.equal(evidence.closed, 1, `${outcome}: the wait must release its native watch`);
  }
});

for (const mode of ['async', 'sync']) {
  for (const phase of ['revalidation', 'restoration']) {
    test(`workspace bundle ${mode} preserves the live claimant when duplicate history disappears during ${phase}`, () => {
      const script = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { join } from 'node:path';
      import { tmpdir } from 'node:os';
      const root = fs.mkdtempSync(join(tmpdir(), 'workspace-duplicate-history-race-'));
      const lockPath = join(root, 'publication.lock');
      const claimPath = lockPath + '.priority-claim';
      const retiredPath = claimPath + '.reclaim-a';
      const livePath = claimPath + '.reclaim-b';
      const raw = JSON.stringify({
        pid: 42, token: 'live-claimant', processInstanceFingerprint: 'live-instance',
        createdAtMs: Date.now(), updatedAtMs: Date.now(),
      });
      fs.writeFileSync(retiredPath, raw);
      fs.writeFileSync(livePath, raw);
      const nativeRead = fs.readFileSync;
      const nativeLink = fs.linkSync;
      let reads = 0;
      fs.readFileSync = (path, ...args) => {
        if (path === retiredPath && ++reads === 3 && ${JSON.stringify(phase)} === 'revalidation') fs.unlinkSync(retiredPath);
        return nativeRead(path, ...args);
      };
      fs.linkSync = (from, to) => {
        if (from === retiredPath && ${JSON.stringify(phase)} === 'restoration') fs.unlinkSync(retiredPath);
        return nativeLink(from, to);
      };
      syncBuiltinESMExports();
      const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)});
      let observedRaw = null;
      try {
        const result = ${mode === 'async' ? 'await withWorkspaceBundleLock' : 'withWorkspaceBundleLockSync'}(({ assertOwned }) => {
          assertOwned(); return 'published';
        }, {
          lockPath, pollIntervalMs: 1,
          onWait() { observedRaw = nativeRead(claimPath, 'utf8'); fs.unlinkSync(claimPath); },
        });
        assert.equal(result, 'published');
        assert.equal(reads, 3);
        assert.equal(observedRaw, raw, 'the remaining live claimant must be restored and waited on');
        assert.deepEqual(fs.readdirSync(root), []);
      } finally {
        fs.readFileSync = nativeRead;
        fs.linkSync = nativeLink;
        fs.rmSync(root, { recursive: true, force: true });
      }
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    });
  }

  for (const ownerKind of ['lock', 'priority-claim']) {
    for (const successor of [false, true]) {
      test(`workspace bundle ${mode} reobserves ${ownerKind} recovery when history ${successor ? 'moves to a successor' : 'is retired'}`, () => {
        const script = `
          import assert from 'node:assert/strict';
          import fs from 'node:fs';
          import { syncBuiltinESMExports } from 'node:module';
          import { join } from 'node:path';
          import { tmpdir } from 'node:os';
          const root = fs.mkdtempSync(join(tmpdir(), 'workspace-history-recovery-race-'));
          const lockPath = join(root, 'publication.lock');
          const ownerPath = lockPath + ${JSON.stringify(ownerKind === 'priority-claim' ? '.priority-claim' : '')};
          const retainedPath = ownerPath + '.reclaim-race';
          const retainedRaw = JSON.stringify({
            pid: 42, token: 'retained-owner', processInstanceFingerprint: 'retained-instance',
            createdAtMs: Date.now(), updatedAtMs: Date.now(),
          });
          const successorRaw = JSON.stringify({
            pid: 42, token: 'successor-owner', processInstanceFingerprint: 'successor-instance',
            createdAtMs: Date.now(), updatedAtMs: Date.now(),
          });
          fs.writeFileSync(retainedPath, retainedRaw);
          const nativeLink = fs.linkSync;
          let raced = false;
          fs.linkSync = (from, to) => {
            if (from === retainedPath && !raced) {
              raced = true;
              // Another admitted filesystem actor retires/restores the snapshot
              // after classification but before this contender restores it.
              if (${successor}) {
                fs.renameSync(retainedPath, ownerPath);
                fs.writeFileSync(ownerPath, successorRaw);
              } else fs.unlinkSync(retainedPath);
            }
            return nativeLink(from, to);
          };
          syncBuiltinESMExports();
          const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)});
          let observedSuccessorRaw = null;
          try {
            const options = {
              lockPath, pollIntervalMs: 1,
              onWait() {
                observedSuccessorRaw = fs.readFileSync(ownerPath, 'utf8');
                fs.unlinkSync(ownerPath);
              },
            };
            const result = ${mode === 'async' ? 'await withWorkspaceBundleLock' : 'withWorkspaceBundleLockSync'}(({ assertOwned }) => {
              assertOwned(); return 'published';
            }, options);
            assert.equal(result, 'published');
            assert.equal(raced, true);
            assert.equal(observedSuccessorRaw, ${successor ? 'successorRaw' : 'null'});
            assert.deepEqual(fs.readdirSync(root), []);
          } finally {
            fs.linkSync = nativeLink;
            fs.rmSync(root, { recursive: true, force: true });
          }
        `;
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
      });
    }
  }

  for (const race of ['removed', 'successor', 'restored-by-reaper', 'restored-by-reaper-with-successor']) {
    test(`workspace bundle ${mode} publishes when acquired claim cleanup is ${race}`, () => {
      // Schedule another filesystem actor at the native rename/read boundary; admission stays real.
      const script = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        import { join } from 'node:path';
        import { tmpdir } from 'node:os';
        const root = fs.mkdtempSync(join(tmpdir(), 'workspace-claim-cleanup-race-'));
        const lockPath = join(root, 'publication.lock');
        const claimPath = lockPath + '.priority-claim';
        const successorRaw = JSON.stringify({
          pid: process.pid, token: 'successor', processInstanceFingerprint: 'successor-instance',
          createdAtMs: Date.now(), updatedAtMs: Date.now(),
        });
        const nativeRename = fs.renameSync;
        const nativeRead = fs.readFileSync;
        let raced = false;
        fs.renameSync = (from, to) => {
          if (from === claimPath && !raced && !${JSON.stringify(race)}.startsWith('restored-by-reaper')) {
            raced = true;
            fs.unlinkSync(claimPath);
            if (${JSON.stringify(race)} === 'successor') fs.writeFileSync(claimPath, successorRaw);
          }
          return nativeRename(from, to);
        };
        fs.readFileSync = (path, ...args) => {
          if (String(path).startsWith(claimPath + '.reclaim-') && !raced) {
            raced = true;
            // A reaper restores the quarantined claimant before this cleanup reads its snapshot.
            nativeRename(path, claimPath);
          }
          return nativeRead(path, ...args);
        };
        syncBuiltinESMExports();
        const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)});
        fs.writeFileSync(lockPath, JSON.stringify({ pid: 42, token: 'holder', createdAtMs: Date.now(), updatedAtMs: Date.now() }));
        try {
          const publish = ({ waited, assertOwned }) => {
            assert.equal(waited, true);
            assertOwned();
            if (${JSON.stringify(race)} === 'restored-by-reaper-with-successor') {
              // Cleanup may already have retired the restored own claim;
              // the successor must survive either publication-time state.
              fs.rmSync(claimPath, { force: true });
              fs.writeFileSync(claimPath, successorRaw);
            }
            return 'published';
          };
          const options = {
            lockPath, pollIntervalMs: 1, isRunningPidImpl: () => true,
            onWait() { if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath); },
          };
          const result = ${mode === 'async' ? 'await withWorkspaceBundleLock' : 'withWorkspaceBundleLockSync'}(publish, options);
          assert.equal(result, 'published');
          assert.equal(raced, true);
          assert.equal(fs.existsSync(lockPath), false);
          if (${JSON.stringify(race)}.includes('successor')) assert.equal(nativeRead(claimPath, 'utf8'), successorRaw);
          else assert.equal(fs.existsSync(claimPath), false, 'release must retire a restored own claim');
          assert.equal(fs.readdirSync(root).some(name => name.includes('.reclaim-')), false);
        } finally {
          fs.renameSync = nativeRename;
          fs.readFileSync = nativeRead;
          fs.rmSync(root, { recursive: true, force: true });
        }
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    });
  }

  test(`workspace bundle ${mode} preserves the filesystem failure when acquired claim cleanup cannot rename`, () => {
    // Rename permissions are an OS boundary; exercise real contention and cleanup beneath it.
    const script = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { join } from 'node:path';
      import { tmpdir } from 'node:os';
      const root = fs.mkdtempSync(join(tmpdir(), 'workspace-claim-cleanup-error-'));
      const lockPath = join(root, 'publication.lock');
      const claimPath = lockPath + '.priority-claim';
      const denied = Object.assign(new Error('rename denied'), { code: 'EACCES', path: claimPath });
      const nativeRename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (from === claimPath) throw denied;
        return nativeRename(from, to);
      };
      syncBuiltinESMExports();
      const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)});
      fs.writeFileSync(lockPath, JSON.stringify({ pid: 42, token: 'holder', createdAtMs: Date.now(), updatedAtMs: Date.now() }));
      let published = false;
      const options = {
        lockPath, isRunningPidImpl: () => true,
        onWait() { if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath); },
      };
      try {
        const publish = () => { published = true; };
        const run = () => ${mode === 'async' ? 'withWorkspaceBundleLock' : 'withWorkspaceBundleLockSync'}(publish, options);
        ${mode === 'async' ? 'await assert.rejects(run, error => error === denied);' : 'assert.throws(run, error => error === denied);'}
        assert.equal(published, false);
        assert.equal(fs.existsSync(claimPath), true, 'failed cleanup must preserve the claimed file');
        assert.equal(fs.existsSync(lockPath), false, 'cleanup failure must still release the acquired lock');
      } finally {
        fs.renameSync = nativeRename;
        fs.rmSync(root, { recursive: true, force: true });
      }
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  });
}

test('workspace publishers get a default contention budget sized for concurrent source-dev builds', () => {
  assert.ok(DEFAULT_WORKSPACE_BUNDLE_LOCK_TIMEOUT_MS >= 30 * 60_000);
});

for (const mode of ['async', 'sync']) {
  test(`workspace bundle ${mode} restores a live retained priority claimant before admission`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'workspace-live-priority-history-'));
    const lockPath = join(root, 'publication.lock');
    const claimPath = `${lockPath}.priority-claim`;
    const retainedPath = `${claimPath}.reclaim-race`;
    const raw = JSON.stringify({
      pid: 42, token: 'live-claimant', processInstanceFingerprint: 'live-instance',
      createdAtMs: Date.now(), updatedAtMs: Date.now(),
    });
    writeFileSync(retainedPath, raw);
    let waited = false;
    try {
      const options = {
        lockPath,
        onWait: () => {
          assert.equal(readFileSync(claimPath, 'utf8'), raw);
          assert.equal(existsSync(retainedPath), false);
          waited = true;
          // Model the external claimant's release at the real filesystem boundary.
          rmSync(claimPath);
        },
      };
      const callback = () => {
        assert.equal(waited, true, 'a retained live claimant must not be bypassed');
        return 'published';
      };
      assert.equal(mode === 'async'
        ? await withWorkspaceBundleLock(callback, options)
        : withWorkspaceBundleLockSync(callback, options), 'published');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`workspace bundle ${mode} releases its own retained claim without deleting another live claimant`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'workspace-owned-priority-history-'));
    const lockPath = join(root, 'publication.lock');
    const ownHistoryPath = `${lockPath}.priority-claim.reclaim-own`;
    const otherHistoryPath = `${lockPath}.priority-claim.reclaim-other`;
    const otherRaw = JSON.stringify({
      pid: 42, token: 'live-claimant', processInstanceFingerprint: 'live-instance',
      createdAtMs: Date.now(), updatedAtMs: Date.now(),
    });
    try {
      const callback = () => {
        writeFileSync(ownHistoryPath, readFileSync(lockPath));
        writeFileSync(otherHistoryPath, otherRaw);
      };
      if (mode === 'async') await withWorkspaceBundleLock(callback, { lockPath });
      else withWorkspaceBundleLockSync(callback, { lockPath });
      assert.equal(existsSync(ownHistoryPath), false);
      assert.equal(readFileSync(otherHistoryPath, 'utf8'), otherRaw);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const phase of ['admission', 'release']) {
    test(`workspace bundle ${mode} retires dead priority claim history at ${phase}`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'workspace-priority-history-'));
      const lockPath = join(root, 'publication.lock');
      const retainedPath = `${lockPath}.priority-claim.reclaim-old`;
      const seedHistory = () => writeFileSync(retainedPath, JSON.stringify({
        pid: 42, token: 'dead-claimant', processInstanceFingerprint: 'dead-instance',
        processMachineId: 'history-test',
        createdAtMs: Date.now(), updatedAtMs: Date.now(),
      }));
      try {
        if (phase === 'admission') seedHistory();
        const callback = () => {
          if (phase === 'release') seedHistory();
          else assert.equal(existsSync(retainedPath), false);
          return 'published';
        };
        const options = {
          lockPath,
          // Process liveness is an OS boundary; retained-claim recovery remains real.
          isRunningPidImpl: (pid) => pid === process.pid,
          readProcessHostIdentityImpl: () => ({ machineId: 'history-test', pidNamespaced: false }),
        };
        const result = mode === 'async'
          ? await withWorkspaceBundleLock(callback, options)
          : withWorkspaceBundleLockSync(callback, options);
        assert.equal(result, 'published');
        assert.equal(existsSync(retainedPath), false);
        assert.deepEqual(readdirSync(root), []);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}

for (const mode of ['async', 'sync']) {
  for (const waitingOn of ['lock', 'priority-claim']) {
    test(`workspace bundle ${mode} waits outlive the elapsed budget while ${waitingOn} owners heartbeat`, async (t) => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-healthy-wait-'));
      try {
        const lockPath = join(tempRoot, 'workspace-bundling.lock');
        const ownerPath = waitingOn === 'lock' ? lockPath : `${lockPath}.priority-claim`;
        let nowMs = Date.now();
        t.mock.method(Date, 'now', () => nowMs);
        const writeOwner = (token) => writeFileSync(ownerPath, JSON.stringify({
          pid: process.pid,
          token,
          processInstanceFingerprint: 'healthy-process',
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        }));
        writeOwner('first-owner');
        let observations = 0;
        let finalWaitedMs = 0;
        const watchWaits = [];
        const options = {
          lockPath,
          pollIntervalMs: 1,
          isRunningPidImpl: () => true,
          readProcessInstanceFingerprintSyncImpl: () => 'healthy-process',
          // Clock and directory-watch waiting are system boundaries; lock admission stays real.
          waitForLockChangeImpl: async ({ maxWaitMs }) => {
            watchWaits.push(maxWaitMs);
            if (observations < 3) {
              nowMs += DEFAULT_WORKSPACE_BUNDLE_LOCK_TIMEOUT_MS + 1;
              writeOwner(`owner-${observations}`);
            }
          },
          onWait: ({ waitedMs }) => {
            observations += 1;
            if (observations === 3) {
              finalWaitedMs = waitedMs;
              rmSync(ownerPath);
            } else if (mode === 'sync') {
              nowMs += DEFAULT_WORKSPACE_BUNDLE_LOCK_TIMEOUT_MS + 1;
              writeOwner(`owner-${observations}`);
            }
          },
        };
        const callback = ({ waited }) => {
          assert.equal(waited, true);
          return 'acquired-after-healthy-owners';
        };
        const result = mode === 'async'
          ? await withWorkspaceBundleLock(callback, options)
          : withWorkspaceBundleLockSync(callback, options);
        assert.equal(result, 'acquired-after-healthy-owners');
        assert.equal(observations, 3);
        assert.ok(finalWaitedMs > 2 * DEFAULT_WORKSPACE_BUNDLE_LOCK_TIMEOUT_MS);
        if (mode === 'async') assert.ok(watchWaits.every((waitMs) => waitMs > 1));
        assert.equal(existsSync(lockPath), false);
        assert.equal(existsSync(`${lockPath}.priority-claim`), false);
      } finally {
        rmSync(tempRoot, { recursive: true, force: true });
      }
    });
  }
}

for (const mode of ['async', 'sync']) {
  for (const releaseObservation of ['absent', 'mid-write', 'unreadable', 'priority-claim']) {
    test(`workspace bundle ${mode} acquires after an over-budget ${releaseObservation} handover`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'workspace-lock-handover-'));
      const lockPath = join(root, 'publication.lock');
      const releasePath = join(root, 'release');
      const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
      let child;
      let completion;
      let output = '';
      try {
        await withWorkspaceBundleLock(async () => {
          if (releaseObservation === 'priority-claim') {
            // An authenticated claimant holds admission ahead of this contender.
            writeFileSync(`${lockPath}.priority-claim`, readFileSync(lockPath));
          }
          // Real owner and contender processes use the canonical lock. Intercept only the
          // filesystem observation to place release between EEXIST and the owner read.
          const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const lockPath = ${JSON.stringify(lockPath)};
const releasePath = ${JSON.stringify(releasePath)};
const partialPath = lockPath + '.partial-observed';
const observation = ${JSON.stringify(releaseObservation)};
const originalOpen = fs.openSync;
const originalRead = fs.readFileSync;
let pastBudget = false;
let injected = false;
let released = false;
function releaseOwner() {
  fs.writeFileSync(releasePath, 'release');
  const deadline = Date.now() + 10_000;
  while (fs.existsSync(lockPath)) {
    if (Date.now() > deadline) throw new Error('owner did not release');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  }
  released = true;
}
fs.openSync = function(path, flags, ...args) {
  try { return originalOpen.call(this, path, flags, ...args); }
  catch (error) {
    if (String(path) === lockPath && flags === 'wx' && error.code === 'EEXIST' && pastBudget && !injected) {
      injected = true;
      if (observation === 'absent') releaseOwner();
    }
    throw error;
  }
};
fs.readFileSync = function(path, ...args) {
  if (String(path) === lockPath + '.priority-claim' && observation === 'priority-claim' && released) {
    const raw = originalRead.call(this, path, ...args);
    fs.unlinkSync(path);
    return raw;
  }
  if (String(path) === lockPath && observation === 'priority-claim' && pastBudget && !injected) injected = true;
  if (String(path) === lockPath && injected && !released) {
    releaseOwner();
    if (observation === 'mid-write') {
      fs.writeFileSync(lockPath, '{"pid":');
      fs.writeFileSync(partialPath, 'partial');
      return originalRead.call(this, path, ...args);
    }
    if (observation === 'priority-claim') return '{"pid":';
    const error = new Error('transient owner read failure');
    error.code = 'EIO';
    throw error;
  }
  return originalRead.call(this, path, ...args);
};
syncBuiltinESMExports();
const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(moduleUrl)});
const options = {
  lockPath, timeoutMs: 30, staleAfterMs: 5_000, pollIntervalMs: 5,
  onWait: ({ waitedMs }) => { if (waitedMs > 30) pastBudget = true; },
};
const callback = ({ waited, assertOwned }) => { assertOwned(); assert.equal(waited, true); return 'acquired'; };
const result = ${JSON.stringify(mode)} === 'async'
  ? await withWorkspaceBundleLock(callback, options)
  : withWorkspaceBundleLockSync(callback, options);
assert.equal(injected, true);
assert.equal(released, true);
assert.equal(result, 'acquired');
assert.equal(fs.existsSync(lockPath), false);
assert.equal(fs.existsSync(lockPath + '.priority-claim'), false);
`;
          child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          child.stdout.on('data', (chunk) => { output += chunk; });
          child.stderr.on('data', (chunk) => { output += chunk; });
          completion = new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('exit', resolve);
          });
          await waitForCondition(() => existsSync(releasePath), 'over-budget contender requests release');
        }, { lockPath, staleAfterMs: 5_000 });
        if (releaseObservation === 'mid-write') {
          await waitForCondition(() => existsSync(`${lockPath}.partial-observed`), 'partial handover file');
          // Keep the partial bytes stable across immediate re-reads, then finish release.
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (existsSync(lockPath)) rmSync(lockPath);
        }
        const code = await completion;
        assert.equal(code, 0, output);
      } finally {
        if (child?.exitCode === null) child.kill();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}

test('workspace bundle lock declarations expose result reuse to production consumers', () => {
  const cliCommonDir = fileURLToPath(new URL('../../packages/cli-common/', import.meta.url));
  const fixtureDir = mkdtempSync(join(cliCommonDir, '.workspace-bundle-lock-types-'));
  try {
    const fixturePath = join(fixtureDir, 'consumer.mts');
    writeFileSync(fixturePath, `
import { withWorkspaceBundleLock } from '../workspaceBundleLock.mjs';

const result: string = await withWorkspaceBundleLock(
  async () => 'built',
  {
    lockPath: '/tmp/workspace-bundle.lock',
    tryResolveWaiter: async () => ({ resolved: true, value: 'reused' }),
  },
);
void result;
`, 'utf8');
    const compiler = fileURLToPath(new URL('./runTypeScriptCli.mjs', import.meta.url));
    const result = spawnSync(
      process.execPath,
      [
        compiler,
        '--ignoreConfig',
        '--noEmit',
        '--strict',
        '--target',
        'ES2022',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        fixturePath,
      ],
      { cwd: cliCommonDir, encoding: 'utf8' },
    );
    assert.equal(result.status, 0, [result.stderr, result.stdout].filter(Boolean).join('\n'));
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

async function waitForCondition(predicate, label, timeoutMs = 10_000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function assertHealthyWorkspaceLockKeepsWaiting(fn, options) {
  const originalNow = Date.now;
  let nowMs = originalNow();
  let observations = 0;
  const stop = new Error('observed healthy wait beyond elapsed budget');
  // Synchronous waits cannot accept cancellation while they block the event loop. End the test at
  // the clock boundary after observing continued contention, without changing the owner's bytes.
  Date.now = () => {
    if (observations === 2) throw stop;
    return nowMs;
  };
  try {
    assert.throws(() => withWorkspaceBundleLockSync(fn, {
      ...options,
      onWait: () => {
        observations += 1;
        nowMs += options.timeoutMs + 1;
      },
    }), (error) => error === stop);
    assert.equal(observations, 2);
  } finally {
    Date.now = originalNow;
  }
}

function expireWorkspaceLockOwner(path, ageMs = 120_000) {
  const owner = JSON.parse(readFileSync(path, 'utf8'));
  const expiredAtMs = Date.now() - ageMs;
  writeFileSync(path, JSON.stringify({
    ...owner,
    createdAtMs: expiredAtMs,
    updatedAtMs: expiredAtMs,
  }), 'utf8');
}

function runWorkspaceQuarantineReadFailureCase(mode) {
  const tempRoot = mkdtempSync(join(tmpdir(), `happier-workspace-bundle-lock-reclaim-read-${mode}-`));
  try {
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const lockPath = ${JSON.stringify(lockPath)};
const staleOwner = {
  pid: 999999,
  createdAtMs: Date.now() - 120_000,
  updatedAtMs: Date.now() - 120_000,
  token: 'stale-owner',
  processInstanceFingerprint: 'stale-incarnation',
};
const successor = {
  pid: process.pid,
  createdAtMs: Date.now(),
  updatedAtMs: Date.now(),
  token: 'successor-owner',
  processInstanceFingerprint: null,
};
fs.writeFileSync(lockPath, JSON.stringify(staleOwner), 'utf8');

const originalRenameSync = fs.renameSync;
const originalReadFileSync = fs.readFileSync;
const originalLinkSync = fs.linkSync;
const originalCopyFileSync = fs.copyFileSync;
let injected = false;
let failedQuarantineRead = false;
let failedQuarantineRestore = false;
let failQuarantineRecovery = true;
let entered = false;
fs.renameSync = function patchedRenameSync(from, to) {
  if (String(from) === lockPath && !injected) {
    injected = true;
    fs.writeFileSync(lockPath, JSON.stringify(successor), 'utf8');
  }
  return originalRenameSync.call(this, from, to);
};
fs.readFileSync = function patchedReadFileSync(path, ...args) {
  if (String(path).includes('.reclaim-') && !failedQuarantineRead) {
    failedQuarantineRead = true;
    const error = new Error('injected quarantine read failure');
    error.code = 'EIO';
    throw error;
  }
  return originalReadFileSync.call(this, path, ...args);
};
fs.linkSync = function patchedLinkSync(from) {
  if (String(from).includes('.reclaim-') && failQuarantineRecovery) {
    failedQuarantineRestore = true;
    const error = new Error('injected quarantine restore failure');
    error.code = 'EIO';
    throw error;
  }
  throw new Error('unexpected link');
};
fs.copyFileSync = function patchedCopyFileSync(from) {
  if (String(from).includes('.reclaim-') && failQuarantineRecovery) {
    const error = new Error('injected quarantine copy failure');
    error.code = 'EIO';
    throw error;
  }
  throw new Error('unexpected copyFileSync');
};
syncBuiltinESMExports();

const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(moduleUrl)});
const options = {
  lockPath,
  timeoutMs: 60,
  pollIntervalMs: 5,
  staleAfterMs: 100,
};
if (${JSON.stringify(mode)} === 'async') {
  await assert.rejects(
    () => withWorkspaceBundleLock(async () => { entered = true; }, options),
    /Timed out waiting for workspace bundle lock|failed to safely reclaim/i,
  );
} else {
  assert.throws(
    () => withWorkspaceBundleLockSync(() => { entered = true; }, options),
    /Timed out waiting for workspace bundle lock|failed to safely reclaim/i,
  );
}

assert.equal(injected, true);
assert.equal(failedQuarantineRead, true);
assert.equal(failedQuarantineRestore, true);
assert.equal(entered, false);
assert.equal(fs.existsSync(lockPath), false);
let reclaimName = fs.readdirSync(${JSON.stringify(tempRoot)}).find((name) => name.includes('.reclaim-'));
assert.ok(reclaimName);
assert.deepEqual(JSON.parse(originalReadFileSync(${JSON.stringify(tempRoot)} + '/' + reclaimName, 'utf8')), successor);

let enteredSecond = false;
if (${JSON.stringify(mode)} === 'async') {
  await assert.rejects(
    () => withWorkspaceBundleLock(async () => { enteredSecond = true; }, options),
    /recovery|Timed out waiting for workspace bundle lock|failed to safely reclaim/i,
  );
} else {
  assert.throws(
    () => withWorkspaceBundleLockSync(() => { enteredSecond = true; }, options),
    /recovery|Timed out waiting for workspace bundle lock|failed to safely reclaim/i,
  );
}
assert.equal(enteredSecond, false);
assert.equal(fs.existsSync(lockPath), false);

failQuarantineRecovery = false;
fs.linkSync = originalLinkSync;
fs.copyFileSync = originalCopyFileSync;
syncBuiltinESMExports();
if (${JSON.stringify(mode)} === 'async') {
  await assert.rejects(
    () => withWorkspaceBundleLock(async () => { enteredSecond = true; }, options),
    /Timed out waiting for workspace bundle lock|recovery/i,
  );
} else {
  assert.throws(
    () => withWorkspaceBundleLockSync(() => { enteredSecond = true; }, options),
    /Timed out waiting for workspace bundle lock|recovery/i,
  );
}
assert.equal(enteredSecond, false);
assert.deepEqual(JSON.parse(originalReadFileSync(lockPath, 'utf8')), successor);
reclaimName = fs.readdirSync(${JSON.stringify(tempRoot)}).find((name) => name.includes('.reclaim-'));
assert.equal(reclaimName, undefined);
`;
    return spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 5_000,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function runRetainedHistoryCase(mode, { includeInconclusiveOwner }) {
  const tempRoot = mkdtempSync(join(
    tmpdir(),
    `happier-workspace-bundle-lock-retained-${mode}-${includeInconclusiveOwner ? 'owner' : 'history'}-`,
  ));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const historicalOwners = [
      { pid: 2_147_483_000, createdAtMs: 1_783_755_503_186, updatedAtMs: 1_783_755_503_186 },
      { pid: 2_147_483_001, createdAtMs: 1_784_793_448_608, updatedAtMs: 1_784_793_448_608 },
    ];
    for (const [index, owner] of historicalOwners.entries()) {
      writeFileSync(`${lockPath}.reclaim-history-${index}`, JSON.stringify(owner), 'utf8');
    }

    let retainedRaw = null;
    if (includeInconclusiveOwner) {
      retainedRaw = JSON.stringify({
        pid: process.pid,
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
        token: 'retained-live-owner',
        processInstanceFingerprint: null,
      });
      writeFileSync(`${lockPath}.reclaim-current`, retainedRaw, 'utf8');
    }

    const options = {
      lockPath,
      timeoutMs: 60,
      pollIntervalMs: 5,
      staleAfterMs: 100,
    };
    let entered = false;
    const callback = () => {
      entered = true;
      return 'acquired';
    };

    if (!includeInconclusiveOwner) {
      const result = mode === 'async'
        ? await withWorkspaceBundleLock(callback, options)
        : withWorkspaceBundleLockSync(callback, options);
      assert.equal(result, 'acquired');
      assert.equal(entered, true);
      assert.equal(existsSync(lockPath), false);
    } else if (mode === 'async') {
      await assert.rejects(
        () => withWorkspaceBundleLock(callback, options),
        /Timed out waiting for workspace bundle lock/,
      );
      assert.equal(entered, false);
      assert.equal(readFileSync(lockPath, 'utf8'), retainedRaw);
    } else {
      assert.throws(
        () => withWorkspaceBundleLockSync(callback, options),
        /Timed out waiting for workspace bundle lock/,
      );
      assert.equal(entered, false);
      assert.equal(readFileSync(lockPath, 'utf8'), retainedRaw);
    }

    assert.deepEqual(
      readdirSync(tempRoot).filter((name) => name.startsWith('workspace-bundling.lock.reclaim-')),
      [],
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function runDuplicateRetainedOwnerCase(mode) {
  const tempRoot = mkdtempSync(join(tmpdir(), `happier-workspace-bundle-lock-duplicate-owner-${mode}-`));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const owner = {
      pid: process.pid,
      createdAtMs: Date.now() - 1_000,
      token: 'same-authenticated-owner',
      processInstanceFingerprint: 'same-process-instance',
    };
    const olderRaw = JSON.stringify({ ...owner, updatedAtMs: Date.now() - 500 });
    const newerRaw = JSON.stringify({ ...owner, updatedAtMs: Date.now() - 100 });
    writeFileSync(`${lockPath}.reclaim-older`, olderRaw, 'utf8');
    writeFileSync(`${lockPath}.reclaim-newer`, newerRaw, 'utf8');
    const options = {
      lockPath,
      timeoutMs: 40,
      pollIntervalMs: 5,
      staleAfterMs: 100,
      isRunningPidImpl: () => true,
      readProcessInstanceFingerprintSyncImpl: () => 'same-process-instance',
    };
    const callback = () => assert.fail('the retained live owner must remain authoritative');
    if (mode === 'async') {
      await assert.rejects(() => withWorkspaceBundleLock(callback, options), /Timed out waiting/);
    } else {
      assert.throws(() => withWorkspaceBundleLockSync(callback, options), /Timed out waiting/);
    }
    assert.equal(readFileSync(lockPath, 'utf8'), newerRaw);
    assert.deepEqual(
      readdirSync(tempRoot).filter((name) => name.startsWith('workspace-bundling.lock.reclaim-')),
      [],
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function runDistinctRetainedOwnerCase(mode) {
  const tempRoot = mkdtempSync(join(tmpdir(), `happier-workspace-bundle-lock-distinct-owners-${mode}-`));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const owner = {
      pid: process.pid,
      createdAtMs: Date.now() - 1_000,
      updatedAtMs: Date.now() - 100,
      processInstanceFingerprint: 'same-process-instance',
    };
    writeFileSync(`${lockPath}.reclaim-first`, JSON.stringify({ ...owner, token: 'first-owner' }), 'utf8');
    writeFileSync(`${lockPath}.reclaim-second`, JSON.stringify({ ...owner, token: 'second-owner' }), 'utf8');
    const options = {
      lockPath,
      timeoutMs: 40,
      pollIntervalMs: 5,
      staleAfterMs: 5_000,
      isRunningPidImpl: () => true,
      readProcessInstanceFingerprintSyncImpl: () => 'same-process-instance',
    };
    const callback = () => assert.fail('must not acquire');
    if (mode === 'async') {
      await assert.rejects(() => withWorkspaceBundleLock(callback, options), /recovery is ambiguous/);
    } else {
      assert.throws(() => withWorkspaceBundleLockSync(callback, options), /recovery is ambiguous/);
    }
    assert.equal(existsSync(lockPath), false);
    assert.equal(readdirSync(tempRoot).filter((name) => name.startsWith('workspace-bundling.lock.reclaim-')).length, 2);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function runPostCreateRetainedRaceCase(mode) {
  const tempRoot = mkdtempSync(join(tmpdir(), `happier-workspace-lock-post-create-${mode}-`));
  try {
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const cases = new Map();
for (const name of ['recover', 'successor']) {
  const lockPath = ${JSON.stringify(tempRoot)} + '/' + name + '.lock';
  cases.set(lockPath, {
    lockPath,
    retainedPath: lockPath + '.reclaim-injected',
    retainedRaw: JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'retained-' + name,
      processInstanceFingerprint: null,
    }),
    successorRaw: name === 'successor'
      ? JSON.stringify({
        pid: process.pid,
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
        token: 'successor-owner',
        processInstanceFingerprint: null,
      })
      : null,
    artifactInjected: false,
    successorInjected: false,
  });
}

const originalOpenSync = fs.openSync;
const originalRenameSync = fs.renameSync;
fs.openSync = function patchedOpenSync(path, flags, ...args) {
  const testCase = cases.get(String(path));
  if (testCase && flags === 'wx' && !testCase.artifactInjected) {
    testCase.artifactInjected = true;
    fs.writeFileSync(testCase.retainedPath, testCase.retainedRaw, 'utf8');
  }
  return originalOpenSync.call(this, path, flags, ...args);
};
fs.renameSync = function patchedRenameSync(from, to) {
  const testCase = cases.get(String(from));
  if (
    testCase?.successorRaw
    && testCase.artifactInjected
    && !testCase.successorInjected
    && String(to).includes('.reclaim-')
  ) {
    testCase.successorInjected = true;
    fs.writeFileSync(testCase.lockPath, testCase.successorRaw, 'utf8');
  }
  return originalRenameSync.call(this, from, to);
};
syncBuiltinESMExports();

const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(moduleUrl)});
for (const testCase of cases.values()) {
  let entered = false;
  const callback = () => {
    entered = true;
  };
  const options = {
    lockPath: testCase.lockPath,
    timeoutMs: 60,
    pollIntervalMs: 5,
    staleAfterMs: 100,
  };
  if (${JSON.stringify(mode)} === 'async') {
    await assert.rejects(
      () => withWorkspaceBundleLock(callback, options),
      /Timed out waiting for workspace bundle lock|failed to safely reclaim/i,
    );
  } else {
    assert.throws(
      () => withWorkspaceBundleLockSync(callback, options),
      /Timed out waiting for workspace bundle lock|failed to safely reclaim/i,
    );
  }
  assert.equal(entered, false);
  assert.equal(
    fs.readFileSync(testCase.lockPath, 'utf8'),
    testCase.successorRaw ?? testCase.retainedRaw,
  );
  if (testCase.successorRaw) {
    assert.equal(testCase.successorInjected, true);
    assert.equal(fs.readFileSync(testCase.retainedPath, 'utf8'), testCase.retainedRaw);
  } else {
    assert.equal(fs.existsSync(testCase.retainedPath), false);
  }
}
`;
    return spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 5_000,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

for (const mode of ['async', 'sync']) {
  for (const ownerKind of ['lock', 'priority-claim']) {
    test(`workspace bundle ${mode} reobserves ${ownerKind} cleanup after a peer recoverer retires its quarantine`, () => {
      // Interleave real recoverers at the native rename boundary, before the
      // first contender can read its newly quarantined stale snapshot.
      const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const root = fs.mkdtempSync(join(tmpdir(), 'workspace-peer-reclaim-'));
const lockPath = join(root, 'publication.lock');
const ownerPath = lockPath + ${JSON.stringify(ownerKind === 'priority-claim' ? '.priority-claim' : '')};
const retainedPath = ownerPath + '.reclaim-history';
fs.writeFileSync(retainedPath, JSON.stringify({
  pid: 2147483000, createdAtMs: 1, updatedAtMs: 1,
}));
const nativeRename = fs.renameSync;
const events = [];
let peerRan = false;
let withWorkspaceBundleLockSync;
const options = { lockPath, pollIntervalMs: 1, startWorkspaceLockHeartbeatImpl: () => null };
fs.renameSync = (from, to) => {
  const result = nativeRename(from, to);
  if (from === retainedPath && !peerRan) {
    peerRan = true;
    assert.equal(fs.existsSync(to), true);
    withWorkspaceBundleLockSync(({ assertOwned }) => {
      assertOwned(); events.push('peer');
    }, options);
    assert.equal(fs.existsSync(to), false, 'peer must retire the first recoverer quarantine');
  }
  return result;
};
syncBuiltinESMExports();
try {
  const owner = await import(${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)});
  withWorkspaceBundleLockSync = owner.withWorkspaceBundleLockSync;
  const result = ${mode === 'async' ? 'await owner.withWorkspaceBundleLock' : 'owner.withWorkspaceBundleLockSync'}(({ assertOwned }) => {
    assertOwned(); events.push('contender'); return 'published';
  }, options);
  assert.equal(result, 'published');
  assert.equal(peerRan, true);
  assert.deepEqual(events, ['peer', 'contender']);
  assert.deepEqual(fs.readdirSync(root), []);
} finally {
  fs.renameSync = nativeRename;
  fs.rmSync(root, { recursive: true, force: true });
}
`;
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        encoding: 'utf8', timeout: 5_000,
      });
      assert.equal(result.status, 0, result.stderr);
    });
  }
}

function runRetainedHistoryReplacementCase(mode) {
  const tempRoot = mkdtempSync(join(tmpdir(), `happier-workspace-lock-retained-replacement-${mode}-`));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const retainedPath = `${lockPath}.reclaim-history`;
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const lockPath = ${JSON.stringify(lockPath)};
const retainedPath = ${JSON.stringify(retainedPath)};
const staleRaw = JSON.stringify({
  pid: 2147483000,
  createdAtMs: 1783755503186,
  updatedAtMs: 1783755503186,
});
const successorRaw = JSON.stringify({
  pid: process.pid,
  createdAtMs: Date.now(),
  updatedAtMs: Date.now(),
  token: 'retained-successor',
  processInstanceFingerprint: null,
});
fs.writeFileSync(retainedPath, staleRaw, 'utf8');

const originalRenameSync = fs.renameSync;
const originalUnlinkSync = fs.unlinkSync;
let injected = false;
function injectSuccessor() {
  if (injected) return;
  injected = true;
  fs.writeFileSync(retainedPath, successorRaw, 'utf8');
}
fs.renameSync = function patchedRenameSync(from, to) {
  if (String(from) === retainedPath) injectSuccessor();
  return originalRenameSync.call(this, from, to);
};
fs.unlinkSync = function patchedUnlinkSync(path) {
  if (String(path) === retainedPath) injectSuccessor();
  return originalUnlinkSync.call(this, path);
};
syncBuiltinESMExports();

const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(moduleUrl)});
let entered = false;
const options = {
  lockPath,
  timeoutMs: 60,
  pollIntervalMs: 5,
  staleAfterMs: 5_000,
};
if (${JSON.stringify(mode)} === 'async') {
  await assert.rejects(
    () => withWorkspaceBundleLock(() => { entered = true; }, options),
    /recovery cleanup failed/i,
  );
} else {
  assert.throws(
    () => withWorkspaceBundleLockSync(() => { entered = true; }, options),
    /recovery cleanup failed/i,
  );
}
assert.equal(entered, false);
assert.equal(injected, true);
assert.equal(fs.existsSync(lockPath), false);
assert.equal(fs.readFileSync(retainedPath, 'utf8'), successorRaw);
`;
    return spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 5_000,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

test('withWorkspaceBundleLock serializes concurrent workspace bundling through a single lock', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const events = [];
    let releaseFirst = null;

    const first = withWorkspaceBundleLock(
      async () => {
        events.push('first:start');
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
        events.push('first:end');
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(events, ['first:start']);

    const second = withWorkspaceBundleLock(
      async () => {
        events.push('second:start');
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(events, ['first:start']);

    releaseFirst?.();
    await Promise.all([first, second]);

    assert.deepEqual(events, ['first:start', 'first:end', 'second:start']);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock waits on lock-state changes instead of hot polling', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-change-wait-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let releaseOwner;
    const owner = withWorkspaceBundleLock(
      async () => await new Promise((resolve) => {
        releaseOwner = resolve;
      }),
      { lockPath, timeoutMs: 2_000, staleAfterMs: 5_000 },
    );
    await waitForCondition(() => typeof releaseOwner === 'function', 'initial lock owner');

    const waits = [];
    let releaseWait;
    const waiter = withWorkspaceBundleLock(
      async () => 'acquired',
      {
        lockPath,
        timeoutMs: 2_000,
        staleAfterMs: 5_000,
        waitForLockChangeImpl: async (context) => {
          waits.push(context);
          await new Promise((resolve) => {
            releaseWait = resolve;
          });
        },
      },
    );
    await waitForCondition(() => waits.length > 0, 'event-driven lock wait');
    assert.ok(waits[0].maxWaitMs >= 1_000);

    releaseOwner();
    releaseWait();
    assert.equal(await waiter, 'acquired');
    await owner;
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock lets waiters reuse a result published by the prior owner', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-reuse-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let releaseOwner;
    let published = false;
    const owner = withWorkspaceBundleLock(
      async () => await new Promise((resolve) => {
        releaseOwner = () => {
          published = true;
          resolve();
        };
      }),
      { lockPath, timeoutMs: 2_000, staleAfterMs: 5_000 },
    );
    await waitForCondition(() => typeof releaseOwner === 'function', 'initial lock owner');

    let enteredWaiterOwner = false;
    const waiter = withWorkspaceBundleLock(
      async () => {
        enteredWaiterOwner = true;
        return 'rebuilt';
      },
      {
        lockPath,
        timeoutMs: 2_000,
        staleAfterMs: 5_000,
        tryResolveWaiter: async () => published
          ? { resolved: true, value: 'reused' }
          : { resolved: false },
      },
    );

    await waitForCondition(() => existsSync(`${lockPath}.priority-claim`), 'waiter priority claim');
    releaseOwner();
    assert.equal(await waiter, 'reused');
    assert.equal(enteredWaiterOwner, false);
    await owner;
    assert.equal(existsSync(`${lockPath}.priority-claim`), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock preserves waiter admission during slow result validation against a re-acquiring holder', async (t) => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-validation-fairness-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let nowMs = Date.now();
    // Clock and heartbeat scheduling are system boundaries. Admission and filesystem leases stay real.
    t.mock.method(Date, 'now', () => nowMs);
    const options = {
      lockPath,
      staleAfterMs: 60_000,
      initializationGraceMs: 0,
      priorityClaimStaleAfterMs: 50,
      startWorkspaceLockHeartbeatImpl: () => null,
    };
    let releaseOwner;
    const owner = withWorkspaceBundleLock(
      () => new Promise((resolve) => { releaseOwner = resolve; }),
      options,
    );
    await waitForCondition(() => typeof releaseOwner === 'function', 'initial holder admission');
    const order = [];
    let releaseValidation;
    let validationStarted;
    const validating = new Promise((resolve) => { validationStarted = resolve; });
    const waiter = withWorkspaceBundleLock(
      () => { order.push('waiter'); },
      {
        ...options,
        tryResolveWaiter: async () => {
          const pending = new Promise((resolve) => { releaseValidation = resolve; });
          validationStarted();
          await pending;
          return { resolved: false };
        },
      },
    );
    await waitForCondition(() => existsSync(`${lockPath}.priority-claim`), 'waiter priority claim');
    releaseOwner();
    await validating;
    // An output/currentness probe can outlive the handoff claim budget. A returning holder
    // must still yield to the admitted waiter rather than taking another publication cycle.
    nowMs += 100;
    let holderObserved;
    const observed = new Promise((resolve) => { holderObserved = resolve; });
    const reacquirer = (async () => {
      for (let cycle = 0; cycle < 3; cycle += 1) {
        await withWorkspaceBundleLock(
          () => { order.push(`holder-${cycle}`); holderObserved(); },
          { ...options, onWait: () => holderObserved() },
        );
      }
    })();
    await observed;
    releaseValidation();
    await Promise.all([owner, waiter, reacquirer]);
    assert.deepEqual(order, ['waiter', 'holder-0', 'holder-1', 'holder-2']);
    assert.deepEqual(readdirSync(tempRoot), []);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock gives a continuous waiter priority over rotating newer contenders', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-fairness-'));
  const children = new Set();
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const workerScript = `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { withWorkspaceBundleLock } from ${JSON.stringify(moduleUrl)};

const [lockPath, stateDir, id, mode, timeoutMsRaw, pollIntervalMsRaw] = process.argv.slice(1);
const timeoutMs = Number(timeoutMsRaw);
const pollIntervalMs = Number(pollIntervalMsRaw);
const readyPath = \`\${stateDir}/ready-\${id}\`;
const acquiredPath = \`\${stateDir}/acquired-\${id}\`;
const releasePath = \`\${stateDir}/release-\${id}\`;
const waitCountPath = \`\${stateDir}/wait-count-\${id}\`;
let waitCount = 0;

try {
  await withWorkspaceBundleLock(
    async () => {
      writeFileSync(acquiredPath, String(Date.now()), 'utf8');
      if (mode !== 'hold') return;
      while (!existsSync(releasePath)) await sleep(2);
    },
    {
      lockPath,
      timeoutMs,
      pollIntervalMs,
      staleAfterMs: 5_000,
      onWait: () => {
        waitCount += 1;
        writeFileSync(waitCountPath, String(waitCount), 'utf8');
        writeFileSync(readyPath, String(Date.now()), 'utf8');
      },
    },
  );
} catch (error) {
  writeFileSync(\`\${stateDir}/failed-\${id}\`, String(error?.message ?? error), 'utf8');
}
`;

    const startWorker = (id, { mode = 'hold', timeoutMs = 10_000, pollIntervalMs = 2 } = {}) => {
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          workerScript,
          lockPath,
          tempRoot,
          id,
          mode,
          String(timeoutMs),
          String(pollIntervalMs),
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      children.add(child);
      child.once('exit', () => children.delete(child));
      return child;
    };
    const waitCount = (id) => {
      try {
        return Number(readFileSync(join(tempRoot, `wait-count-${id}`), 'utf8')) || 0;
      } catch {
        return 0;
      }
    };
    const release = (id) => writeFileSync(join(tempRoot, `release-${id}`), '', 'utf8');

    startWorker('owner-0');
    await waitForCondition(() => existsSync(join(tempRoot, 'acquired-owner-0')), 'initial owner');

    startWorker('old-waiter', { mode: 'return', timeoutMs: 10_000, pollIntervalMs: 200 });
    await waitForCondition(() => waitCount('old-waiter') >= 1, 'old waiter to observe initial owner');

    let currentOwner = 'owner-0';
    let oldWaitCount = 1;
    for (let generation = 1; generation <= 6; generation += 1) {
      const contender = `contender-${generation}`;
      startWorker(contender, { timeoutMs: 10_000, pollIntervalMs: 1 });
      await waitForCondition(() => existsSync(join(tempRoot, `ready-${contender}`)), `${contender} to wait`);

      release(currentOwner);
      await waitForCondition(
        () =>
          existsSync(join(tempRoot, 'acquired-old-waiter'))
          || existsSync(join(tempRoot, `acquired-${contender}`)),
        `old waiter or ${contender} acquisition`,
      );
      if (existsSync(join(tempRoot, 'acquired-old-waiter'))) {
        await waitForCondition(() => existsSync(join(tempRoot, `acquired-${contender}`)), `${contender} cleanup acquisition`);
        release(contender);
        currentOwner = null;
        break;
      }

      currentOwner = contender;
      oldWaitCount += 1;
      await waitForCondition(
        () =>
          waitCount('old-waiter') >= oldWaitCount
          || existsSync(join(tempRoot, 'failed-old-waiter')),
        `old waiter to observe ${contender}`,
      );
      if (existsSync(join(tempRoot, 'failed-old-waiter'))) break;
    }

    if (currentOwner && !existsSync(join(tempRoot, 'acquired-old-waiter'))) {
      await waitForCondition(
        () => existsSync(join(tempRoot, 'failed-old-waiter')),
        'starved old waiter timeout',
        10_500,
      );
    }
    if (currentOwner) release(currentOwner);
    await waitForCondition(
      () =>
        existsSync(join(tempRoot, 'acquired-old-waiter'))
        || existsSync(join(tempRoot, 'failed-old-waiter')),
      'old waiter completion',
    );

    const oldWaiterFailurePath = join(tempRoot, 'failed-old-waiter');
    assert.equal(
      existsSync(join(tempRoot, 'acquired-old-waiter')),
      true,
      existsSync(oldWaiterFailurePath) ? readFileSync(oldWaiterFailurePath, 'utf8') : 'old waiter never acquired',
    );
  } finally {
    for (const child of children) child.kill();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims recover when a claimant crashes before acquiring', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-crash-waiting-'));
  const lockPath = join(tempRoot, 'workspace-bundling.lock');
  const claimPath = `${lockPath}.priority-claim`;
  const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
  let releaseOwner;
  let child;
  try {
    const owner = withWorkspaceBundleLock(
      async () => await new Promise((resolve) => { releaseOwner = resolve; }),
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 5, staleAfterMs: 5_000 },
    );
    await waitForCondition(() => existsSync(lockPath), 'initial lock owner');

    const workerScript = `
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { withWorkspaceBundleLock } from ${JSON.stringify(moduleUrl)};
await withWorkspaceBundleLock(
  async () => {
    writeFileSync(${JSON.stringify(join(tempRoot, 'unexpected-acquisition'))}, '', 'utf8');
    await sleep(10_000);
  },
  {
    lockPath: ${JSON.stringify(lockPath)},
    timeoutMs: 10_000,
    pollIntervalMs: 5,
    staleAfterMs: 5_000,
    onWait: () => writeFileSync(${JSON.stringify(join(tempRoot, 'waiter-ready'))}, '', 'utf8'),
  },
);
`;
    child = spawn(process.execPath, ['--input-type=module', '--eval', workerScript], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForCondition(
      () => existsSync(join(tempRoot, 'waiter-ready')) && existsSync(claimPath),
      'waiting claimant',
    );
    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));
    expireWorkspaceLockOwner(claimPath);
    releaseOwner();
    await owner;

    const result = await withWorkspaceBundleLock(
      async () => 'successor',
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 5, staleAfterMs: 5_000 },
    );
    assert.equal(result, 'successor');
    assert.equal(existsSync(claimPath), false);
    assert.equal(existsSync(join(tempRoot, 'unexpected-acquisition')), false);
  } finally {
    if (child?.exitCode == null && child?.signalCode == null) child?.kill('SIGKILL');
    releaseOwner?.();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims clear before the acquired callback and recover when its owner crashes', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-crash-owner-'));
  const lockPath = join(tempRoot, 'workspace-bundling.lock');
  const claimPath = `${lockPath}.priority-claim`;
  const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
  let releaseOwner;
  let child;
  try {
    const owner = withWorkspaceBundleLock(
      async () => await new Promise((resolve) => { releaseOwner = resolve; }),
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 5, staleAfterMs: 5_000 },
    );
    await waitForCondition(() => existsSync(lockPath), 'initial lock owner');

    const acquiredPath = join(tempRoot, 'claimant-acquired');
    const workerScript = `
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { withWorkspaceBundleLock } from ${JSON.stringify(moduleUrl)};
await withWorkspaceBundleLock(
  async () => {
    writeFileSync(${JSON.stringify(acquiredPath)}, '', 'utf8');
    await sleep(10_000);
  },
  {
    lockPath: ${JSON.stringify(lockPath)},
    timeoutMs: 10_000,
    pollIntervalMs: 5,
    staleAfterMs: 5_000,
  },
);
`;
    child = spawn(process.execPath, ['--input-type=module', '--eval', workerScript], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForCondition(() => existsSync(claimPath), 'priority claim');
    releaseOwner();
    await owner;
    await waitForCondition(() => existsSync(acquiredPath), 'claimant acquisition');
    assert.equal(existsSync(claimPath), false, 'the acquired claimant must release priority for the next waiter');

    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));
    expireWorkspaceLockOwner(lockPath);

    const result = await withWorkspaceBundleLock(
      async () => 'successor',
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 5, staleAfterMs: 5_000 },
    );
    assert.equal(result, 'successor');
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(claimPath), false);
  } finally {
    if (child?.exitCode == null && child?.signalCode == null) child?.kill('SIGKILL');
    releaseOwner?.();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims recover paired dead claim and lock state after acquisition', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-crash-handoff-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    const deadOwner = {
      pid: 999_999,
      createdAtMs: Date.now() - 120_000,
      updatedAtMs: Date.now() - 120_000,
      token: 'dead-claimant',
      processInstanceFingerprint: 'dead-incarnation',
    };
    writeFileSync(lockPath, JSON.stringify(deadOwner), 'utf8');
    writeFileSync(claimPath, JSON.stringify(deadOwner), 'utf8');

    const result = await withWorkspaceBundleLock(
      async () => 'successor',
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 5, staleAfterMs: 5_000 },
    );
    assert.equal(result, 'successor');
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(claimPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims reclaim stable malformed state after initialization grace', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-malformed-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    writeFileSync(claimPath, '{"pid":', 'utf8');
    const old = new Date(Date.now() - 2_000);
    utimesSync(claimPath, old, old);

    const result = withWorkspaceBundleLockSync(
      () => 'acquired',
      {
        lockPath,
        timeoutMs: 200,
        pollIntervalMs: 5,
        staleAfterMs: 5_000,
        initializationGraceMs: 50,
      },
    );
    assert.equal(result, 'acquired');
    assert.equal(existsSync(claimPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims reclaim a reused live pid only for a different process incarnation', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-reused-pid-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    writeFileSync(claimPath, JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now() - 120_000,
      updatedAtMs: Date.now() - 120_000,
      token: 'predecessor-claim',
      processInstanceFingerprint: 'old-incarnation',
    }), 'utf8');

    const result = withWorkspaceBundleLockSync(
      () => 'acquired',
      {
        lockPath,
        timeoutMs: 200,
        pollIntervalMs: 5,
        staleAfterMs: 5_000,
        readProcessInstanceFingerprintSyncImpl: () => 'current-incarnation',
      },
    );
    assert.equal(result, 'acquired');
    assert.equal(existsSync(claimPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims do not affect unrelated lock paths', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-independent-'));
  try {
    const blockedLockPath = join(tempRoot, 'blocked.lock');
    const independentLockPath = join(tempRoot, 'independent.lock');
    writeFileSync(`${blockedLockPath}.priority-claim`, JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'live-unrelated-claim',
      processInstanceFingerprint: null,
    }), 'utf8');

    const result = withWorkspaceBundleLockSync(
      () => 'independent',
      {
        lockPath: independentLockPath,
        timeoutMs: 200,
        pollIntervalMs: 5,
        staleAfterMs: 5_000,
      },
    );
    assert.equal(result, 'independent');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims fence newer contenders while the live lock is absent', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-handoff-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    const liveClaim = {
      pid: process.pid,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'adjacent-priority-metadata',
      processInstanceFingerprint: null,
    };
    writeFileSync(claimPath, JSON.stringify(liveClaim), 'utf8');

    let asyncEntered = false;
    await assert.rejects(
      withWorkspaceBundleLock(
        async () => {
          asyncEntered = true;
        },
        {
          lockPath,
          signal: AbortSignal.timeout(60),
          timeoutMs: 40,
          pollIntervalMs: 5,
          staleAfterMs: 5_000,
        },
      ),
      (error) => error?.name === 'TimeoutError',
    );
    assert.equal(asyncEntered, false);

    let syncEntered = false;
    assertHealthyWorkspaceLockKeepsWaiting(
        () => {
          syncEntered = true;
        },
        {
          lockPath,
          timeoutMs: 40,
          pollIntervalMs: 5,
          staleAfterMs: 5_000,
        },
    );
    assert.equal(syncEntered, false);
    assert.deepEqual(JSON.parse(readFileSync(claimPath, 'utf8')), liveClaim);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims expire when a live process stops refreshing the handoff', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-stale-live-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    writeFileSync(claimPath, JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now() - 10_000,
      updatedAtMs: Date.now() - 10_000,
      token: 'abandoned-live-process-claim',
      processInstanceFingerprint: null,
    }), 'utf8');

    const result = withWorkspaceBundleLockSync(
      () => 'acquired',
      {
        lockPath,
        timeoutMs: 200,
        pollIntervalMs: 5,
        staleAfterMs: 5_000,
        initializationGraceMs: 5,
        priorityClaimStaleAfterMs: 20,
      },
    );

    assert.equal(result, 'acquired');
    assert.equal(existsSync(claimPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claim cleanup preserves a concurrently installed successor claim', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-successor-'));
  try {
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';

const lockPath = ${JSON.stringify(lockPath)};
const claimPath = ${JSON.stringify(claimPath)};
const successorClaim = {
  pid: process.pid,
  createdAtMs: Date.now(),
  updatedAtMs: Date.now(),
  token: 'successor-claim',
  processInstanceFingerprint: 'successor-incarnation',
};
const originalRenameSync = fs.renameSync;
let injected = false;
fs.renameSync = function patchedRenameSync(from, to) {
  if (String(from) === claimPath && !injected) {
    injected = true;
    fs.writeFileSync(claimPath, JSON.stringify(successorClaim), 'utf8');
  }
  return originalRenameSync.call(this, from, to);
};
syncBuiltinESMExports();

const { withWorkspaceBundleLock } = await import(${JSON.stringify(moduleUrl)});
let innerPromise;
await withWorkspaceBundleLock(
  async () => {
    innerPromise = withWorkspaceBundleLock(
      async () => 'inner',
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 5, staleAfterMs: 5_000 },
    );
    while (!fs.existsSync(claimPath)) await sleep(2);
  },
  { lockPath, timeoutMs: 2_000, pollIntervalMs: 5, staleAfterMs: 5_000 },
);
assert.equal(await innerPromise, 'inner');
assert.equal(injected, true);
assert.deepEqual(JSON.parse(fs.readFileSync(claimPath, 'utf8')), successorClaim);
`;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock permits exact-path reentry when the caller inherited the lock', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-reentry-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');

    const result = await withWorkspaceBundleLock(
      async ({ heldLockValue }) =>
        await withWorkspaceBundleLock(
          async () => 'nested',
          {
            lockPath,
            heldLockPath: heldLockValue,
            timeoutMs: 60,
            pollIntervalMs: 10,
            staleAfterMs: 1_000,
          },
        ),
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    assert.equal(result, 'nested');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('nonblocking workspace admission refuses a foreign lease without waiting or changing its owner', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-workspace-nonblocking-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lockPath = join(root, 'publication.lock');
  await withWorkspaceBundleLock(async ({ heldLockValue }) => {
    const owner = readFileSync(lockPath, 'utf8');
    await assert.rejects(withWorkspaceBundleLock(() => assert.fail('foreign lease entered'), {
      lockPath, wait: false,
      // The OS watch boundary records an attempted wait without hanging RED.
      waitForLockChangeImpl: async () => { throw new Error('native wait was requested'); },
    }), { code: 'EWORKSPACEBUNDLELOCKBUSY' });
    assert.equal(readFileSync(lockPath, 'utf8'), owner);
    assert.equal(existsSync(`${lockPath}.claim`), false);
    assert.equal(await withWorkspaceBundleLock(({ inherited }) => inherited,
      { lockPath, heldLockValue, wait: false }), true);
  }, { lockPath });
  assert.equal(await withWorkspaceBundleLock(() => 'available', { lockPath, wait: false }), 'available');
});

test('joint workspace leases reenter each exact owner without letting a released lease bypass its successor', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-joint-leases-'));
  const bundlePath = join(tempRoot, 'bundle.lock');
  const packagePath = join(tempRoot, 'package.lock');
  let priorPackageLease;
  try {
    await withWorkspaceBundleLock(async ({ heldLockValue: bundleLease }) => {
      await withWorkspaceBundleLock(async ({ heldLockValue: packageLease }) => {
        priorPackageLease = packageLease;
        const env = { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: bundleLease,
          HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES: JSON.stringify([bundleLease, packageLease]) };
        for (const lockPath of [bundlePath, packagePath]) {
          const inherited = await withWorkspaceBundleLock(({ inherited }) => inherited,
            { lockPath, env, timeoutMs: 30, staleAfterMs: 1_000 });
          assert.equal(inherited, true);
        }
      }, { lockPath: packagePath });
    }, { lockPath: bundlePath });
    await withWorkspaceBundleLock(async () => {
      await assert.rejects(withWorkspaceBundleLock(() => assert.fail('stale lease entered successor'), {
        lockPath: packagePath, env: { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES: JSON.stringify([priorPackageLease]) },
        timeoutMs: 30, staleAfterMs: 1_000,
      }), { code: WORKSPACE_BUNDLE_LOCK_TIMEOUT_ERROR_CODE });
    }, { lockPath: packagePath });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock permits authenticated reentry through a filesystem path alias', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-alias-reentry-'));
  try {
    const physicalDir = join(tempRoot, 'physical');
    const aliasDir = join(tempRoot, 'alias');
    mkdirSync(physicalDir);
    symlinkSync(physicalDir, aliasDir, process.platform === 'win32' ? 'junction' : 'dir');
    const physicalLockPath = join(physicalDir, 'workspace-bundling.lock');
    const aliasLockPath = join(aliasDir, 'workspace-bundling.lock');

    const result = await withWorkspaceBundleLock(
      async ({ heldLockValue }) =>
        await withWorkspaceBundleLock(
          async ({ inherited }) => ({ inherited, value: 'nested' }),
          {
            lockPath: physicalLockPath,
            heldLockValue,
            timeoutMs: 60,
            pollIntervalMs: 10,
            staleAfterMs: 1_000,
          },
        ),
      {
        lockPath: aliasLockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    assert.deepEqual(result, { inherited: true, value: 'nested' });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock rejects path-only inheritance while another owner holds the path', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-path-only-reentry-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');

    await withWorkspaceBundleLock(
      async () => {
        await assert.rejects(
          () => withWorkspaceBundleLock(
            async () => 'nested',
            {
              lockPath,
              heldLockPath: lockPath,
              signal: AbortSignal.timeout(60),
              timeoutMs: 60,
              pollIntervalMs: 10,
              staleAfterMs: 1_000,
            },
          ),
          (error) => error?.name === 'TimeoutError',
        );
        assert.equal(existsSync(`${lockPath}.priority-claim`), false, 'a cancelled claimant must clear its claim');
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock does not let a released owner lease bypass its successor', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-successor-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let releasedOwnerLease = '';

    await withWorkspaceBundleLock(
      async ({ heldLockValue }) => {
        releasedOwnerLease = heldLockValue;
      },
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 10, staleAfterMs: 1_000 },
    );
    assert.equal(typeof releasedOwnerLease, 'string');
    assert.notEqual(releasedOwnerLease, '');

    await withWorkspaceBundleLock(
      async () => {
        await assert.rejects(
          () => withWorkspaceBundleLock(
            async () => 'nested',
            {
              lockPath,
              heldLockPath: releasedOwnerLease,
              signal: AbortSignal.timeout(60),
              timeoutMs: 60,
              pollIntervalMs: 10,
              staleAfterMs: 1_000,
            },
          ),
          (error) => error?.name === 'TimeoutError',
        );
      },
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 10, staleAfterMs: 1_000 },
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock marks unknown-owner contention timeout as a retryable lock outcome', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-timeout-code-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, createdAtMs: Date.now() }), 'utf8');
    await assert.rejects(
      withWorkspaceBundleLock(
        async () => {},
        {
          lockPath,
          timeoutMs: 20,
          pollIntervalMs: 5,
          staleAfterMs: 1_000,
        },
      ),
      (error) => error?.code === 'EWORKSPACEBUNDLELOCKTIMEOUT',
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock does not treat a different inherited lock as ownership', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-reentry-mismatch-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const differentLockPath = join(tempRoot, 'different.lock');

    await withWorkspaceBundleLock(
      async () => {
        await assert.rejects(
          () =>
            withWorkspaceBundleLock(
              async () => 'nested',
              {
                lockPath,
                heldLockPath: differentLockPath,
                signal: AbortSignal.timeout(60),
                timeoutMs: 60,
                pollIntervalMs: 10,
                staleAfterMs: 1_000,
              },
            ),
          (error) => error?.name === 'TimeoutError',
        );
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock does not honor an inherited token when the lock file is absent', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-stale-token-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let observedInherited = null;
    let lockPresentInsideFn = null;

    const result = await withWorkspaceBundleLock(
      async ({ inherited }) => {
        observedInherited = inherited;
        lockPresentInsideFn = existsSync(lockPath);
        return 'ran';
      },
      {
        // Matching token, but no parent actually holds the lock (file absent).
        lockPath,
        heldLockPath: lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    assert.equal(result, 'ran');
    assert.equal(observedInherited, false, 'a stale token with no live lock must not bypass acquisition');
    assert.equal(lockPresentInsideFn, true, 'the caller must acquire its own lock when none is held');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLockSync uses the shared workspace bundle lock owner format', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-sync-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let observedOwner = null;

    const result = withWorkspaceBundleLockSync(
      () => {
        observedOwner = JSON.parse(readFileSync(lockPath, 'utf8'));
        return 'ok';
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
        readProcessInstanceFingerprintSyncImpl: () => 'test-process-instance',
      },
    );

    assert.equal(result, 'ok');
    assert.equal(observedOwner.pid, process.pid);
    assert.equal(typeof observedOwner.createdAtMs, 'number');
    assert.equal(typeof observedOwner.processInstanceFingerprint, 'string');
    assert.notEqual(observedOwner.processInstanceFingerprint, '');
    assert.equal(typeof observedOwner.token, 'string');
    assert.notEqual(observedOwner.token, '');
    if (process.platform === 'linux') {
      assert.equal(observedOwner.processPidNamespace, readlinkSync('/proc/self/ns/pid'));
    }
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks preserve a fresh workspace-visible heartbeat when pid liveness is foreign', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-foreign-pid-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const owner = {
      pid: 42,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'foreign-owner',
      processInstanceFingerprint: 'foreign-incarnation',
    };
    const ownerRaw = JSON.stringify(owner);
    writeFileSync(lockPath, ownerRaw, 'utf8');
    let entered = false;

    assertHealthyWorkspaceLockKeepsWaiting(
        () => { entered = true; },
        {
          lockPath,
          timeoutMs: 40,
          pollIntervalMs: 5,
          staleAfterMs: 60_000,
          isRunningPidImpl: () => false,
          readProcessInstanceFingerprintSyncImpl: () => 'different-local-incarnation',
        },
    );
    assert.equal(entered, false);
    assert.equal(readFileSync(lockPath, 'utf8'), ownerRaw);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock heartbeat survives a blocked owner event loop across PID namespaces', {
  skip: process.platform !== 'linux',
}, async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-blocked-owner-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const enteredPath = join(tempRoot, 'owner-entered');
    const finishedPath = join(tempRoot, 'owner-finished');
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const script = `
import { writeFileSync } from 'node:fs';
import { withWorkspaceBundleLockSync } from ${JSON.stringify(moduleUrl)};
withWorkspaceBundleLockSync(() => {
  writeFileSync(${JSON.stringify(enteredPath)}, 'ready\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
  writeFileSync(${JSON.stringify(finishedPath)}, 'finished\\n');
}, {
  lockPath: ${JSON.stringify(lockPath)},
  timeoutMs: 1_000,
  staleAfterMs: 100,
});
`;
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
      stdio: 'ignore',
    });
    await waitForCondition(() => existsSync(enteredPath), 'blocked lock owner');
    const foreignNamespaceOwner = JSON.parse(readFileSync(lockPath, 'utf8'));
    foreignNamespaceOwner.processPidNamespace = `${readlinkSync('/proc/self/ns/pid')}-foreign`;
    writeFileSync(lockPath, JSON.stringify(foreignNamespaceOwner), 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 250));
    const refreshedOwner = JSON.parse(readFileSync(lockPath, 'utf8'));
    assert.ok(
      Date.now() - refreshedOwner.updatedAtMs < 100,
      'the independent heartbeat must keep the blocked owner lease fresh',
    );
    let contenderEntered = false;

    withWorkspaceBundleLockSync(
        () => {
          assert.equal(existsSync(finishedPath), true, 'the healthy owner must finish before contender admission');
          contenderEntered = true;
        },
        {
          lockPath,
          timeoutMs: 80,
          pollIntervalMs: 5,
          staleAfterMs: 100,
          isRunningPidImpl: () => true,
          readProcessInstanceFingerprintSyncImpl: () => 'foreign-namespace-incarnation',
        },
    );
    assert.equal(contenderEntered, true);
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`blocked lock owner exited code=${String(code)} signal=${String(signal)}`));
      });
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock fallback heartbeat cannot overwrite a successor installed mid-refresh', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-fallback-heartbeat-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const retiredPath = join(tempRoot, 'retired-owner.lock');
    const successorRaw = JSON.stringify({
      pid: 42,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'successor-owner',
      processInstanceFingerprint: 'successor-incarnation',
    });
    let replaced = false;

    await withWorkspaceBundleLock(
      async () => {
        await waitForCondition(() => replaced, 'fallback heartbeat', 1_000);
        assert.equal(readFileSync(lockPath, 'utf8'), successorRaw);
      },
      {
        lockPath,
        timeoutMs: 2_000,
        staleAfterMs: 100,
        startWorkspaceLockHeartbeatImpl: () => null,
        beforeWorkspaceLockHeartbeatWriteImpl: () => {
          if (replaced) return;
          replaced = true;
          renameSync(lockPath, retiredPath);
          writeFileSync(lockPath, successorRaw, 'utf8');
        },
      },
    );
    assert.equal(readFileSync(lockPath, 'utf8'), successorRaw);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks reclaim a fresh authenticated dead owner in the same Linux PID namespace', {
  skip: process.platform !== 'linux',
}, async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-same-pid-namespace-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFileSync(lockPath, JSON.stringify({
      pid: 42,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'dead-owner',
      processInstanceFingerprint: 'dead-incarnation',
      processMachineId: readFileSync('/etc/machine-id', 'utf8').trim(),
      processBootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
      processPidNamespace: readlinkSync('/proc/self/ns/pid'),
    }), 'utf8');

    let entered = false;
    const result = await withWorkspaceBundleLock(
      async () => {
        entered = true;
        return 'reclaimed';
      },
      {
        lockPath,
        timeoutMs: 100,
        pollIntervalMs: 5,
        staleAfterMs: 60_000,
        isRunningPidImpl: () => false,
      },
    );

    assert.equal(result, 'reclaimed');
    assert.equal(entered, true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace publication recovers a real unreaped owner in its own PID namespace', {
  skip: process.platform !== 'linux', timeout: 10000,
}, async context => {
  const root = mkdtempSync(join(tmpdir(), 'happier-workspace-zombie-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const lockPath = join(root, 'publication.lock');
  const releasePath = join(root, 'release-parent');
  const ownerScript = `import {withWorkspaceBundleLock} from ${JSON.stringify(new URL('./workspaceBundleLock.mjs', import.meta.url).href)};
    process.stdin.once('data',()=>process.exit(0));
    await withWorkspaceBundleLock(async()=>{process.stdout.write('held');await new Promise(()=>{});},{lockPath:process.argv[1]});`;
  // Keep only the owned fixture parent from reaping its exited child. The
  // kernel reports Z while signal 0 and the incarnation fingerprint still match.
  const parentScript = `import {spawn} from 'node:child_process';import {existsSync} from 'node:fs';
    const child=spawn(process.execPath,['--input-type=module','-e',${JSON.stringify(ownerScript)},process.argv[1]],{stdio:['pipe','pipe','inherit']});
    child.stdout.once('data',()=>{process.stdout.write(String(child.pid)+'\\n');child.stdin.end('exit');
      const state=new Int32Array(new SharedArrayBuffer(4));
      while(!existsSync(process.argv[2]))Atomics.wait(state,0,0,10);});`;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', parentScript, lockPath, releasePath],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(parent, 'close');
  try {
    const [chunk] = await once(parent.stdout, 'data', { signal: context.signal });
    const pid = Number(String(chunk).trim());
    while (true) {
      context.signal.throwIfAborted();
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (stat.slice(stat.lastIndexOf(') ') + 2).startsWith('Z ')) break;
      await delay(5, undefined, { signal: context.signal });
    }
    assert.doesNotThrow(() => process.kill(pid, 0));
    assert.equal(await withWorkspaceBundleLock(async () => 'recovered', { lockPath, wait: false }), 'recovered');
    assert.equal(existsSync(lockPath), false);
  } finally {
    writeFileSync(releasePath, 'release');
    assert.equal((await exited)[0], 0, 'the fixture parent must resume and reap its child');
  }
});

test('workspace bundle locks preserve a fresh authenticated owner in another Linux PID namespace', {
  skip: process.platform !== 'linux',
}, () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-other-pid-namespace-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const ownerRaw = JSON.stringify({
      pid: 42,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'foreign-owner',
      processMachineId: readFileSync('/etc/machine-id', 'utf8').trim(),
      processBootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
      processPidNamespace: `${readlinkSync('/proc/self/ns/pid')}-foreign`,
    });
    writeFileSync(lockPath, ownerRaw, 'utf8');
    let entered = false;

    assertHealthyWorkspaceLockKeepsWaiting(
        () => { entered = true; },
        {
          lockPath,
          timeoutMs: 40,
          pollIntervalMs: 5,
          staleAfterMs: 60_000,
          isRunningPidImpl: () => true,
        },
    );
    assert.equal(entered, false);
    assert.equal(readFileSync(lockPath, 'utf8'), ownerRaw);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks reclaim an expired owner from another Linux PID namespace even when local pid facts collide', {
  skip: process.platform !== 'linux',
}, () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-expired-other-pid-namespace-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const expiredAtMs = Date.now() - 120_000;
    writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      createdAtMs: expiredAtMs,
      updatedAtMs: expiredAtMs,
      token: 'foreign-owner',
      processInstanceFingerprint: 'colliding-incarnation',
      processMachineId: readFileSync('/etc/machine-id', 'utf8').trim(),
      processBootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
      processPidNamespace: `${readlinkSync('/proc/self/ns/pid')}-foreign`,
    }), 'utf8');

    const result = withWorkspaceBundleLockSync(
      () => 'reclaimed',
      {
        lockPath,
        timeoutMs: 100,
        pollIntervalMs: 5,
        staleAfterMs: 60_000,
        isRunningPidImpl: () => true,
        readProcessInstanceFingerprintSyncImpl: () => 'colliding-incarnation',
      },
    );

    assert.equal(result, 'reclaimed');
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks reclaim an expired owner from another Linux host even when local pid facts collide', {
  skip: process.platform !== 'linux',
}, () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-expired-other-host-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const expiredAtMs = Date.now() - 120_000;
    writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      createdAtMs: expiredAtMs,
      updatedAtMs: expiredAtMs,
      token: 'foreign-owner',
      processInstanceFingerprint: 'colliding-incarnation',
      processMachineId: `${readFileSync('/etc/machine-id', 'utf8').trim()}-foreign`,
      processBootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
      processPidNamespace: readlinkSync('/proc/self/ns/pid'),
    }), 'utf8');

    const result = withWorkspaceBundleLockSync(
      () => 'reclaimed',
      {
        lockPath,
        timeoutMs: 100,
        pollIntervalMs: 5,
        staleAfterMs: 60_000,
        isRunningPidImpl: () => true,
        readProcessInstanceFingerprintSyncImpl: () => 'colliding-incarnation',
      },
    );

    assert.equal(result, 'reclaimed');
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

const DARWIN_HOST_IDENTITY = Object.freeze({
  machineId: 'darwin:564D1B84-1C2D-4E5F-8A9B-0C1D2E3F4A5B',
  bootId: null,
  pidNamespace: null,
  pidNamespaced: false,
});

function writeFreshDarwinOwner(lockPath, processMachineId) {
  const ownerRaw = JSON.stringify({
    pid: 42,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
    token: 'darwin-owner',
    processInstanceFingerprint: 'darwin-ps:Sun Sep 27 08:04:31 2026',
    processMachineId,
  });
  writeFileSync(lockPath, ownerRaw, 'utf8');
  return ownerRaw;
}

test('workspace bundle locks reclaim a fresh authenticated owner that died on the same non-Linux host', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-same-darwin-host-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFreshDarwinOwner(lockPath, DARWIN_HOST_IDENTITY.machineId);

    const result = await withWorkspaceBundleLock(
      async () => 'reclaimed',
      {
        lockPath,
        timeoutMs: 100,
        pollIntervalMs: 5,
        staleAfterMs: 60_000,
        readProcessHostIdentityImpl: () => DARWIN_HOST_IDENTITY,
        isRunningPidImpl: () => false,
      },
    );

    assert.equal(result, 'reclaimed');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks keep a fresh same non-Linux host owner whose live pid fingerprint differs', () => {
  // darwin `ps lstart` fingerprints vary with TZ/LC_TIME, so a mismatch for a running pid cannot
  // prove the owner dead while its heartbeat is fresh.
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-same-darwin-host-live-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const ownerRaw = writeFreshDarwinOwner(lockPath, DARWIN_HOST_IDENTITY.machineId);
    let entered = false;

    assertHealthyWorkspaceLockKeepsWaiting(
        () => { entered = true; },
        {
          lockPath,
          timeoutMs: 40,
          pollIntervalMs: 5,
          staleAfterMs: 60_000,
          readProcessHostIdentityImpl: () => DARWIN_HOST_IDENTITY,
          isRunningPidImpl: () => true,
          readProcessInstanceFingerprintSyncImpl: () => 'darwin-ps:Sun Sep 27 06:04:31 2026',
        },
    );
    assert.equal(entered, false);
    assert.equal(readFileSync(lockPath, 'utf8'), ownerRaw);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks preserve a fresh owner from another non-Linux host despite dead local pid facts', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-other-darwin-host-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const ownerRaw = writeFreshDarwinOwner(lockPath, 'darwin:0F0F0F0F-1C2D-4E5F-8A9B-0C1D2E3F4A5B');
    let entered = false;

    assertHealthyWorkspaceLockKeepsWaiting(
        () => { entered = true; },
        {
          lockPath,
          timeoutMs: 40,
          pollIntervalMs: 5,
          staleAfterMs: 60_000,
          readProcessHostIdentityImpl: () => DARWIN_HOST_IDENTITY,
          isRunningPidImpl: () => false,
        },
    );
    assert.equal(entered, false);
    assert.equal(readFileSync(lockPath, 'utf8'), ownerRaw);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock owners record the portable host identity', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-host-identity-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const observedOwner = withWorkspaceBundleLockSync(
      () => JSON.parse(readFileSync(lockPath, 'utf8')),
      {
        lockPath,
        timeoutMs: 2_000,
        staleAfterMs: 1_000,
        readProcessHostIdentityImpl: () => DARWIN_HOST_IDENTITY,
      },
    );

    assert.equal(observedOwner.processMachineId, DARWIN_HOST_IDENTITY.machineId);
    assert.equal('processBootId' in observedOwner, false);
    assert.equal('processPidNamespace' in observedOwner, false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock owners can fence publication after losing the lock', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-publication-fence-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const successorRaw = JSON.stringify({
      pid: 42,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      token: 'successor-owner',
      processInstanceFingerprint: 'successor-incarnation',
    });

    assert.throws(
      () => withWorkspaceBundleLockSync(
        ({ assertOwned }) => {
          writeFileSync(lockPath, successorRaw, 'utf8');
          assertOwned();
        },
        { lockPath },
      ),
      /lost workspace bundle lock ownership/i,
    );
    assert.equal(readFileSync(lockPath, 'utf8'), successorRaw);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks reclaim a reused live pid only when the exact process incarnation differs', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-reused-pid-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now() - 120_000,
      updatedAtMs: Date.now() - 120_000,
      token: 'predecessor-token',
      processInstanceFingerprint: 'old-incarnation',
    }), 'utf8');

    const result = withWorkspaceBundleLockSync(
      () => 'acquired',
      {
        lockPath,
        timeoutMs: 100,
        pollIntervalMs: 5,
        staleAfterMs: 60_000,
        readProcessInstanceFingerprintSyncImpl: () => 'current-incarnation',
      },
    );

    assert.equal(result, 'acquired');
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks re-observe a matching live pid before reclaiming its replacement incarnation', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-reused-pid-during-wait-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now() - 120_000,
      updatedAtMs: Date.now() - 120_000,
      token: 'incumbent-token',
      processInstanceFingerprint: 'incumbent-incarnation',
    }), 'utf8');

    let observationCount = 0;
    let replacementObserved = false;
    let incumbentReplaced = false;
    const result = withWorkspaceBundleLockSync(
      () => 'acquired',
      {
        lockPath,
        timeoutMs: 200,
        pollIntervalMs: 5,
        staleAfterMs: 60_000,
        isRunningPidImpl: () => true,
        readProcessInstanceFingerprintSyncImpl: () => {
          observationCount += 1;
          if (observationCount === 1) return 'claimant-incarnation';
          if (!incumbentReplaced) return 'incumbent-incarnation';
          replacementObserved = true;
          return 'replacement-incarnation';
        },
        onWait: () => {
          incumbentReplaced = true;
        },
      },
    );

    assert.equal(result, 'acquired');
    assert.equal(incumbentReplaced, true);
    assert.equal(replacementObserved, true);
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks preserve initialization grace past the contention budget before reclaiming an empty owner', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-initializing-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const startedAt = Date.now();
    writeFileSync(lockPath, '', 'utf8');

    const result = withWorkspaceBundleLockSync(() => {
      assert.ok(Date.now() - startedAt >= 1_000, 'must not reclaim during initialization grace');
      return 'acquired';
    }, {
      lockPath,
      timeoutMs: 30,
      pollIntervalMs: 5,
      staleAfterMs: 60_000,
      initializationGraceMs: 1_000,
    });
    assert.equal(result, 'acquired');
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks reclaim a stable partial owner after the initialization window', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-partial-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFileSync(lockPath, '{"pid":', 'utf8');
    const old = new Date(Date.now() - 2_000);
    utimesSync(lockPath, old, old);

    const result = withWorkspaceBundleLockSync(() => 'acquired', {
      lockPath,
      timeoutMs: 100,
      pollIntervalMs: 5,
      staleAfterMs: 60_000,
      initializationGraceMs: 50,
    });
    assert.equal(result, 'acquired');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock protection completes before owner content is written', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-protection-order-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let protectionCalls = 0;

    withWorkspaceBundleLockSync(
      () => {
        assert.notEqual(readFileSync(lockPath, 'utf8'), '');
      },
      {
        lockPath,
        protectLockFileImpl: (path) => {
          protectionCalls += 1;
          assert.equal(path, lockPath);
          assert.equal(readFileSync(lockPath, 'utf8'), '');
        },
      },
    );

    assert.equal(protectionCalls, 1);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock applies the Windows DACL before writing owner content', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-windows-dacl-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const calls = [];
    withWorkspaceBundleLockSync(
      () => {
        assert.notEqual(readFileSync(lockPath, 'utf8'), '');
      },
      {
        lockPath,
        platform: 'win32',
        env: { username: 'alice', SystemRoot: 'C:\\Windows', PATH: '' },
        readProcessInstanceFingerprintSyncImpl: () => 'win32-cim:current',
        spawnSyncImpl: (command, args, spawnOptions) => {
          calls.push({ command, args, shell: spawnOptions?.shell });
          assert.equal(readFileSync(lockPath, 'utf8'), '');
          return { status: 0, signal: null, stdout: '', stderr: '' };
        },
      },
    );
    assert.deepEqual(calls, [{
      command: 'C:\\Windows\\System32\\icacls.exe',
      args: [lockPath, '/inheritance:r', '/grant:r', 'alice:(F)'],
      shell: false,
    }]);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock resolves Windows system roots case-insensitively with WINDIR fallback', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-windows-root-'));
  try {
    const cases = [
      {
        lockPath: join(tempRoot, 'system-root.lock'),
        env: { USERNAME: 'alice', sYsTeMrOoT: 'C:\\Windows', PATH: '' },
        expectedCommand: 'C:\\Windows\\System32\\icacls.exe',
      },
      {
        lockPath: join(tempRoot, 'windir.lock'),
        env: { USERNAME: 'alice', wInDiR: 'D:\\Windows', PATH: '' },
        expectedCommand: 'D:\\Windows\\System32\\icacls.exe',
      },
    ];

    for (const { lockPath, env, expectedCommand } of cases) {
      let command = null;
      withWorkspaceBundleLockSync(
        () => {
          assert.notEqual(readFileSync(lockPath, 'utf8'), '');
        },
        {
          lockPath,
          platform: 'win32',
          env,
          readProcessInstanceFingerprintSyncImpl: () => 'win32-cim:current',
          spawnSyncImpl: (value, args) => {
            command = value;
            assert.equal(readFileSync(args[0], 'utf8'), '');
            return { status: 0, signal: null, stdout: '', stderr: '' };
          },
        },
      );
      assert.equal(command, expectedCommand);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks fail closed when Windows DACL protection cannot run', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-windows-protection-failure-'));
  try {
    const missingRootLockPath = join(tempRoot, 'missing-root.lock');
    let missingRootSpawned = false;
    assert.throws(
      () => withWorkspaceBundleLockSync(() => 'must not run', {
        lockPath: missingRootLockPath,
        platform: 'win32',
        env: { USERNAME: 'alice', PATH: '' },
        readProcessInstanceFingerprintSyncImpl: () => 'win32-cim:current',
        spawnSyncImpl: () => {
          missingRootSpawned = true;
          return { status: 0, signal: null, stdout: '', stderr: '' };
        },
      }),
      /absolute Windows system root/,
    );
    assert.equal(missingRootSpawned, false);
    assert.equal(existsSync(missingRootLockPath), false);

    const failureCases = [
      {
        lockPath: join(tempRoot, 'spawn-error.lock'),
        result: { error: new Error('spawn ENOENT'), status: null, signal: null, stdout: '', stderr: '' },
      },
      {
        lockPath: join(tempRoot, 'nonzero.lock'),
        result: { status: 5, signal: null, stdout: '', stderr: 'access denied' },
      },
    ];
    for (const { lockPath, result } of failureCases) {
      assert.throws(
        () => withWorkspaceBundleLockSync(() => 'must not run', {
          lockPath,
          platform: 'win32',
          env: { USERNAME: 'alice', SystemRoot: 'C:\\Windows', PATH: '' },
          readProcessInstanceFingerprintSyncImpl: () => 'win32-cim:current',
          spawnSyncImpl: () => result,
        }),
        /Failed to protect workspace bundle lock/,
      );
      assert.equal(existsSync(lockPath), false);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock applies the Windows DACL before writing priority claim content', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-windows-dacl-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    const protectedPaths = [];
    const options = {
      lockPath,
      timeoutMs: 2_000,
      pollIntervalMs: 5,
      staleAfterMs: 5_000,
      platform: 'win32',
      env: { USERNAME: 'alice', SystemRoot: 'C:\\Windows', PATH: '' },
      readProcessInstanceFingerprintSyncImpl: () => 'win32-cim:current',
      spawnSyncImpl: (_command, args) => {
        const path = args[0];
        protectedPaths.push(path);
        assert.equal(readFileSync(path, 'utf8'), '');
        return { status: 0, signal: null, stdout: '', stderr: '' };
      },
    };
    let contender;
    await withWorkspaceBundleLock(
      async () => {
        contender = withWorkspaceBundleLock(async () => 'contender', options);
        await waitForCondition(() => existsSync(claimPath), 'Windows priority claim');
      },
      options,
    );
    assert.equal(await contender, 'contender');
    assert.equal(protectedPaths.includes(claimPath), true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle lock priority claims fail closed and clean up when protection fails', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-claim-protection-failure-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const claimPath = `${lockPath}.priority-claim`;
    await withWorkspaceBundleLock(
      async () => {
        await assert.rejects(
          () => withWorkspaceBundleLock(
            async () => 'must not run',
            {
              lockPath,
              timeoutMs: 200,
              pollIntervalMs: 5,
              protectLockFileImpl: (path) => {
                if (path === claimPath) throw new Error('claim protection failed');
              },
            },
          ),
          /claim protection failed/,
        );
        assert.equal(existsSync(claimPath), false);
      },
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 5 },
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks fail closed and clean up when pre-content protection fails', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-protection-failure-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    assert.throws(
      () => withWorkspaceBundleLockSync(() => 'must not run', {
        lockPath,
        protectLockFileImpl: () => {
          throw new Error('lock protection failed');
        },
      }),
      /lock protection failed/,
    );
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks clean up when the initial owner write fails', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-owner-write-'));
  try {
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const asyncLockPath = join(tempRoot, 'async.lock');
    const syncLockPath = join(tempRoot, 'sync.lock');
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const originalWriteFileSync = fs.writeFileSync;
fs.writeFileSync = function patchedWriteFileSync(path, ...args) {
  if (typeof path === 'number') {
    const error = new Error('ENOSPC');
    error.code = 'ENOSPC';
    throw error;
  }
  return originalWriteFileSync.call(this, path, ...args);
};
syncBuiltinESMExports();

const { withWorkspaceBundleLock, withWorkspaceBundleLockSync } = await import(${JSON.stringify(moduleUrl)});
const asyncLockPath = ${JSON.stringify(asyncLockPath)};
const syncLockPath = ${JSON.stringify(syncLockPath)};

await assert.rejects(
  () => withWorkspaceBundleLock(async () => undefined, { lockPath: asyncLockPath }),
  /ENOSPC/,
);
assert.equal(fs.existsSync(asyncLockPath), false);

assert.throws(
  () => withWorkspaceBundleLockSync(() => undefined, { lockPath: syncLockPath }),
  /ENOSPC/,
);
assert.equal(fs.existsSync(syncLockPath), false);
`;

    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('workspace bundle locks wait and time out when an existing owner file is unreadable', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-unreadable-'));
  try {
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const lockPath = join(tempRoot, 'unreadable.lock');
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, createdAtMs: Date.now() }), 'utf8');
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const lockPath = ${JSON.stringify(lockPath)};
const originalReadFileSync = fs.readFileSync;
fs.readFileSync = function patchedReadFileSync(path, ...args) {
  if (String(path) === lockPath) {
    const error = new Error('EACCES');
    error.code = 'EACCES';
    throw error;
  }
  return originalReadFileSync.call(this, path, ...args);
};
syncBuiltinESMExports();

const { withWorkspaceBundleLock } = await import(${JSON.stringify(moduleUrl)});
let entered = false;
const startedAt = Date.now();
await assert.rejects(
  () => withWorkspaceBundleLock(
    async () => { entered = true; },
    { lockPath, timeoutMs: 60, pollIntervalMs: 10, staleAfterMs: 1 },
  ),
  /Timed out waiting for workspace bundle lock/,
);
assert.equal(entered, false);
assert.ok(Date.now() - startedAt >= 50);
`;

    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 2_000,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

for (const ownerPid of [process.pid, 1]) test(`withWorkspaceBundleLock does not reclaim an old lock while owner ${ownerPid === 1 ? 'PID1' : 'process'} is alive`, async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-live-owner-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const owner = { pid: ownerPid, createdAtMs: Date.now() - 60_000 };
    writeFileSync(lockPath, JSON.stringify(owner), 'utf8');
    let enteredCriticalSection = false;

    await assert.rejects(
      () =>
        withWorkspaceBundleLock(
          async () => {
            enteredCriticalSection = true;
          },
          {
            lockPath,
            timeoutMs: 60,
            pollIntervalMs: 10,
            staleAfterMs: 10,
          },
        ),
      /Timed out waiting for workspace bundle lock/,
    );

    assert.equal(enteredCriticalSection, false);
    assert.deepEqual(JSON.parse(readFileSync(lockPath, 'utf8')), owner);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock does not remove a successor owner lock while reclaiming a stale lock', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-successor-'));
  try {
    const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const script = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const lockPath = ${JSON.stringify(lockPath)};
const staleOwner = { pid: 999999, createdAtMs: Date.now() };
const successorOwner = { pid: process.pid, createdAtMs: Date.now() };

fs.writeFileSync(lockPath, JSON.stringify(staleOwner), 'utf8');

const originalRenameSync = fs.renameSync;
const originalUnlinkSync = fs.unlinkSync;
let injectedSuccessor = false;

function injectSuccessorOwner(path) {
  if (String(path) !== lockPath || injectedSuccessor) return;
  injectedSuccessor = true;
  fs.writeFileSync(lockPath, JSON.stringify(successorOwner), 'utf8');
}

fs.renameSync = function patchedRenameSync(from, to) {
  injectSuccessorOwner(from);
  return originalRenameSync.call(this, from, to);
};

fs.unlinkSync = function patchedUnlinkSync(path) {
  injectSuccessorOwner(path);
  return originalUnlinkSync.call(this, path);
};

syncBuiltinESMExports();

const { withWorkspaceBundleLock } = await import(${JSON.stringify(moduleUrl)});
let enteredCriticalSection = false;

await assert.rejects(
  () =>
    withWorkspaceBundleLock(
      async () => {
        enteredCriticalSection = true;
      },
      {
        lockPath,
        timeoutMs: 80,
        pollIntervalMs: 10,
        staleAfterMs: 120_000,
      },
    ),
  /Timed out waiting for workspace bundle lock/,
);

assert.equal(injectedSuccessor, true);
assert.equal(enteredCriticalSection, false);
const owner = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
assert.equal(owner.pid, successorOwner.pid);
assert.equal(owner.createdAtMs, successorOwner.createdAtMs);
`;

    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 10_000,
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock fails closed and preserves a successor when quarantine recovery fails', () => {
  const result = runWorkspaceQuarantineReadFailureCase('async');
  assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
});

test('withWorkspaceBundleLockSync fails closed and preserves a successor when quarantine recovery fails', () => {
  const result = runWorkspaceQuarantineReadFailureCase('sync');
  assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
});

test('withWorkspaceBundleLock retires multiple proven-dead retained locks before acquiring', async () => {
  await runRetainedHistoryCase('async', { includeInconclusiveOwner: false });
});

test('withWorkspaceBundleLockSync retires multiple proven-dead retained locks before acquiring', async () => {
  await runRetainedHistoryCase('sync', { includeInconclusiveOwner: false });
});

test('withWorkspaceBundleLock retires stale history and restores one inconclusive retained owner', async () => {
  await runRetainedHistoryCase('async', { includeInconclusiveOwner: true });
});

test('withWorkspaceBundleLockSync retires stale history and restores one inconclusive retained owner', async () => {
  await runRetainedHistoryCase('sync', { includeInconclusiveOwner: true });
});

test('withWorkspaceBundleLock restores the newest duplicate snapshot for one authenticated owner', async () => {
  await runDuplicateRetainedOwnerCase('async');
});

test('withWorkspaceBundleLockSync restores the newest duplicate snapshot for one authenticated owner', async () => {
  await runDuplicateRetainedOwnerCase('sync');
});

test('withWorkspaceBundleLock keeps distinct authenticated retained owners ambiguous', async () => {
  await runDistinctRetainedOwnerCase('async');
});

test('withWorkspaceBundleLockSync keeps distinct authenticated retained owners ambiguous', async () => {
  await runDistinctRetainedOwnerCase('sync');
});

test('withWorkspaceBundleLock revalidates retained owners after create and preserves a successor', () => {
  const result = runPostCreateRetainedRaceCase('async');
  assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
});

test('withWorkspaceBundleLockSync revalidates retained owners after create and preserves a successor', () => {
  const result = runPostCreateRetainedRaceCase('sync');
  assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
});

test('withWorkspaceBundleLock stale-history retirement preserves replacement bytes', () => {
  const result = runRetainedHistoryReplacementCase('async');
  assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
});

test('withWorkspaceBundleLockSync stale-history retirement preserves replacement bytes', () => {
  const result = runRetainedHistoryReplacementCase('sync');
  assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${String(result.signal)}`);
});
