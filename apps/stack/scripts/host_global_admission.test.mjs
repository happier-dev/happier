// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { access, mkdir, readdir } from 'node:fs/promises';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { withPatchedProcessEnv } from './testkit/core/env_scope.mjs';
import { withWorkspaceBundleLock } from '../../../packages/cli-common/workspaceBundleLock.mjs';

// Standalone lock fixtures choose their wait policy explicitly.
withPatchedProcessEnv(test, { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: undefined });

test('in-process workspace resources retain an older publication waiter ahead of a newer publisher', { timeout: 30_000 }, async t => {
  const { withWorkspaceBuildResources } = await import('./utils/proc/workspace_build_admission.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-resource-priority-' });
  const lockPath = fixture.path('publication.lock');
  const order = [];
  let releaseHolder, holderEntered, groupWaiting, newerWaiting;
  const holderReady = new Promise(resolve => { holderEntered = resolve; });
  const groupQueued = new Promise(resolve => { groupWaiting = resolve; });
  const newerQueued = new Promise(resolve => { newerWaiting = resolve; });
  // Logging is an OS-output boundary: observe the real first refused attempt,
  // without replacing the acquisition or preference policy being exercised.
  t.mock.method(console, 'error', value => { if (String(value).includes(lockPath)) groupWaiting(); });
  const holder = withWorkspaceBundleLock(async () => {
    holderEntered();
    await new Promise(resolve => { releaseHolder = resolve; });
  }, { lockPath });
  await holderReady;
  let older, newer;
  try {
    older = withWorkspaceBuildResources({ locks: [{ path: lockPath }] }, () => { order.push('older'); });
    await Promise.race([groupQueued, older.then(() => { throw new Error('older group entered before its held lease was released'); })]);
    newer = withWorkspaceBundleLock(() => { order.push('newer'); }, {
      lockPath, onWait: () => newerWaiting(),
    });
    await Promise.race([newerQueued, newer.then(() => { throw new Error('newer publisher entered before its held lease was released'); })]);
    releaseHolder();
    await Promise.all([holder, older, newer]);
    assert.deepEqual(order, ['older', 'newer'],
      'the in-process owner must retain a continuously queued group across nonblocking attempts');
  } finally {
    releaseHolder();
    await Promise.allSettled([holder, older, newer]);
  }
});

test('in-process overlapping resources advance the older group before recurring later-resource publishers', { timeout: 30_000 }, async t => {
  const { withWorkspaceBuildResources } = await import('./utils/proc/workspace_build_admission.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-overlap-priority-' });
  const first = fixture.path('first.lock'), second = fixture.path('second.lock');
  const order = [];
  let clock = Date.now();
  t.mock.method(Date, 'now', () => ++clock);
  let release, entered, queued, newerQueued, oppositeQueued;
  const ready = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { queued = resolve; });
  const newerWaiting = new Promise(resolve => { newerQueued = resolve; });
  const oppositeWaiting = new Promise(resolve => { oppositeQueued = resolve; });
  let refusals = 0;
  t.mock.method(console, 'error', value => {
    if (String(value).includes(second) && ++refusals === 1) queued();
    else if (String(value).includes(second)) oppositeQueued();
  });
  const holder = withWorkspaceBundleLock(async () => { entered(); await new Promise(resolve => { release = resolve; }); }, { lockPath: second });
  await ready;
  let older, opposite, newer, following;
  try {
    older = withWorkspaceBuildResources({ locks: [{ path: first }, { path: second }] }, () => { order.push('older'); });
    await waiting;
    newer = withWorkspaceBundleLock(() => {
      order.push('newer');
      following = withWorkspaceBundleLock(() => { order.push('following'); }, { lockPath: second });
    }, { lockPath: second, onWait: () => newerQueued() });
    await newerWaiting;
    opposite = withWorkspaceBuildResources({ locks: [{ path: second }, { path: first }] }, () => { order.push('opposite'); });
    await oppositeWaiting;
    release();
    await Promise.all([holder, older, opposite, newer]);
    await following;
    assert.equal(order[0], 'older', 'later-resource arrivals cannot repeatedly bypass the continuously waiting group');
    assert.deepEqual(new Set(order), new Set(['older', 'opposite', 'newer', 'following']));
  } finally { release(); await Promise.allSettled([holder, older, opposite, newer, following]); }
});

test('in-process priority permits authenticated publication-holder continuation through a free prerequisite', { timeout: 30_000 }, async t => {
  const { withWorkspaceBuildResources } = await import('./utils/proc/workspace_build_admission.mjs');
  const { withWorkspaceBundleLockSync } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-held-continuation-' });
  const first = fixture.path('first.lock'), second = fixture.path('second.lock');
  let clock = Date.now();
  t.mock.method(Date, 'now', () => ++clock);
  let writerReady, continueWriter, queued;
  const ready = new Promise(resolve => { writerReady = resolve; });
  const resume = new Promise(resolve => { continueWriter = resolve; });
  const waiting = new Promise(resolve => { queued = resolve; });
  t.mock.method(console, 'error', value => { if (String(value).includes(second)) queued(); });
  const order = [];
  const holder = withWorkspaceBundleLock(async ({ heldLockValue }) => {
    writerReady();
    await resume;
    const env = { ...process.env, HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES: JSON.stringify([heldLockValue]) };
    await withWorkspaceBundleLock(() => { order.push('async-continuation'); }, { lockPath: first, env });
    withWorkspaceBundleLockSync(() => { order.push('sync-continuation'); }, { lockPath: first, env });
  }, { lockPath: second });
  await ready;
  const older = withWorkspaceBuildResources({ locks: [{ path: first }, { path: second }] }, () => { order.push('older'); });
  try {
    await waiting;
    // joint-priority-convoy-1106: a group blocked on second must yield the
    // free first resource to unrelated work, without losing its original age.
    await withWorkspaceBundleLock(() => { order.push('unrelated'); }, { lockPath: first });
    continueWriter();
    await Promise.all([holder, older]);
    assert.deepEqual(order, ['unrelated', 'async-continuation', 'sync-continuation', 'older']);
  } finally { continueWriter(); await Promise.allSettled([holder, older]); }
});

test('priority cleanup reconciles concurrent reclaimers against the current anchor', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { createWorkspaceBundleLockPriorityScope, observeWorkspaceBundleLockPriority } =
    await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  for (const outcome of ['removed', 'replaced']) await t.test(outcome, async t => {
    const fixture = await createTempFixture(t, { prefix: 'workspace-priority-reclaim-race-' });
    const lockPath = fixture.path('publication.lock');
    const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    scope.activate();
    const baseline = observeWorkspaceBundleLockPriority(lockPath);
    const anchor = fixture.path((await readdir(fixture.root)).find(name => name.includes('.priority-scope-')));
    const liveRaw = fs.readFileSync(anchor, 'utf8');
    const deadRaw = JSON.stringify({ ...JSON.parse(liveRaw), pid: 2147483647 });
    fs.writeFileSync(anchor, deadRaw);
    const nativeRename = fs.renameSync, nativeUnlink = fs.unlinkSync;
    let peerSnapshot, raced = false, deletions = 0;
    // Re-enter the real reader at the OS rename boundary after the first
    // reader has selected its snapshot. Neither domain policy is stubbed.
    fs.renameSync = (from, to) => {
      if (from === anchor && !raced) {
        raced = true;
        peerSnapshot = observeWorkspaceBundleLockPriority(lockPath);
        if (outcome === 'replaced') fs.writeFileSync(anchor, liveRaw);
      }
      return nativeRename(from, to);
    };
    fs.unlinkSync = path => {
      const staleAnchor = String(path).startsWith(`${anchor}.reclaim-`)
        && fs.readFileSync(path, 'utf8') === deadRaw;
      const result = nativeUnlink(path);
      if (staleAnchor) deletions++;
      return result;
    };
    syncBuiltinESMExports();
    try {
      assert.equal(observeWorkspaceBundleLockPriority(lockPath), outcome === 'replaced' ? baseline : '[]');
      assert.equal(peerSnapshot, '[]', 'the competing reader completed reclamation');
      assert.equal(raced, true);
      assert.equal(deletions, 1, 'the same stale anchor is deleted exactly once');
      if (outcome === 'replaced') assert.equal(fs.readFileSync(anchor, 'utf8'), liveRaw);
    } finally {
      fs.renameSync = nativeRename;
      fs.unlinkSync = nativeUnlink;
      syncBuiltinESMExports();
      scope.dispose();
    }
  });
});

test('priority cleanup suspends after a reclaimer already removed its index', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { createWorkspaceBundleLockPriorityScope, observeWorkspaceBundleLockPriority } =
    await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-priority-index-race-' });
  const first = fixture.path('first.lock'), second = fixture.path('second.lock');
  const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: first }, { path: second }] });
  scope.activate();
  const anchor = fixture.path((await readdir(fixture.root)).find(name => name.includes('.priority-scope-')));
  const nativeUnlink = fs.unlinkSync;
  let raced = false;
  fs.unlinkSync = path => {
    const result = nativeUnlink(path);
    if (String(path).startsWith(`${anchor}.reclaim-`) && !raced) {
      raced = true;
      assert.equal(fs.existsSync(anchor), false, 'anchor withdrawal precedes index retirement');
      const options = { isRunningPidImpl: () => false };
      observeWorkspaceBundleLockPriority(first, options);
      observeWorkspaceBundleLockPriority(second, options);
      assert.deepEqual(fs.readdirSync(fixture.root), [], 'the peer retired both indexes');
    }
    return result;
  };
  syncBuiltinESMExports();
  try {
    assert.doesNotThrow(() => scope.suspend());
    assert.equal(raced, true);
    assert.deepEqual(await readdir(fixture.root), []);
    scope.activate();
    assert.notEqual(observeWorkspaceBundleLockPriority(first), '[]', 'the suspended owner can activate again');
  } finally {
    fs.unlinkSync = nativeUnlink;
    syncBuiltinESMExports();
    scope.dispose();
  }
});

test('priority cleanup preserves replacement records while withdrawing its own scope', async t => {
  const fs = (await import('node:fs')).default;
  const { createWorkspaceBundleLockPriorityScope } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  for (const kind of ['scope', 'waiter']) await t.test(kind, async t => {
    const fixture = await createTempFixture(t, { prefix: 'workspace-priority-withdraw-race-' });
    const lockPath = fixture.path('publication.lock');
    const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    const successor = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    scope.activate();
    const path = fixture.path((await readdir(fixture.root)).find(name => name.includes(`.priority-${kind}-`)));
    successor.activate();
    const successorPath = fixture.path((await readdir(fixture.root)).find(name =>
      name.includes(`.priority-${kind}-`) && fixture.path(name) !== path));
    const successorRaw = fs.readFileSync(successorPath, 'utf8');
    fs.writeFileSync(path, successorRaw);
    try {
      assert.doesNotThrow(() => scope.suspend());
      assert.equal(fs.readFileSync(path, 'utf8'), successorRaw, 'a different owner is never deleted');
      scope.dispose();
    } finally {
      fs.unlinkSync(path);
      scope.dispose();
      successor.dispose();
    }
  });
});

test('priority cleanup finishes when a peer restores the identical quarantined anchor', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { createWorkspaceBundleLockPriorityScope, observeWorkspaceBundleLockPriority } =
    await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  for (const lifecycle of ['withdrawal', 'dead-owner']) await t.test(lifecycle, async t => {
    const fixture = await createTempFixture(t, { prefix: 'workspace-priority-restored-anchor-' });
    const lockPath = fixture.path('publication.lock');
    const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    scope.activate();
    const anchor = fixture.path((await readdir(fixture.root)).find(name => name.includes('.priority-scope-')));
    if (lifecycle === 'dead-owner') {
      const owner = JSON.parse(fs.readFileSync(anchor, 'utf8'));
      fs.writeFileSync(anchor, JSON.stringify({ ...owner, pid: 2147483647 }));
    }
    const nativeRead = fs.readFileSync, nativeRename = fs.renameSync, nativeUnlink = fs.unlinkSync;
    let restored = false, deletions = 0;
    fs.readFileSync = (path, ...args) => {
      if (String(path).startsWith(`${anchor}.reclaim-`) && !restored) {
        restored = true;
        // A peer recovery restores the same inode before the original reclaimer
        // validates it. This is a lost quarantine, not a filesystem refusal.
        nativeRename(path, anchor);
      }
      return nativeRead(path, ...args);
    };
    fs.unlinkSync = path => {
      const result = nativeUnlink(path);
      if (String(path).startsWith(`${anchor}.reclaim-`)) deletions++;
      return result;
    };
    syncBuiltinESMExports();
    try {
      if (lifecycle === 'withdrawal') assert.doesNotThrow(() => scope.suspend());
      else assert.equal(observeWorkspaceBundleLockPriority(lockPath), '[]');
      assert.equal(restored, true);
      assert.equal(deletions, 1, 'the restored anchor is reclaimed exactly once');
      assert.equal(fs.existsSync(anchor), false);
    } finally {
      fs.readFileSync = nativeRead;
      fs.unlinkSync = nativeUnlink;
      syncBuiltinESMExports();
      scope.dispose();
    }
    assert.deepEqual(await readdir(fixture.root), []);
  });
});

test('priority cleanup still refuses a genuinely failed removal of its unchanged record', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { createWorkspaceBundleLockPriorityScope } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  for (const kind of ['scope', 'waiter']) await t.test(kind, async t => {
    const fixture = await createTempFixture(t, { prefix: 'workspace-priority-cleanup-failure-' });
    const lockPath = fixture.path('publication.lock');
    const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    scope.activate();
    const path = fixture.path((await readdir(fixture.root)).find(name => name.includes(`.priority-${kind}-`)));
    const raw = fs.readFileSync(path, 'utf8');
    const nativeRead = fs.readFileSync;
    let failed = false;
    fs.readFileSync = (target, ...args) => {
      if (String(target).startsWith(`${path}.reclaim-`) && !failed) {
        failed = true;
        throw Object.assign(new Error('fixture read denied'), { code: 'EACCES' });
      }
      return nativeRead(target, ...args);
    };
    syncBuiltinESMExports();
    try {
      // Continuation brief requires the originating filesystem cause rather
      // than a generic pending error; refusal and owner preservation still hold.
      assert.throws(() => scope.suspend(), error => {
        assert.equal(error.code, 'EWORKSPACEBUNDLELOCKCLEANUP');
        assert.equal(error.operation, 'read-quarantine');
        assert.equal(error.path, path);
        assert.equal(error.cause?.code, 'EACCES');
        return true;
      });
      assert.equal(failed, true);
      assert.equal(fs.readFileSync(path, 'utf8'), raw);
      if (kind === 'scope') assert.equal(fs.readdirSync(fixture.root).length, 2,
        'a failed anchor withdrawal leaves its index intact');
    } finally {
      fs.readFileSync = nativeRead;
      syncBuiltinESMExports();
      scope.dispose();
    }
    assert.deepEqual(await readdir(fixture.root), []);
  });
});

test('priority cleanup settles a concurrent multi-package batch when peer readers restore withdrawing anchors', { timeout: 30_000 }, async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { withWorkspaceBuildResources } = await import('./utils/proc/workspace_build_admission.mjs');
  const { observeWorkspaceBundleLockPriority } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-priority-multi-package-' });
  let clock = Date.now();
  t.mock.method(Date, 'now', () => ++clock);
  const paths = ['brand', 'protocol', 'release-runtime'].map(name => fixture.path(`${name}.lock`));
  const groups = [[paths[0], paths[1]], [paths[1], paths[2]], [paths[2], paths[0]]];
  const nativeUnlink = fs.unlinkSync, nativeRead = fs.readFileSync;
  const restored = new Set();
  const published = [];
  let indexesRetired = 0;
  fs.unlinkSync = path => {
    const target = String(path);
    if (target.includes('.priority-scope-') && target.includes('.reclaim-')) {
      const anchor = target.slice(0, target.indexOf('.reclaim-'));
      if (!restored.has(anchor)) {
        restored.add(anchor);
        assert.equal(fs.existsSync(anchor), false);
        // Schedule competing readers after comparison but before unlink. Real
        // retained-snapshot recovery links the live anchor back into place.
        for (const lockPath of paths) observeWorkspaceBundleLockPriority(lockPath);
        assert.equal(fs.existsSync(anchor), true, 'a peer restored the still-live owner');
      }
    } else if (target.includes('.priority-waiter-') && target.includes('.reclaim-')) {
      const index = JSON.parse(nativeRead(path, 'utf8'));
      const anchor = `${index.priorityAnchorLockPath}.priority-scope-${index.priorityScopeId}`;
      assert.equal(fs.existsSync(anchor), false, 'anchor withdrawal precedes every index retirement');
      indexesRetired++;
    }
    return nativeUnlink(path);
  };
  syncBuiltinESMExports();
  const cancellation = new AbortController();
  const attempts = groups.map((group, index) => withWorkspaceBuildResources({
    locks: group.map(path => ({ path })), signal: cancellation.signal,
  }, () => { published.push(index); }));
  try {
    await Promise.all(attempts);
    assert.deepEqual(published, [0, 1, 2], 'all overlapping package groups retain their admission order');
    assert.equal(restored.size, groups.length, 'each concurrent scope experiences the real recovery race');
    assert.equal(indexesRetired, groups.reduce((total, group) => total + group.length, 0));
    assert.deepEqual(await readdir(fixture.root), [], 'the whole batch retires its anchors, indexes and leases');
  } finally {
    fs.unlinkSync = nativeUnlink;
    syncBuiltinESMExports();
    cancellation.abort(new Error('multi-package fixture finished'));
    await Promise.allSettled(attempts);
  }
});

test('priority cleanup identifies denied rename and quarantine unlink without retiring indexes', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { createWorkspaceBundleLockPriorityScope } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  for (const operation of ['rename', 'unlink-quarantine']) await t.test(operation, async t => {
    const fixture = await createTempFixture(t, { prefix: 'workspace-priority-denied-cleanup-' });
    const lockPath = fixture.path('publication.lock');
    const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
    scope.activate();
    const names = await readdir(fixture.root);
    const anchor = fixture.path(names.find(name => name.includes('.priority-scope-')));
    const index = fixture.path(names.find(name => name.includes('.priority-waiter-')));
    const nativeRename = fs.renameSync, nativeUnlink = fs.unlinkSync;
    const denied = Object.assign(new Error('fixture cleanup denied'), { code: 'EACCES', path: anchor });
    fs.renameSync = (from, to) => {
      if (operation === 'rename' && from === anchor) throw denied;
      return nativeRename(from, to);
    };
    fs.unlinkSync = path => {
      if (operation === 'unlink-quarantine' && String(path).startsWith(`${anchor}.reclaim-`)) throw denied;
      return nativeUnlink(path);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => scope.suspend(), error => {
        if (operation === 'rename') {
          assert.equal(error, denied, 'native rename errors retain their errno and identity');
          return true;
        }
        assert.equal(error.code, 'EWORKSPACEBUNDLELOCKCLEANUP');
        assert.equal(error.operation, operation);
        assert.equal(error.path, anchor);
        assert.equal(error.cause, denied);
        return true;
      });
      assert.equal(fs.existsSync(index), true, 'indexes remain until anchor retirement succeeds');
      assert.equal(fs.readdirSync(fixture.root).length, 2, 'the refused record remains recoverable');
    } finally {
      fs.renameSync = nativeRename;
      fs.unlinkSync = nativeUnlink;
      syncBuiltinESMExports();
      scope.dispose();
    }
    assert.deepEqual(await readdir(fixture.root), [], 'normal owner cleanup resumes after the refusal');
  });
});

test('in-process priority activation is whole-group and suspension retains age without fencing fresh publishers', async t => {
  const { createWorkspaceBundleLockPriorityScope, isWorkspaceBundleLockPriorityChange, observeWorkspaceBundleLockPriority, withWorkspaceBundleLockSync } =
    await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const { basename } = await import('node:path');
  const fixture = await createTempFixture(t, { prefix: 'workspace-priority-lifecycle-' });
  const first = fixture.path('first.lock'), second = fixture.path('second.lock');
  let clock = Date.now();
  t.mock.method(Date, 'now', () => ++clock);
  let fail = true;
  const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: first }, { path: second }],
    protectLockFileImpl(path) {
      const resource = path.startsWith(`${first}.`) ? first : second;
      assert.equal(isWorkspaceBundleLockPriorityChange(resource, basename(path)), false,
        'staging writes cannot trigger all-scope reads before commit');
      if (fail && path.startsWith(`${second}.priority-waiter-`)) {
        assert.equal(observeWorkspaceBundleLockPriority(first), '[]', 'partial indexes confer no preference');
        fail = false;
        throw Object.assign(new Error('fixture protection failure'), { code: 'EACCES' });
      }
    },
  });
  try {
    assert.throws(() => scope.activate(), { code: 'EACCES' });
    assert.deepEqual(await readdir(fixture.root), []);
    const ownBaseline = observeWorkspaceBundleLockPriority(first, { priorityScope: scope });
    scope.activate();
    assert.equal(JSON.parse(observeWorkspaceBundleLockPriority(first))[0][0], JSON.parse(observeWorkspaceBundleLockPriority(second))[0][0]);
    assert.equal(observeWorkspaceBundleLockPriority(first, { priorityScope: scope }), ownBaseline,
      'own activation is absent from the meaningful wait projection');
    assert.notEqual(observeWorkspaceBundleLockPriority(first), ownBaseline,
      'omitting exclusion wiring exposes the own-state delta this control must distinguish');
    const ownNames = await readdir(fixture.root);
    for (const name of ownNames) {
      const resource = name.startsWith('first.lock.') ? first : second;
      assert.equal(isWorkspaceBundleLockPriorityChange(resource, name), true);
      assert.equal(isWorkspaceBundleLockPriorityChange(resource, name, scope), false,
        'own committed index and anchor events cannot trigger meaningful reads');
    }
    const other = createWorkspaceBundleLockPriorityScope({ resources: [{ path: first }] });
    try {
      other.activate();
      assert.notEqual(observeWorkspaceBundleLockPriority(first, { priorityScope: scope }), ownBaseline,
        'another participant remains visible in the same projection');
      for (const name of (await readdir(fixture.root)).filter(name => !ownNames.includes(name))) {
        assert.equal(isWorkspaceBundleLockPriorityChange(first, name, scope), true,
          'another participant still wakes the observer');
      }
    } finally { other.dispose(); }
    assert.equal(observeWorkspaceBundleLockPriority(first, { priorityScope: scope }), ownBaseline);
    scope.suspend();
    assert.equal(observeWorkspaceBundleLockPriority(first, { priorityScope: scope }), ownBaseline,
      'own suspension does not erase an external change or create a self-wake');
    await withWorkspaceBundleLock(() => {}, { lockPath: first });
    scope.activate();
    let waited = false;
    withWorkspaceBundleLockSync(() => {}, { lockPath: first, onWait() { waited = true; scope.suspend(); } });
    assert.equal(waited, true, 'fresh synchronous publishers consume the retained current-source ordering');
  } finally { scope.dispose(); }
  assert.deepEqual(await readdir(fixture.root), []);
});

test('in-process active priority reuse performs no filesystem mutations or publication events', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { createWorkspaceBundleLockPriorityScope, observeWorkspaceBundleLockPriority } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-active-priority-cost-' });
  const lockPath = fixture.path('publication.lock');
  const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
  scope.activate();
  const before = observeWorkspaceBundleLockPriority(lockPath);
  const names = ['writeFileSync', 'writeSync', 'renameSync', 'unlinkSync', 'utimesSync', 'mkdirSync', 'linkSync', 'copyFileSync'];
  const originals = new Map(names.map(name => [name, fs[name]]));
  const originalOpen = fs.openSync;
  let mutations = 0;
  try {
    // Instrument the real filesystem boundary only during this synchronous
    // reuse interval; no domain policy or resource owner is replaced.
    for (const [name, original] of originals) fs[name] = (...args) => { mutations++; return original(...args); };
    fs.openSync = (path, flags, ...args) => {
      if (typeof flags === 'string' ? /[wa]/.test(flags)
        : (flags & (fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND)) !== 0) mutations++;
      return originalOpen(path, flags, ...args);
    };
    syncBuiltinESMExports();
    for (let attempt = 0; attempt < 3; attempt++) scope.activate();
    assert.equal(mutations, 0, 'retrying an active scope writes and emits nothing');
    assert.equal(observeWorkspaceBundleLockPriority(lockPath), before);
  } finally {
    for (const [name, original] of originals) fs[name] = original;
    fs.openSync = originalOpen;
    syncBuiltinESMExports();
    scope.dispose();
  }
  assert.deepEqual(await readdir(fixture.root), []);
});

test('in-process dependency blocking does not retry on its own priority suspension', async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const { basename, sep } = await import('node:path');
  const { isWorkspaceBundleLockPriorityChange } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const { withWorkspaceBuildResources } = await import('./utils/proc/workspace_build_admission.mjs');
  const { resolveDependencyRefreshLockPath, withDependencyRefreshLock } = await import('./utils/proc/dependency_refresh.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-dependency-idle-priority-' });
  const installDir = fixture.path('install');
  await mkdir(installDir);
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.path('stack-home') };
  const dependencyPath = resolveDependencyRefreshLockPath(installDir, env);
  assert.ok(dependencyPath.startsWith(`${fixture.root}${sep}`), 'the dependency writer must be fixture-owned');
  let entered, release;
  const holding = new Promise(resolve => { entered = resolve; });
  const released = new Promise(resolve => { release = resolve; });
  const holder = withDependencyRefreshLock({ installDir, env }, async () => { entered(); await released; });
  await holding;
  const lockPath = fixture.path('publication.lock');
  const cancellation = new AbortController();
  const stopped = new Error('fixture observation complete');
  const originalRename = fs.renameSync;
  let activations = 0;
  let activationsBeforeRelease;
  let dependencyReleaseRequested = false;
  let published = false;
  fs.renameSync = (from, to) => {
    if (String(to).startsWith(`${lockPath}.priority-scope-`)
      && isWorkspaceBundleLockPriorityChange(lockPath, basename(String(to)))
      && ++activations === 2 && !dependencyReleaseRequested) {
      // An immediate self-retry must remain a terminal count assertion even if
      // its microtasks starve the real event-loop cancellation below.
      cancellation.abort(stopped);
    }
    return originalRename(from, to);
  };
  syncBuiltinESMExports();
  t.mock.method(console, 'error', () => { setImmediate(() => {
    activationsBeforeRelease = activations;
    dependencyReleaseRequested = true;
    release();
  }); });
  try {
    let failure;
    try {
      await withWorkspaceBuildResources({
        locks: [{ path: lockPath }, { kind: 'dependency', path: dependencyPath, installDir }],
        env, signal: cancellation.signal,
      }, () => { published = true; });
    } catch (error) { failure = error; }
    assert.equal(activationsBeforeRelease ?? activations, 1,
      'own soft-priority withdrawal is not an external resource change');
    if (failure) throw failure;
    assert.equal(dependencyReleaseRequested && published, true,
      'the same waiting owner observes the real dependency release and publishes');
  } finally {
    fs.renameSync = originalRename;
    syncBuiltinESMExports();
    release();
    await holder;
  }
});

test('in-process malformed soft priority cannot block publication while dead state uses canonical reclamation', { skip: process.platform !== 'linux' }, async t => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { createWorkspaceBundleLockPriorityScope, observeWorkspaceBundleLockPriority } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-malformed-priority-' });
  const lockPath = fixture.path('publication.lock');
  const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: lockPath }] });
  scope.activate();
  const name = (await readdir(fixture.root)).find(name => name.startsWith('publication.lock.priority-scope-'));
  const path = fixture.path(name);
  const original = readFileSync(path, 'utf8');
  try {
    const owner = JSON.parse(original);
    owner.priorityResources = [null];
    writeFileSync(path, JSON.stringify(owner));
    const malformed = readFileSync(path, 'utf8');
    assert.doesNotThrow(() => observeWorkspaceBundleLockPriority(lockPath),
      'invalid soft preference must not block the actual publication owner');
    assert.ok(JSON.parse(observeWorkspaceBundleLockPriority(lockPath))
      .some(entry => entry[1] === 'ignored' && entry[2] === 'invalid-owner-or-declaration'),
    'the existing observation exposes degraded soft preference without granting it authority');
    let published = false;
    await withWorkspaceBundleLock(async () => { published = true; }, { lockPath });
    assert.equal(published, true, 'a physically free publication remains available without valid preference');
    assert.equal(readFileSync(path, 'utf8'), malformed, 'live malformed preference is not ours to retire');
    owner.pid = 2147483647;
    writeFileSync(path, JSON.stringify(owner));
    assert.equal(observeWorkspaceBundleLockPriority(lockPath), '[]', 'dead malformed scopes cannot retain preference');
  } finally {
    try { await access(path); writeFileSync(path, original); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    scope.dispose();
  }
  assert.deepEqual(await readdir(fixture.root), []);
});

test('in-process dependency continuation is exact to the declared writer or reader conflict', { timeout: 30_000 }, async t => {
  const { sep } = await import('node:path');
  const { createWorkspaceBundleLockPriorityScope } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const { withWorkspaceBuildResources } = await import('./utils/proc/workspace_build_admission.mjs');
  const { resolveDependencyRefreshLockPath, resolveLockedInstallEnv, withDependencyConsumption, withDependencyRefreshLock } =
    await import('./utils/proc/dependency_refresh.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-dependency-continuation-' });
  const installDir = fixture.path('install'), otherDir = fixture.path('other');
  await mkdir(installDir); await mkdir(otherDir);
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.path('stack-home') };
  const path = resolveDependencyRefreshLockPath(installDir, env);
  const otherPath = resolveDependencyRefreshLockPath(otherDir, env);
  assert.ok(path.startsWith(`${fixture.root}${sep}`) && otherPath.startsWith(`${fixture.root}${sep}`), 'the canonical dependency gates must be fixture-owned before acquisition');
  const publication = fixture.path('publication.lock');
  let clock = Date.now();
  t.mock.method(Date, 'now', () => ++clock);
  let waits;
  t.mock.method(console, 'error', message => { if (String(message).includes('is busy')) waits?.(); });
  await withDependencyRefreshLock({ installDir, env, signal: t.signal }, async context => {
    const writerEnv = resolveLockedInstallEnv(env, context);
    for (const declared of [
      { kind: 'dependency', path, installDir },
      { kind: 'dependency', path: otherPath, installDir: otherDir },
    ]) {
      const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: publication }, declared], env });
      try {
        scope.activate();
        const cancel = new AbortController();
        const waiting = new Promise(resolve => { waits = () => resolve('waiting'); });
        const attempt = withWorkspaceBuildResources({ locks: [{ path: publication }], env: writerEnv,
          signal: AbortSignal.any([t.signal, cancel.signal]) }, () => 'continued');
        if (declared.path === path) assert.equal(await attempt, 'continued');
        else {
          assert.equal(await Promise.race([attempt, new Promise(resolve => setTimeout(resolve, 200, 'waiting'))]), 'waiting');
          scope.dispose();
          assert.equal(await attempt, 'continued');
        }
      } finally { scope.dispose(); }
    }
  });
  await withDependencyConsumption({ installDir, env, signal: t.signal }, async readerEnv => {
    const scope = createWorkspaceBundleLockPriorityScope({ resources: [{ path: publication },
      { kind: 'dependency-input-writer', path, installDir }], env });
    try {
      scope.activate();
      assert.equal(await withWorkspaceBuildResources({ locks: [{ path: publication }], env: readerEnv, signal: t.signal }, () => 'reader-continued'), 'reader-continued');
    } finally { scope.dispose(); }
  });
});

test('in-process cancellation removes priority without releasing a foreign publication lease', { timeout: 30_000 }, async t => {
  const { observeWorkspaceBundleLockPriority } = await import('../../../packages/cli-common/workspaceBundleLock.mjs');
  const { withWorkspaceBuildResources } = await import('./utils/proc/workspace_build_admission.mjs');
  const fixture = await createTempFixture(t, { prefix: 'workspace-priority-cancel-' });
  const lockPath = fixture.path('publication.lock');
  let entered, release, queued;
  const ready = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { queued = resolve; });
  t.mock.method(console, 'error', value => { if (String(value).includes(lockPath)) queued(); });
  const holder = withWorkspaceBundleLock(async () => { entered(); await new Promise(resolve => { release = resolve; }); }, { lockPath });
  await ready;
  const cancellation = new AbortController();
  const pending = withWorkspaceBuildResources({ locks: [{ path: lockPath }], signal: cancellation.signal }, () => { throw new Error('canceled publisher entered'); });
  try {
    await waiting;
    cancellation.abort(new Error('fixture canceled'));
    await assert.rejects(pending, /fixture canceled/);
    assert.equal(observeWorkspaceBundleLockPriority(lockPath), '[]');
    await access(lockPath);
  } finally { cancellation.abort(); release(); await Promise.allSettled([holder, pending]); }
  assert.deepEqual(await readdir(fixture.root), []);
});
