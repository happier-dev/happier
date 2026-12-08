import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';

const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
const hasFlock = process.platform !== 'win32' && spawnSync('flock', ['--version']).status === 0;

async function writerFixture(t, maxSpeculativePreparations) {
  const repo = await mkdtemp(join(tmpdir(), 'happier-writer-fifo-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Commit Gate Fixture');
  git('config', 'user.email', 'commit-gate@example.invalid');
  git('commit', '--allow-empty', '-qm', 'base');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const start = (arrival, prepare, options) => withCommitLock({
    repo,
    arrival,
    maxSpeculativePreparations,
    plan: async () => {
      const head = git('rev-parse', 'HEAD');
      await prepare?.();
      return { head };
    },
    refresh: (prepared, head) => {
      if (git('rev-parse', prepared.head + '^{tree}') === git('rev-parse', head + '^{tree}')) return { head };
    },
    ...options,
  }, (publish, { head }) => {
    const commit = git('commit-tree', tree, '-p', head, '-m', 'writer ' + arrival);
    publish({ commit, head, reason: 'writer fixture' });
    return arrival;
  });
  return { repo, git, start };
}

test('a routed preparation infrastructure refusal retries the existing arrival before a newer writer',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { git, start } = await writerFixture(t, 2);
    const refused = Promise.withResolvers();
    const newerPrepared = Promise.withResolvers();
    let attempts = 0;
    const older = start(1, undefined, {
      plan: async () => {
        if (++attempts === 1) {
          refused.resolve();
          const head = git('rev-parse', 'HEAD');
          return { head, unavailable: 'worker-preparation-stalled', preparationUnavailable: true };
        }
        return { head: git('rev-parse', 'HEAD') };
      },
      waitForPreparation: () => newerPrepared.promise,
    });
    try {
      await refused.promise;
      const newer = start(2, () => newerPrepared.resolve());
      await Promise.all([older, newer]);
    } finally { newerPrepared.resolve(); }
    assert.equal(attempts, 2);
    assert.equal(git('log', '-2', '--format=%s'), 'writer 2\nwriter 1');
  });

test('three ordinary writers publish in arrival order even when newer writers prepare first',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { git, start } = await writerFixture(t);
    const oldestReady = Promise.withResolvers();
    const middleReady = Promise.withResolvers();
    const releaseOldest = Promise.withResolvers();
    const releaseMiddle = Promise.withResolvers();
    const oldest = start(1, () => {
      oldestReady.resolve();
      return releaseOldest.promise;
    });
    await oldestReady.promise;
    const middle = start(2, () => {
      middleReady.resolve();
      return releaseMiddle.promise;
    });
    await middleReady.promise;
    const newest = start(3);
    try {
      assert.equal(await Promise.race([newest, delay(400, 'waiting', { ref: false })]), 'waiting');
      releaseOldest.resolve();
      assert.equal(await oldest, 1);
    } finally {
      releaseOldest.resolve();
      releaseMiddle.resolve();
      await Promise.all([oldest, middle, newest]);
    }
    assert.equal(git('log', '-3', '--reverse', '--format=%s'), 'writer 1\nwriter 2\nwriter 3');
  });

test('a linked checkout priority ticket orders writers on the shared ref',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { repo, git, start } = await writerFixture(t);
    const linked = join(dirname(repo), basename(repo) + '-linked');
    t.after(() => rm(linked, { recursive: true, force: true }));
    git('worktree', 'add', '--detach', linked, 'HEAD');
    const checked = Promise.withResolvers();
    const release = Promise.withResolvers();
    const primary = withCommitLock({
      repo: linked,
      ref: 'refs/heads/main',
      arrival: 2,
      restoresHead: true,
      async plan() {
        const head = git('rev-parse', 'HEAD');
        checked.resolve();
        await release.promise;
        return { head };
      },
    }, (publish, { head }) => {
      const commit = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', head, '-m', 'linked priority');
      publish({ commit, head, reason: 'writer fixture' });
    });
    await checked.promise;
    const ready = Promise.withResolvers();
    const ordinary = start(1, ready.resolve);
    try {
      await ready.promise;
      assert.equal(await Promise.race([ordinary, delay(400, 'waiting', { ref: false })]), 'waiting');
    } finally {
      release.resolve();
      await Promise.allSettled([primary, ordinary]);
    }
    await Promise.all([primary, ordinary]);
    assert.equal(git('log', '-2', '--reverse', '--format=%s'), 'linked priority\nwriter 1');
  });

test('legacy FIFO tickets do not consume the preparation window',
  { skip: !hasFlock, timeout: 15_000 }, async t => {
    const { git, start } = await writerFixture(t, 6);
    const release = Promise.withResolvers();
    const writers = [];
    let started = 0;
    try {
      for (let arrival = 1; arrival <= 20; arrival++) {
        const ready = Promise.withResolvers();
        writers.push(start(arrival, () => {
          ready.resolve();
          return release.promise;
        }, { maxSpeculativePreparations: undefined }));
        await ready.promise;
      }
      const entered = Array.from({ length: 6 }, () => Promise.withResolvers());
      for (const [index, ready] of entered.entries()) {
        writers.push(start(21 + index, () => {
          started++;
          ready.resolve();
          return release.promise;
        }));
      }
      await Promise.race([Promise.all(entered.map(ready => ready.promise)), delay(2000)]);
      assert.equal(started, 6, 'modern preparations started behind 20 legacy tickets');
      assert.equal(git('log', '-1', '--format=%s'), 'base');
    } finally {
      release.resolve();
      await Promise.all(writers);
    }
    assert.equal(git('rev-list', '--count', 'HEAD'), '27');
  });

test('seven light preparations fit in one heavy preparation window',
  { skip: !hasFlock, timeout: 15_000 }, async t => {
    const { git, start } = await writerFixture(t, 1);
    const entered = Array.from({ length: 8 }, () => Promise.withResolvers());
    const release = Promise.withResolvers();
    const writers = [];
    let started = 0;
    try {
      for (const [index, ready] of entered.entries()) {
        const attached = Promise.withResolvers();
        writers.push(start(index + 1, () => {
          started++;
          ready.resolve();
          return release.promise;
        }, {
          onAttached: attached.resolve,
          maxSpeculativePreparations: 8,
          preparationMemory: { capacity: 7, weight: index < 7 ? 1 : 7, legacyWeight: 7 },
        }));
        await attached.promise;
      }
      await Promise.race([Promise.all(entered.slice(0, 7).map(ready => ready.promise)), delay(2000)]);
      const heavyStarted = await Promise.race([entered[7].promise.then(() => true), delay(200, false)]);
      assert.deepEqual({ started, heavyStarted }, { started: 7, heavyStarted: false });
      assert.equal(git('log', '-1', '--format=%s'), 'base');
    } finally {
      release.resolve();
      await Promise.all(writers);
    }
    assert.equal(git('rev-list', '--count', 'HEAD'), '9');
  });

test('only the next K preparations run and release their slots before FIFO publication',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { git, start } = await writerFixture(t, 2);
    const entered = [1, 2, 3, 4].map(() => Promise.withResolvers());
    const release = entered.map(() => Promise.withResolvers());
    const started = [];
    let thirdQueueTiming;
    const launch = index => start(index + 1, () => {
      started.push(index + 1);
      entered[index].resolve();
      return release[index].promise;
    }, index === 2 ? { onPublishedHold: (_holdMs, timing) => { thirdQueueTiming = timing; } } : undefined);
    const writers = [launch(0), launch(1)];
    try {
      await Promise.all(entered.slice(0, 2).map(entry => entry.promise));
      writers.push(launch(2), launch(3));
      assert.equal(await Promise.race([entered[2].promise.then(() => 'preparing'), delay(400, 'queued', { ref: false })]), 'queued');
      assert.deepEqual([...started].sort(), [1, 2]);
      release[0].resolve();
      await entered[2].promise;
      release[2].resolve();
      assert.equal(await Promise.race([entered[3].promise.then(() => 'preparing'), delay(2000, 'queued', { ref: false })]), 'preparing');
      assert.equal(await Promise.race([writers[3], delay(200, 'queued', { ref: false })]), 'queued');
      release[1].resolve();
    } finally {
      for (const permit of release) permit.resolve();
      await Promise.all(writers);
    }
    assert.equal(git('log', '-4', '--reverse', '--format=%s'), 'writer 1\nwriter 2\nwriter 3\nwriter 4');
    assert.ok(thirdQueueTiming?.preparationWindowWaitMs >= 300, JSON.stringify(thirdQueueTiming));
    assert.ok(thirdQueueTiming?.fifoWaitMs >= 100, JSON.stringify(thirdQueueTiming));
  });

for (const lateEvidence of [false, true]) {
  test(`a disjoint writer can use a released preparation slot ${lateEvidence ? 'with late head evidence' : 'behind a slow overlapping queue'}`,
    { skip: !hasFlock, timeout: 12_000 }, async t => {
      const { git, start } = await writerFixture(t, 2);
      const head = git('rev-parse', 'HEAD');
      const oldestPreparing = Promise.withResolvers();
      const releaseOldest = Promise.withResolvers();
      const publishHeadEvidence = Promise.withResolvers();
      const independentPrepared = Promise.withResolvers();
      const overlapPrepared = Promise.withResolvers();
      const releaseOverlapPreparation = Promise.withResolvers();
      const knownDisjoint = (left, right) => left.path !== right.path;
      const startPacket = (arrival, path, pause, beforeEvidence) => start(arrival, undefined, {
        checkDisjoint: knownDisjoint,
        async plan({ reportDisjointInputs }) {
          const head = git('rev-parse', 'HEAD');
          const disjointInputs = { path };
          await beforeEvidence?.();
          reportDisjointInputs(disjointInputs);
          await pause?.();
          return { head, commit: true, disjointInputs };
        },
      });
      const first = startPacket(1, 'overlap.txt', () => releaseOldest.promise, () => {
        oldestPreparing.resolve();
        return lateEvidence ? publishHeadEvidence.promise : undefined;
      });
      let second;
      let third;
      try {
        await oldestPreparing.promise;
        second = startPacket(2, 'overlap.txt', () => {
          overlapPrepared.resolve();
          return releaseOverlapPreparation.promise;
        });
        await overlapPrepared.promise;
        third = startPacket(3, 'independent.txt', () => independentPrepared.resolve());
        assert.equal(await Promise.race([third, delay(250, 'waiting', { ref: false })]), 'waiting');
        releaseOverlapPreparation.resolve();
        if (lateEvidence) {
          assert.equal(await Promise.race([independentPrepared.promise.then(() => 'prepared'), delay(2200, 'waiting', { ref: false })]), 'prepared');
          assert.equal(await Promise.race([third, delay(150, 'waiting', { ref: false })]), 'waiting');
          publishHeadEvidence.resolve();
        }
        assert.equal(await Promise.race([third, delay(2200, 'waiting', { ref: false })]), 3,
          'the independent packet must prepare and publish before the slow head is released');
        assert.equal(git('log', '-1', '--format=%s'), 'writer 3');
        assert.equal(await Promise.race([second, delay(150, 'waiting', { ref: false })]), 'waiting');
        assert.equal(git('rev-parse', 'HEAD^'), head);
      } finally {
        publishHeadEvidence.resolve();
        releaseOldest.resolve();
        releaseOverlapPreparation.resolve();
        await Promise.all([first, second, third]);
      }
      assert.equal(git('log', '-3', '--reverse', '--format=%s'), 'writer 3\nwriter 1\nwriter 2');
    });
}

test('off-queue waiters can take either preparation slot while enforcing the two-slot limit',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { start } = await writerFixture(t);
    const permits = Array.from({ length: 3 }, () => ({ entered: Promise.withResolvers(), release: Promise.withResolvers() }));
    const writers = [];
    const launch = (index, { entered, release } = permits[index]) => writers.push(start(index + 1, () => {
      entered.resolve();
      return release.promise;
    }, { prepareBeforeQueue: true }));
    try {
      launch(0);
      await permits[0].entered.promise;
      launch(1);
      await permits[1].entered.promise;
      launch(2);
      const last = permits[2].entered.promise.then(() => 'admitted');
      assert.equal(await Promise.race([last, delay(400, 'waiting', { ref: false })]), 'waiting');
      permits[1].release.resolve();
      assert.equal(await Promise.race([last, delay(2_000, 'waiting', { ref: false })]), 'admitted');
    } finally {
      for (const { release } of permits) release.resolve();
      await Promise.all(writers);
    }
  });

test('an affected off-queue writer reserves publication after one stale retry',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { git, start } = await writerFixture(t);
    const initial = Promise.withResolvers();
    const releaseInitial = Promise.withResolvers();
    const offQueueRetry = Promise.withResolvers();
    const releaseRetry = Promise.withResolvers();
    const priority = Promise.withResolvers();
    const releasePriority = Promise.withResolvers();
    let retries = 0;
    const slow = start(3, undefined, {
      prepareBeforeQueue: true,
      async plan({ writerPriority, offQueue }) {
        const head = git('rev-parse', 'HEAD');
        if (writerPriority) {
          priority.resolve({ head, offQueue });
          await releasePriority.promise;
        } else {
          initial.resolve();
          await releaseInitial.promise;
        }
        return { head };
      },
      async refresh(_prepared, head, { lockHeld = true } = {}) {
        if (lockHeld) return;
        if (++retries === 1) {
          offQueueRetry.resolve();
          await releaseRetry.promise;
        }
        return { head };
      },
    });
    let following;
    try {
      await initial.promise;
      assert.equal(await start(1), 1);
      releaseInitial.resolve();
      await offQueueRetry.promise;
      assert.equal(await start(2), 2);
      releaseRetry.resolve();
      assert.deepEqual(await Promise.race([priority.promise, slow.then(() => 'published without priority')]),
        { head: git('rev-parse', 'HEAD'), offQueue: true });
      const followingReady = Promise.withResolvers();
      following = start(4, followingReady.resolve);
      await followingReady.promise;
      assert.equal(git('log', '-1', '--format=%s'), 'writer 2');
    } finally {
      releaseInitial.resolve();
      releaseRetry.resolve();
      releasePriority.resolve();
      await Promise.all([slow, following]);
    }
    assert.equal(retries, 1);
    assert.equal(git('log', '-4', '--reverse', '--format=%s'), 'writer 1\nwriter 2\nwriter 3\nwriter 4');
  });

test('a generated packet at the head rechecks while only disjoint successors publish',
  { skip: !hasFlock, timeout: 12_000 }, async t => {
    const { git, start } = await writerFixture(t);
    const preparedInitial = Promise.withResolvers();
    const releaseInitial = Promise.withResolvers();
    const rechecking = Promise.withResolvers();
    const releaseRecheck = Promise.withResolvers();
    const checkDisjoint = (left, right) => left.path !== right.path;
    let attempts = 0;
    let recheckHead;
    const slow = start(2, undefined, {
      prepareBeforeQueue: true,
      stopAfterOffQueueRetry: true,
      checkDisjoint,
      async plan({ reportDisjointInputs }) {
        const head = git('rev-parse', 'HEAD');
        const disjointInputs = { path: 'generator-input.ts' };
        if (++attempts === 1) {
          preparedInitial.resolve();
          await releaseInitial.promise;
        } else {
          recheckHead = head;
          reportDisjointInputs?.(disjointInputs);
          rechecking.resolve();
          await releaseRecheck.promise;
        }
        return { head, commit: true, disjointInputs };
      },
      refresh(prepared, head, { lockHeld = true } = {}) {
        if (!lockHeld) rechecking.resolve();
        if (prepared.head === recheckHead) return { ...prepared, head };
      },
    });
    let matching;
    let disjoint;
    const launch = (arrival, path) => start(arrival, undefined, {
      checkDisjoint,
      async plan({ reportDisjointInputs }) {
        const head = git('rev-parse', 'HEAD');
        const disjointInputs = { path };
        reportDisjointInputs(disjointInputs);
        return { head, commit: true, disjointInputs };
      },
    });
    try {
      await preparedInitial.promise;
      assert.equal(await start(1), 1);
      releaseInitial.resolve();
      await rechecking.promise;
      matching = launch(3, 'generator-input.ts');
      disjoint = launch(4, 'notes.txt');
      assert.equal(await Promise.race([disjoint, delay(2500, 'waiting')]), 4);
      assert.equal(await Promise.race([matching, delay(200, 'waiting')]), 'waiting');
      assert.equal(git('log', '-2', '--format=%s'), 'writer 4\nwriter 1');
    } finally {
      releaseInitial.resolve();
      releaseRecheck.resolve();
      await Promise.all([slow, matching, disjoint]);
    }
    assert.equal(attempts, 2);
    assert.equal(git('log', '-4', '--reverse', '--format=%s'), 'writer 1\nwriter 4\nwriter 2\nwriter 3');
  });

test('an ordinary head writer keeps its publication turn during one stale recheck',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { repo, git, start } = await writerFixture(t);
    const firstStarted = Promise.withResolvers();
    const releaseFirst = Promise.withResolvers();
    const first = start(1, () => {
      firstStarted.resolve();
      return releaseFirst.promise;
    });
    await firstStarted.promise;
    const secondStarted = Promise.withResolvers();
    const releaseSecond = Promise.withResolvers();
    const retryStarted = Promise.withResolvers();
    const releaseRetry = Promise.withResolvers();
    let attempts = 0;
    const second = start(2, undefined, {
      async plan() {
        const head = git('rev-parse', 'HEAD');
        if (++attempts === 1) {
          secondStarted.resolve();
          await releaseSecond.promise;
        } else {
          retryStarted.resolve();
          await releaseRetry.promise;
        }
        return { head };
      },
      refresh: () => undefined,
    });
    let third;
    try {
      await secondStarted.promise;
      releaseFirst.resolve();
      assert.equal(await first, 1);
      releaseSecond.resolve();
      await retryStarted.promise;
      execFileSync('flock', ['-xn', commitGateLockPath(repo), 'true']);
      third = start(3);
      assert.equal(await Promise.race([third, delay(300, 'waiting', { ref: false })]), 'waiting');
    } finally {
      releaseFirst.resolve();
      releaseSecond.resolve();
      releaseRetry.resolve();
      await Promise.all([first, second, third]);
    }
    assert.equal(attempts, 2);
    assert.equal(git('log', '-3', '--reverse', '--format=%s'), 'writer 1\nwriter 2\nwriter 3');
  });

test('a stale priority writer lets disjoint writers publish during a full recheck',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { repo, git, start } = await writerFixture(t);
    const entered = Promise.withResolvers();
    const invalidate = Promise.withResolvers();
    const retrying = Promise.withResolvers();
    const release = Promise.withResolvers();
    const checkedHeads = [];
    let invalidatedBy;
    const slow = withCommitLock({
      repo,
      arrival: 1,
      restoresHead: true,
      async plan() {
        const head = git('rev-parse', 'HEAD');
        checkedHeads.push(head);
        if (checkedHeads.length === 1) {
          entered.resolve();
          await invalidate.promise;
        } else {
          retrying.resolve();
          await release.promise;
        }
        return { head };
      },
      refresh(prepared, head) {
        if (prepared.head !== invalidatedBy) return;
        // The small writers change only commit metadata in this lock-owner fixture.
        assert.equal(git('rev-parse', head + '^{tree}'), git('rev-parse', prepared.head + '^{tree}'));
        return { head };
      },
    }, (publish, { head }) => {
      const commit = git('commit-tree', git('rev-parse', head + '^{tree}'), '-p', head, '-m', 'slow');
      publish({ commit, head, reason: 'writer fixture' });
      return head;
    });

    await entered.promise;
    const base = git('rev-parse', 'HEAD');
    invalidatedBy = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-p', base, '-m', 'moving ref');
    git('update-ref', 'HEAD', invalidatedBy, base);
    const ready = [2, 3, 4].map(() => Promise.withResolvers());
    const small = Promise.all(ready.map((writer, index) => start(index + 2, writer.resolve)));
    await Promise.all(ready.map(writer => writer.promise));
    try {
      invalidate.resolve();
      await retrying.promise;
      assert.deepEqual(await Promise.race([small, delay(2_000, 'blocked', { ref: false })]), [2, 3, 4]);
      assert.equal(checkedHeads.length, 2);
    } finally {
      invalidate.resolve();
      release.resolve();
      await Promise.all([small, slow]);
    }
    assert.equal(await slow, git('rev-parse', 'HEAD^'));
    assert.equal(git('log', '-5', '--reverse', '--format=%s'), 'moving ref\nwriter 2\nwriter 3\nwriter 4\nslow');
  });

test('an abandoned older ordinary ticket is reaped without blocking publication',
  { skip: !hasFlock, timeout: 10_000 }, async t => {
    const { repo, git, start } = await writerFixture(t);
    const abandoned = join(commitGateLockPath(repo) + '.writers', '0000000000000001-abandoned');
    await mkdir(abandoned, { recursive: true });
    await writeFile(join(abandoned, 'writer'), JSON.stringify({ repo, ref: 'refs/heads/main' }));
    await start(2);
    assert.equal(git('log', '-1', '--format=%s'), 'writer 2');
    await assert.rejects(access(abandoned), { code: 'ENOENT' });
  });

test('v0.3 publication requires the exact candidate to carry its Lane trailer', async t => {
  const { repo, git } = await writerFixture(t);
  const base = git('rev-parse', 'HEAD');
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  await writeFile(join(repo, 'notes.txt'), 'packet contents\n');
  git('add', '--', 'notes.txt');
  const tree = git('write-tree');
  const patch = join(repo, 'packet.patch');
  await writeFile(patch, git('diff', '--binary', base, tree) + '\n');
  const messageFile = join(repo, 'message.txt');
  const run = async (committedMessage, suppliedMessage = committedMessage) => {
    const candidate = git('commit-tree', tree, '-p', base, '-m', committedMessage);
    await writeFile(messageFile, suppliedMessage);
    return spawnSync(process.execPath, [gate, `--candidate=${candidate}`, `--ref=${ref}`, `--packet=${patch}`,
      `--message=${messageFile}`], { cwd: repo, encoding: 'utf8' });
  };
  const withoutLane = 'fix(tooling): publish fixture packet\n\nSecurity-Review: pending';
  const withLane = withoutLane + '\nLane: Fixture Lane\n';
  for (const result of [await run(withoutLane), await run(withoutLane, withLane)]) {
    assert.equal(result.status, COMMIT_GATE_EXIT.refused, result.stderr);
    assert.match(result.stderr, /Commit refused by the commit gate \(commit lane\)/u);
    assert.equal(git('rev-parse', ref), base);
  }
  const valid = await run(withLane);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(git('show', '-s', '--format=%(trailers:key=Lane,valueonly)', ref), 'Fixture Lane');
});

test('a queued writer uses the current gate admission at its publication turn',
  { skip: !hasFlock, timeout: 35_000 }, async t => {
    const { repo, git, start } = await writerFixture(t);
    const tools = join(repo, 'tooling');
    const checkout = dirname(dirname(dirname(gate)));
    await mkdir(join(tools, 'scripts'), { recursive: true });
    await cp(dirname(gate), join(tools, 'scripts/workspaces'), { recursive: true });
    for (const path of ['scripts/board', 'scripts/testing', 'apps', 'packages', 'node_modules']) await symlink(join(checkout, path), join(tools, path));
    const gateCopy = join(tools, 'scripts/workspaces/commitGate.mjs');
    const floor = join(tools, 'scripts/workspaces/commitGateDiskFloor.mjs');
    const preload = join(repo, 'disk-observation-fixture.mjs');
    const ready = join(repo, 'disk-recovered');
    await writeFile(preload, `
      import childProcess from 'node:child_process';
      import { existsSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const original = childProcess.spawnSync;
      childProcess.spawnSync = function(command, args, options) {
        if (command !== 'df' || args[0] !== '-Pk') return original(command, args, options);
        const available = existsSync(${JSON.stringify(ready)}) ? 100_000_000 : 25_000_000;
        return { status: 0, stdout: 'Fixture 134217728 0 ' + available + ' 0% original\\n' };
      };
      syncBuiltinESMExports();
    `);
    const blockerStarted = Promise.withResolvers();
    const releaseBlocker = Promise.withResolvers();
    const first = start(1, () => {
      blockerStarted.resolve();
      return releaseBlocker.promise;
    });
    t.after(() => { releaseBlocker.resolve(); return first; });
    await blockerStarted.promise;

    const base = git('rev-parse', 'HEAD');
    const ref = 'HEAD';
    const arrival = 2;
    const patch = join(repo, 'packet.patch');
    const message = join(repo, 'message.txt');
    const subject = 'fix(tooling): publish frozen packet on the new gate';
    await writeFile(join(repo, 'notes.txt'), 'exact queued bytes\n');
    git('add', '--', 'notes.txt');
    const tree = git('write-tree');
    const candidate = git('commit-tree', tree, '-p', base, '-m', subject);
    await writeFile(patch, git('diff', '--binary', base, tree) + '\n');
    await writeFile(message, subject + '\n');

    const writer = spawn(process.execPath, ['--import', preload, gateCopy, `--candidate=${candidate}`,
      `--ref=${ref}`, `--packet=${patch}`, `--message=${message}`], {
      cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival), P03_CP_PREPARE_OFF_QUEUE: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = once(writer, 'close');
    t.after(async () => {
      if (writer.exitCode === null && writer.signalCode === null) writer.kill();
      await closed;
    });
    const waiting = Promise.withResolvers();
    let output = '';
    for (const out of [writer.stdout, writer.stderr]) out.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.includes('requires 32000000000')) waiting.resolve(true);
    });
    const tickets = commitGateLockPath(repo) + '.writers';
    const writerStamp = String(arrival).padStart(16, '0') + '-';
    const t0 = Date.now();
    while (!(await readdir(tickets)).some(name => name.startsWith(writerStamp))) {
      assert.ok(Date.now() - t0 < 5_000 && writer.exitCode === null, output);
      await delay(20);
    }
    const third = start(3);
    t.after(() => third);
    await writeFile(floor, 'export const CONTROLLER_DISK_FLOOR_BYTES = 32_000_000_000;\n');
    releaseBlocker.resolve();
    await first;

    assert.equal(await Promise.race([waiting.promise, closed.then(() => false)]), true, output);
    assert.ok((await readdir(tickets)).some(name => name.startsWith(writerStamp)));
    assert.equal(git('log', '-1', '--format=%s'), 'writer 1');
    await writeFile(ready, '');
    assert.equal((await closed)[0], 0, output);
    await third;
    assert.equal(git('show', 'HEAD^:notes.txt'), 'exact queued bytes');
    assert.equal(git('log', '-3', '--reverse', '--format=%s'), 'writer 1\n' + subject + '\nwriter 3');
    const ledger = await readFile(join(repo, '.project/tmp/commit-tree-gate/queue-head.jsonl'), 'utf8');
    const upgrades = ledger.trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.event === 'gate-reexec');
    assert.deepEqual(upgrades.map(entry => ({ candidate: entry.candidate, arrival: entry.arrival })), [{ candidate, arrival }]);
  });

for (const scenario of ['unchanged', 'moved before preparation', 'moved after preparation']) {
  test('frozen merge candidate: ' + scenario, { skip: !hasFlock, timeout: 20_000 }, async t => {
    const { repo, git, start } = await writerFixture(t);
    const base = git('rev-parse', 'HEAD');
    const ref = git('symbolic-ref', 'HEAD');
    const arrival = Date.now() - 10_000;
    await writeFile(join(repo, 'incoming.txt'), 'from the second parent\n');
    git('add', '--', 'incoming.txt');
    const mergeTree = git('write-tree');
    const secondParent = git('commit-tree', mergeTree, '-p', base, '-m', 'origin change');
    const subject = 'merge: reconcile origin';
    const candidate = git('commit-tree', mergeTree, '-p', base, '-p', secondParent, '-m', subject);
    const patch = join(repo, 'packet.patch');
    const message = join(repo, 'message.txt');
    await writeFile(patch, git('diff', '--binary', base, mergeTree) + '\n');
    await writeFile(message, subject + '\n');
    git('read-tree', base);

    let predecessor;
    let release;
    if (scenario === 'moved before preparation') {
      await start(arrival - 1);
    } else if (scenario === 'moved after preparation') {
      const queued = Promise.withResolvers();
      release = Promise.withResolvers();
      predecessor = start(arrival - 1, () => {
        queued.resolve();
        return release.promise;
      });
      t.after(async () => { release.resolve(); await predecessor; });
      await queued.promise;
    }
    const writer = spawn(process.execPath, [gate, '--ref=' + ref, '--candidate=' + candidate, '--packet=' + patch, '--message=' + message], {
      cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival), P03_CP_PREPARE_OFF_QUEUE: 'false' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const closed = once(writer, 'close');
    t.after(async () => {
      if (writer.exitCode === null && writer.signalCode === null) writer.kill();
      await closed;
    });
    const prepared = Promise.withResolvers();
    let stderr = '';
    writer.stderr.setEncoding('utf8').on('data', chunk => {
      stderr += chunk;
      if (stderr.includes('generated output freshness:')) prepared.resolve(true);
    });
    if (predecessor) {
      assert.equal(await Promise.race([prepared.promise, closed.then(() => false)]), true, stderr);
      release.resolve();
      await predecessor;
    }
    const [status] = await closed;
    if (scenario === 'unchanged') {
      assert.equal(status, 0, stderr);
      assert.equal(git('rev-parse', 'HEAD'), candidate);
      assert.equal(git('show', '-s', '--format=%P', 'HEAD'), base + ' ' + secondParent);
    } else {
      assert.equal(status, COMMIT_GATE_EXIT.refused, stderr);
      assert.match(stderr, /merge_base_moved/u);
      assert.match(stderr, new RegExp('arrival ' + arrival));
      assert.equal(git('show', '-s', '--format=%s', 'HEAD'), 'writer ' + (arrival - 1));
      assert.equal(git('rev-list', '--count', base + '..HEAD'), '1');
    }
  });
}

for (const scenario of ['verified repair', 'new diagnostic', 'invalid syntax', 'missing trailer']) {
  test(`Restores-HEAD publication: ${scenario}`, { skip: !hasFlock, timeout: 20_000 }, async t => {
    const { repo, git } = await writerFixture(t);
    const changed = 'packages/protocol/src/example.ts';
    const source = join(repo, changed);
    await mkdir(dirname(source), { recursive: true });
    await writeFile(source, 'export const value: number = "broken";\n');
    git('add', '--', changed);
    git('commit', '-qm', 'break example');
    const base = git('rev-parse', 'HEAD');
    await writeFile(source, scenario === 'invalid syntax' ? 'export const value = ;\n' : 'export const value = 1;\n');
    git('add', '--', changed);
    const tree = git('write-tree');
    const subject = 'fix(protocol): repair example';
    const message = scenario === 'missing trailer' ? subject : `${subject}\n\nRestores-HEAD: ${base}`;
    const candidate = git('commit-tree', tree, '-p', base, '-m', message);
    const patch = join(repo, 'packet.patch');
    const messageFile = join(repo, 'message.txt');
    const preload = join(repo, 'compiler-boundary.mjs');
    await writeFile(patch, git('diff', '--binary', base, tree) + '\n');
    await writeFile(messageFile, message + '\n');
    // Simulate the external compiler process output at the comparison boundary.
    const diagnostic = { file: changed, line: 1, column: 14, code: 2322, text: 'incompatible value' };
    const fresh = { ...diagnostic, code: 2304, text: 'missing name' };
    await writeFile(preload, `
      if (process.argv[1]?.endsWith('/checkCommitTypeCoherence.mjs')) {
        const targeted = process.argv.some(arg => arg.startsWith('--diagnostic-roots='));
        const result = targeted ? ${JSON.stringify({
          fresh: scenario === 'new diagnostic' ? [fresh] : [], resolved: [diagnostic], unowned: [],
        })} : ${JSON.stringify({ fresh: [fresh], resolved: [], unowned: [] })};
        await new Promise(resolve => process.stdout.write(JSON.stringify(result), resolve));
        process.exit(0);
      }
    `);
    const run = spawnSync(process.execPath, [gate, `--ref=${git('symbolic-ref', 'HEAD')}`, `--candidate=${candidate}`,
      `--packet=${patch}`, `--message=${messageFile}`], {
      cwd: repo, env: { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + preload].filter(Boolean).join(' ') },
      encoding: 'utf8', timeout: 15_000,
    });
    if (scenario === 'verified repair') {
      assert.equal(run.status, 0, run.stderr);
      assert.equal(git('rev-parse', 'HEAD^{tree}'), tree);
    } else {
      assert.equal(run.status, COMMIT_GATE_EXIT.refused, run.stderr);
      assert.equal(git('rev-parse', 'HEAD'), base);
      assert.match(run.stderr, scenario === 'invalid syntax' ? /syntax/ : /bundled plugin source compile/);
    }
  });
}

for (const newDiagnostic of [false, true]) {
  test(`Restores-HEAD generator freshness: ${newDiagnostic ? 'refuses a new diagnostic' : 'publishes a verified repair'}`,
    { skip: !hasFlock, timeout: 25_000 }, async t => {
      const { repo, git } = await writerFixture(t);
      const write = async (path, text) => {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(join(repo, path), text);
      };
      const input = 'packages/protocol/src/example.ts';
      const output = 'packages/protocol/src/plugins/ui/hostProvidedProtocolModules.generated.ts';
      await write('package.json', '{"type":"module","private":true}');
      await write('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
      await write('packages/protocol/package.json', '{"name":"@happier-dev/protocol"}');
      await write('packages/cli-common/package.json', '{"name":"@happier-dev/cli-common"}');
      await write('packages/cli-common/registerSourceRuntime.mjs', 'export {};');
      await write('packages/protocol/scripts/generate-embedded-feature-policies.mjs', 'export async function writeEmbeddedFeaturePolicies() {}');
      await write('packages/protocol/scripts/generate-exports.mjs', `
        import { readFileSync } from 'node:fs';
        if (readFileSync(${JSON.stringify(input)}, 'utf8') !== readFileSync(${JSON.stringify(output)}, 'utf8')) {
          throw new Error('Protocol exports are stale (package.json exports or the generated Plugin UI host modules).${newDiagnostic ? ' Stale files: src/plugins/ui/hostProvidedProtocolModules.generated.ts.' : ''} Run pnpm --filter @happier-dev/protocol generate:exports.');
        }
      `);
      await write(input, 'export const value = 2;\n');
      await write(output, 'export const value = 1;\n');
      git('add', '.');
      git('commit', '-qm', 'stale protocol projection');
      const base = git('rev-parse', 'HEAD');
      await write(output, 'export const value = 2;\n');
      git('add', '--', output);
      const tree = git('write-tree');
      const message = 'fix(protocol): regenerate projection\n\nRestore the Protocol check:exports output.\n\nRestores-HEAD: generator-freshness';
      const candidate = git('commit-tree', tree, '-p', base, '-m', message);
      await write('packet.patch', git('diff', '--binary', base, tree) + '\n');
      await write('message.txt', message + '\n');
      await write('compiler-boundary.mjs', `
        if (process.argv[1]?.endsWith('/checkCommitTypeCoherence.mjs')) {
          const fresh = process.argv.some(arg => arg.startsWith('--diagnostic-roots=')) && ${newDiagnostic}
            ? [{ file: ${JSON.stringify(output)}, line: 1, column: 1, code: 2322, text: 'incompatible value' }]
            : [{ file: 'packages/plugins/example/src/other.ts', line: 1, column: 1, code: 2322, text: 'unrelated error' }];
          const targeted = process.argv.some(arg => arg.startsWith('--diagnostic-roots='));
          const result = { fresh: targeted === ${newDiagnostic} ? fresh : [], resolved: [], unowned: [] };
          await new Promise(resolve => process.stdout.write(JSON.stringify(result), resolve));
          process.exit(0);
        }
      `);
      const result = spawnSync(process.execPath, [gate, `--ref=${git('symbolic-ref', 'HEAD')}`, `--candidate=${candidate}`,
        `--packet=${join(repo, 'packet.patch')}`, `--message=${join(repo, 'message.txt')}`], {
        cwd: repo, env: { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + join(repo, 'compiler-boundary.mjs')].filter(Boolean).join(' ') },
        encoding: 'utf8', timeout: 20_000,
      });
      assert.equal(result.status, newDiagnostic ? COMMIT_GATE_EXIT.refused : 0, result.stderr);
      assert.equal(git('rev-parse', 'HEAD'), newDiagnostic ? base : candidate);
    });
}

for (const check of ['compiler comparison', 'tree entry loads']) {
  test(`an unavailable ${check} retries on the same writer ticket`,
  { skip: !hasFlock, timeout: 35_000 }, async t => {
    const { repo, git } = await writerFixture(t);
    const entry = check === 'tree entry loads';
    const changed = entry ? 'packages/protocol/src/example.ts' : 'packages/plugin-sdk/src/example.ts';
    if (entry) {
      const files = {
        'package.json': '{"private":true}',
        'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n',
        'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
        [changed]: 'export const value: number = "broken";\n',
        'apps/stack/scripts/perf/entry-graphs.mjs': 'export const ENTRY_GRAPHS = ' + JSON.stringify([{ id: 'fixture', entry: changed }]),
      };
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(join(repo, path), content);
      }
      git('add', '.');
      git('commit', '-qm', 'broken entry source');
    }
    const base = git('rev-parse', 'HEAD');
    await mkdir(dirname(join(repo, changed)), { recursive: true });
    await writeFile(join(repo, changed), 'export const value = 1;\n');
    git('add', '--', changed);
    const tree = git('write-tree');
    const subject = 'fix(tooling): retain an unevaluated packet';
    const commitMessage = entry ? `${subject}\n\nRestores-HEAD: ${base}` : subject;
    const candidate = git('commit-tree', tree, '-p', base, '-m', commitMessage);
    const patch = join(repo, 'packet.patch');
    const message = join(repo, 'message.txt');
    const compilerReady = join(repo, 'compiler-ready');
    const preload = join(repo, 'compiler-boundary.mjs');
    await writeFile(patch, git('diff', '--binary', base, tree) + '\n');
    await writeFile(message, commitMessage + '\n');
    await writeFile(preload, `
      import { existsSync } from 'node:fs';
      if (process.argv[1]?.endsWith('/checkCommitTypeCoherence.mjs')) {
        if (!${entry} && !existsSync(${JSON.stringify(compilerReady)})) process.exit(75);
        process.stdout.write(JSON.stringify({ fresh: [], unowned: [], resolved: ${JSON.stringify(entry ? [{ file: changed, line: 1, column: 1, code: 2322, text: 'incompatible value' }] : [])} }));
        process.exitCode = 0;
        await new Promise(resolve => process.stdout.write('', resolve));
        process.exit(0);
      }
      if (${entry} && process.argv.includes('--entry-load-admitted')) {
        if (!existsSync(${JSON.stringify(compilerReady)})) process.exit(75);
        const result = { findings: [], results: [{ graph: 'fixture', status: 'passed' }], timings: {} };
        await new Promise(resolve => process.stdout.write('HAPPIER_COMMIT_ENTRY_LOAD_RESULT ' + JSON.stringify(result) + '\\n', resolve));
        process.exit(0);
      }
    `);
    const arrival = Date.now() - 10_000;
    const writer = spawn(process.execPath, [gate, `--ref=${git('symbolic-ref', 'HEAD')}`, `--candidate=${candidate}`,
      `--packet=${patch}`, `--message=${message}`], {
      cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
        P03_CP_PREPARE_OFF_QUEUE: 'false', NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + preload].filter(Boolean).join(' ') },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const closed = once(writer, 'close');
    t.after(async () => {
      if (writer.exitCode === null && writer.signalCode === null) writer.kill();
      await closed;
    });
    const waiting = Promise.withResolvers();
    let stderr = '';
    writer.stderr.setEncoding('utf8').on('data', chunk => {
      stderr += chunk;
      if (stderr.includes(`waiting for ${check}`)) waiting.resolve(true);
    });
    assert.equal(await Promise.race([waiting.promise, closed.then(() => false)]), true, stderr);
    const queue = commitGateLockPath(repo) + '.writers';
    const [ticket] = (await readdir(queue)).filter(name => /^\d/u.test(name));
    assert.match(ticket, new RegExp(entry ? `^0{16}-${String(arrival).padStart(16, '0')}` : `^${String(arrival).padStart(16, '0')}-`));
    assert.equal(git('rev-parse', 'HEAD'), base);
    await writeFile(compilerReady, '');
    const [status] = await closed;
    assert.equal(status, 0, stderr);
    assert.equal(git('rev-parse', 'HEAD^{tree}'), tree);
    const ledger = await readFile(join(repo, '.project/tmp/commit-tree-gate/queue-head.jsonl'), 'utf8');
    assert.deepEqual(ledger.trim().split('\n').map(line => JSON.parse(line).ticket), [ticket]);
  });
}

test('a writer keeps its ticket below the disk floor and publishes below the old floor',
  { skip: !hasFlock, timeout: 35_000 }, async t => {
    const { repo, git } = await writerFixture(t);
    const base = git('rev-parse', 'HEAD');
    const ref = 'refs/heads/repair';
    git('update-ref', ref, base);
    await writeFile(join(repo, 'notes.txt'), 'writer waits for disk\n');
    git('add', '--', 'notes.txt');
    const tree = git('write-tree');
    const patch = join(repo, 'packet.patch');
    const message = join(repo, 'message.txt');
    const spaceReturned = join(repo, 'disk-space-returned');
    const preload = join(repo, 'disk-observation-fixture.mjs');
    // df reports whole KiB. Use the closest whole KiB strictly on either side.
    const floorBytes = 21_619_510_272;
    const belowFloorKiB = Math.floor((floorBytes - 1) / 1024);
    const aboveFloorKiB = Math.ceil((floorBytes + 1) / 1024);
    const subject = 'fix(tooling): publish after disk recovery';
    const candidate = git('commit-tree', tree, '-p', base, '-m', subject);
    await writeFile(patch, git('diff', '--binary', base, tree) + '\n');
    await writeFile(message, subject + '\n');
    await writeFile(preload, `
      import childProcess from 'node:child_process';
      import { existsSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const original = childProcess.spawnSync;
      childProcess.spawnSync = function(command, args, options) {
        if (command !== 'df' || args[0] !== '-Pk') return original(command, args, options);
        const available = existsSync(${JSON.stringify(spaceReturned)}) ? ${aboveFloorKiB} : ${belowFloorKiB};
        return { status: 0, stdout: 'Fixture 134217728 0 ' + available + ' 0% original\\n' };
      };
      syncBuiltinESMExports();
    `);
    const arrival = Date.now() - 10_000;
    const writer = spawn(process.execPath, ['--import', preload, gate, `--candidate=${candidate}`,
      `--ref=${ref}`, `--packet=${patch}`, `--message=${message}`], {
      cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival) },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const closed = once(writer, 'close');
    t.after(async () => {
      if (writer.exitCode === null && writer.signalCode === null) writer.kill();
      await closed;
    });
    const waiting = Promise.withResolvers();
    let stderr = '';
    writer.stderr.setEncoding('utf8').on('data', chunk => {
      stderr += chunk;
      if (stderr.includes('waiting for disk capacity')) waiting.resolve(true);
    });
    assert.equal(await Promise.race([waiting.promise, closed.then(() => false)]), true, stderr);
    const ticketDir = commitGateLockPath(repo) + '.writers';
    const before = await readdir(ticketDir);
    assert.equal(before.length, 1);
    assert.match(before[0], new RegExp(`^${String(arrival).padStart(16, '0')}-`));
    assert.equal(git('rev-parse', ref), base);
    await writeFile(spaceReturned, '');
    const [status] = await Promise.race([
      closed,
      delay(20_000, ['still waiting'], { ref: false }),
    ]);
    assert.equal(status, 0, stderr);
    assert.ok(stderr.includes(`has ${belowFloorKiB * 1024} bytes available; requires ${floorBytes}`), stderr);
    assert.equal(git('show', `${ref}:notes.txt`), 'writer waits for disk');
    const ledger = await readFile(join(repo, '.project/tmp/commit-tree-gate/queue-head.jsonl'), 'utf8');
    assert.deepEqual(ledger.trim().split('\n').map(line => JSON.parse(line).ticket), before);
  });

for (const dependencySucceeds of [false, true]) {
  test(
    `a source packet waits to publish while an older dependency packet prepares (${dependencySucceeds ? 'reuses verdict for disjoint HEAD' : 'isolates failure'})`,
    { skip: !hasFlock }, async t => {
    const repo = await mkdtemp(join(tmpdir(), 'happier-exact-commit-gate-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const git = (args, env = process.env) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
    const write = (name, content, options) => writeFile(join(repo, name), content, options);
    git(['init', '--quiet']);
    git(['config', 'user.name', 'Commit Gate Fixture']);
    git(['config', 'user.email', 'commit-gate@example.invalid']);
    await mkdir(join(repo, 'apps/server'), { recursive: true });
    await write('notes.txt', 'base\n');
    await write('package.json', '{"name":"fixture","private":true}\n');
    await write('apps/server/package.json', '{"name":"server"}\n');
    await write('pnpm-lock.yaml', 'lockfileVersion: "9.0"\n');
    git(['add', '.']);
    git(['commit', '-qm', 'fixture: base']);
    const base = git(['rev-parse', 'HEAD']);
    const ref = git(['symbolic-ref', 'HEAD']);

    const packet = async (label, file, contents) => {
      const env = { ...process.env, GIT_INDEX_FILE: join(repo, '.git', label + '.index') };
      await write(file, contents);
      git(['read-tree', base], env);
      git(['add', '--', file], env);
      const tree = git(['write-tree'], env);
      const message = 'test: ' + label;
      const commit = git(['commit-tree', tree, '-p', base, '-m', message], env);
      await write(label + '.message', message + '\n');
      return commit;
    };
    const clean = await packet('source', 'notes.txt', 'selected\n');
    const dependency = await packet('dependency', 'apps/server/package.json',
      '{"name":"server","dependencies":{"@fixture/exact":"1.0.0"}}\n');
    await write('apps/server/package.json', '{"name":"server","dependencies":{"@fixture/foreign":"2.0.0"}}\n');
    await write('pnpm-lock.yaml', '# foreign lockfile\n');

    await mkdir(join(repo, 'apps/stack/bin'), { recursive: true });
    await write('apps/stack/bin/hstack-exec', '#!/bin/sh\n'
      + '[ "$1" = --heavyweight-admission ] && [ "$2" = --class=gate-entry-loads ] || exit 91\n'
      + 'while [ "$1" != -- ]; do shift; done; shift\n'
      + 'git -C "$TEST_REPO" rev-parse HEAD >> "$TEST_REPO/$TEST_WRITER-admissions"\n'
      + ': > "$TEST_REPO/$TEST_WRITER-grant"\n'
      + `trap 'rm -f -- "$TEST_REPO/$TEST_WRITER-grant"' EXIT\n`
      + '"$@"\n', { mode: 0o755 });
    await mkdir(join(repo, 'bin'));
    await write('bin/pnpm', '#!/bin/sh\n'
      + 'git -C "$TEST_REPO" show HEAD:notes.txt >> "$TEST_PNPM_CALLS"\n'
      + 'cat apps/server/package.json pnpm-lock.yaml >> "$TEST_PNPM_CALLS"\n'
      + ': > "$TEST_REPO/pnpm-ready"\n'
      + 'while [ ! -e "$TEST_REPO/pnpm-release" ]; do sleep 0.02; done\n'
      + (dependencySucceeds ? 'exit 0\n' : 'echo "ERR_PNPM_NO_OFFLINE_META fixture package" >&2\nexit 1\n'), { mode: 0o755 });
    const calls = join(repo, 'pnpm-calls');
    const start = (label, candidate, arrival) => {
      const child = spawn(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + ref,
        '--packet=' + join(repo, label + '.patch'), '--message=' + join(repo, label + '.message')], {
        cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
          PATH: join(repo, 'bin') + ':' + process.env.PATH, TEST_REPO: repo, TEST_WRITER: label, TEST_PNPM_CALLS: calls },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
      t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
      return once(child, 'close').then(([status]) => ({ status, output }));
    };
    const dependent = start('dependency', dependency, 1);
    const expires = performance.now() + 15_000;
    while (!await access(join(repo, 'pnpm-ready')).then(() => true, () => false)) {
      assert.ok(performance.now() < expires, 'the dependency writer should enter pnpm');
      await delay(20);
    }
    const source = start('source', clean, 2);
    try {
      while (!await access(join(repo, 'source-admissions')).then(() => true, () => false)) {
        assert.ok(performance.now() < expires, 'the source writer should prepare while the dependency grant is held');
        await delay(20);
      }
      assert.equal(await Promise.race([source, delay(400, 'waiting', { ref: false })]), 'waiting');
      assert.equal(git(['rev-parse', 'HEAD']), base);
      await access(join(repo, 'dependency-grant'));
    } finally {
      await write('pnpm-release', '');
      await Promise.all([source, dependent]);
    }
    const cleanResult = await source;
    assert.equal(cleanResult.status, 0, cleanResult.output);
    assert.match(cleanResult.output, /the packet changes no dependency input/u);
    assert.equal(git(['show', 'HEAD:notes.txt']), 'selected');
    await assert.rejects(access(join(repo, 'source-grant')), { code: 'ENOENT' });
    assert.equal((await readFile(join(repo, 'source-admissions'), 'utf8')).trim(), base);

    const dependencyResult = await dependent;
    assert.equal((await readFile(join(repo, 'dependency-admissions'), 'utf8')).trim(), base);
    const capturedDependencyInputs = '{"name":"server","dependencies":{"@fixture/exact":"1.0.0"}}\nlockfileVersion: "9.0"\n';
    const inputTrace = await readFile(calls, 'utf8');
    assert.equal(inputTrace, 'base\n' + capturedDependencyInputs);
    if (dependencySucceeds) {
      assert.equal(dependencyResult.status, 0, dependencyResult.output);
      assert.equal(git(['rev-parse', 'HEAD^']), dependency);
      assert.equal(git(['show', 'HEAD:apps/server/package.json']), capturedDependencyInputs.split('\n')[0]);
    } else {
      assert.equal(dependencyResult.status, COMMIT_GATE_EXIT.unavailable, dependencyResult.output);
      assert.match(dependencyResult.output, /ERR_PNPM_NO_OFFLINE_META/u);
      assert.equal(git(['rev-parse', 'HEAD']), clean);
    }
    assert.match(await readFile(join(repo, 'apps/server/package.json'), 'utf8'), /@fixture\/foreign/u);
    assert.equal(await readFile(join(repo, 'pnpm-lock.yaml'), 'utf8'), '# foreign lockfile\n');
  });
}


for (const overlap of [false, 'import', 'generator']) {
  test(`a prepared packet ${overlap === 'generator' ? 'waits for an older generator reader'
    : overlap ? 'waits for an older transitive importer' : 'publishes while an older disjoint packet prepares'}`,
    { skip: !hasFlock, timeout: 30_000 }, async t => {
      const { repo, git } = await writerFixture(t);
      const write = async (path, content, options) => {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(join(repo, path), content, options);
      };
      const input = 'packages/plugins/design/src/manifest.mjs';
      const leaf = 'packages/plugins/design/src/leaf.mjs';
      await write('package.json', '{"private":true,"type":"module"}');
      await write('apps/cli/package.json', '{"name":"fixture-cli"}');
      await write('packages/cli-common/package.json', '{"name":"@happier-dev/cli-common"}');
      await write('packages/cli-common/registerSourceRuntime.mjs', 'export {};');
      await write('packages/plugins/design/package.json', '{"name":"@happier-dev/plugins-design"}');
      await write(input, 'export const original = 0;\n');
      await write('packages/plugins/design/src/middle.mjs', "export { leaf } from './leaf.mjs';\n");
      await write(leaf, 'export const leaf = 0;\n');
      await write('notes.txt', 'base\n');
      const generator = 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts';
      const generatorSource = `
        import { access, writeFile } from 'node:fs/promises';
        import { join } from 'node:path';
        import { setTimeout as delay } from 'node:timers/promises';
        if (process.env.TEST_WRITER === 'oldest') {
          const fixture = process.env.TEST_REPO;
          await writeFile(join(fixture, 'oldest-check-started'), '');
          while (!await access(join(fixture, 'release')).then(() => true, () => false)) await delay(20);
        }
      `;
      await write(generator, generatorSource.trimEnd() + '\n');
      git('add', '.');
      git('commit', '-qm', 'manifest fixture');
      const base = git('rev-parse', 'HEAD');
      const packet = async (label, path, bytes) => {
        const env = { ...process.env, GIT_INDEX_FILE: join(repo, '.git', `${label}.index`) };
        const privateGit = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
        privateGit('read-tree', base);
        await write(path, bytes);
        privateGit('add', '--', path);
        const commit = privateGit('commit-tree', privateGit('write-tree'), '-p', base, '-m', label);
        await write(`${label}.patch`, privateGit('diff', '--binary', '--full-index', base, commit) + '\n');
        await write(`${label}.message`, label + '\n');
        return commit;
      };
      const oldest = await packet('oldest', input,
        "export const original = 0;\nexport { leaf as design } from './middle.mjs';\n");
      const later = overlap === 'generator' ? await packet('later', generator, generatorSource.trimEnd() + '\nexport {};\n')
        : overlap ? await packet('later', leaf, 'export const leaf = 1;\n')
        : await packet('later', 'notes.txt', 'published independently\n');
      await write('apps/stack/bin/hstack-exec', `#!/bin/sh
set -eu
while [ "$1" != -- ]; do shift; done; shift
"$@"
: > "$TEST_REPO/$TEST_WRITER-prepared"
`, { mode: 0o755 });
      const preparationHost = join(repo, 'preparation-host.mjs');
      await writeFile(preparationHost, `
        import fs from 'node:fs';
        import os from 'node:os';
        import { syncBuiltinESMExports } from 'node:module';
        const read = fs.readFileSync;
        fs.readFileSync = function(path, ...args) {
          if (path === '/proc/meminfo') return 'MemTotal: 67108864 kB\\nMemAvailable: 67108864 kB\\n';
          if (String(path).endsWith('/happier-jobs.slice/memory.high')
            || String(path).endsWith('/happier-jobs.slice/memory.max')) return 'max';
          return read.call(fs, path, ...args);
        };
        os.availableParallelism = () => 16;
        syncBuiltinESMExports();
      `);
      const ref = git('symbolic-ref', 'HEAD');
      const start = (label, candidate, arrival) => {
        const child = spawn(process.execPath, ['--import', preparationHost, gate, '--candidate=' + candidate, '--ref=' + ref,
          '--packet=' + join(repo, `${label}.patch`), '--message=' + join(repo, `${label}.message`)], {
          cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
            P03_CP_PREPARE_OFF_QUEUE: 'false', TEST_REPO: repo, TEST_WRITER: label },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
        t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
        return once(child, 'close').then(([status]) => ({ status, output }));
      };
      const waitFor = async (file, writer) => {
        const until = performance.now() + 10_000;
        while (!await access(join(repo, file)).then(() => true, () => false)) {
          const settled = await Promise.race([writer, delay(20, null)]);
          if (settled) assert.fail(settled.output);
          assert.ok(performance.now() < until, `${file} should be reached`);
        }
      };
      const first = start('oldest', oldest, 1);
      let second;
      try {
        await waitFor('oldest-check-started', first);
        second = start('later', later, 2);
        await waitFor('later-prepared', second);
        const published = await Promise.race([second, delay(1700, null, { ref: false })]);
        if (overlap) {
          assert.equal(published, null);
          assert.equal(git('rev-parse', 'HEAD'), base);
        } else {
          assert.ok(published, 'the disjoint packet should publish before releasing the oldest check');
          assert.equal(published.status, 0, published.output);
          assert.equal(git('show', 'HEAD:notes.txt'), 'published independently');
        }
      } finally {
        await write('release', '');
        await Promise.all([first, second]);
      }
      for (const result of [await first, await second]) assert.equal(result.status, 0, result.output);
      assert.equal(git('log', '-2', '--format=%s'), overlap ? 'later\noldest' : 'oldest\nlater');
    });
}

for (const [overlap, offQueue, breaksImport] of [[false, false], [true, false], [false, true], [true, true], [true, false, true]]) {
  test(breaksImport ? 'a transitive export removed after preparation is refused before publication' : offQueue && !overlap ? 'an off-queue packet publishes after a disjoint advance without rerunning import closure'
    : offQueue ? 'an off-queue transitive producer change reruns closure before reuse' : overlap
    ? 'an ordinary packet rechecks a transitive producer change at its FIFO turn'
    : 'unrelated ref advances during preparation do not send a frozen packet back through admission', { skip: !hasFlock }, async t => {
    const repo = await mkdtemp(join(tmpdir(), 'happier-moving-commit-gate-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const write = (name, contents, options) => writeFile(join(repo, name), contents, options);
    git('init', '--quiet');
    git('config', 'user.name', 'Commit Gate Fixture');
    git('config', 'user.email', 'commit-gate@example.invalid');
    await write('selected.mjs', 'export const selected = 0;\n');
    await write('middle.mjs', "export * from './leaf.mjs';\n");
    await write('leaf.mjs', 'export const leaf = 0;\n');
    for (const index of [1, 2, 3]) await write(`later-${index}.txt`, 'base\n');
    await write('unrelated.mjs', 'export const unrelated = 0;\n');
    git('add', '.');
    git('commit', '-qm', 'test: base');
    const base = git('rev-parse', 'HEAD');
    const ref = git('symbolic-ref', 'HEAD');
    const selected = "export { leaf as selected } from './middle.mjs';";
    await write('selected.mjs', selected + '\n');
    git('add', 'selected.mjs');
    const candidate = git('commit-tree', git('write-tree'), '-p', base, '-m', 'test: selected');
    const later = [];
    for (const index of [1, 2, 3]) {
      git('read-tree', base);
      const path = `later-${index}.txt`;
      await write(path, 'later\n');
      git('add', path);
      later.push(git('commit-tree', git('write-tree'), '-p', base, '-m', `test: later writer ${index}`));
    }
    git('read-tree', base);
    await write('selected.mjs', 'export const selected = 2; // other lane working bytes\n');
    await write('message', 'test: selected\n');
    for (const index of [1, 2, 3]) await write(`later-message-${index}`, `test: later writer ${index}\n`);
    await mkdir(join(repo, 'apps/stack/bin'), { recursive: true });
    await write('apps/stack/bin/hstack-exec', `#!/bin/sh
set -eu
while [ "$1" != -- ]; do shift; done; shift
if [ -n "\${TEST_LATER:-}" ]; then
  "$@"
  : > "later-prepared-$TEST_LATER"
  exit
fi
"$@"
if [ -f admissions ] && [ -n "$TEST_OVERLAP" ] && [ "$P03_CP_PREPARE_OFF_QUEUE" = true ]; then
  index=0
  for candidate in $TEST_PEERS; do
    index=$((index + 1))
    (
      TEST_LATER=$index HAPPIER_COMMIT_GATE_ARRIVED_AT=$((index + 1)) "$TEST_NODE" "$TEST_GATE" \
        --candidate="$candidate" --ref="$TEST_REF" --packet="$PWD/later-packet" --message="$PWD/later-message-$index"
      : > "later-published-$index"
    ) > "later-log-$index" 2>&1 &
    peer=$!
    while [ ! -f "later-prepared-$index" ]; do
      if ! kill -0 "$peer" 2>/dev/null; then cat "later-log-$index" >&2; exit 92; fi
      sleep 0.02
    done
  done
  # The exact preparation has already captured its parent. Keep its process open
  # to establish that publication can advance while this retry is still running.
  for attempt in $(seq 1 200); do
    if [ -f later-published-1 ] && [ -f later-published-2 ] && [ -f later-published-3 ]; then
      : > published-during-recheck
      break
    fi
    sleep 0.02
  done
fi
printf '%s\n' admitted >> admissions
if [ "$(wc -l < admissions)" -eq 1 ]; then
  for value in 1 2; do
    path=unrelated.mjs
    binding=unrelated
    if [ "$value" = 2 ] && [ -n "$TEST_OVERLAP" ] && [ -z "$TEST_BREAKS_IMPORT" ]; then path=leaf.mjs; binding=leaf; fi
    printf 'export const %s = %s;\n' "$binding" "$value" > "$path"
    export TEST_CHANGED_PATH="$path"
    GIT_INDEX_FILE="$PWD/.git/peer-index" flock -x .git/p03-commit-partial.lock sh -ec '
      git read-tree HEAD
      git add "$TEST_CHANGED_PATH"
      parent=$(git rev-parse HEAD)
      next=$(git commit-tree "$(git write-tree)" -p "$parent" -m "test: unrelated winner")
      git update-ref HEAD "$next" "$parent"
      printf "%s\n" "$next" >> winners
    '
  done
fi
  `, { mode: 0o755 });
    if (breaksImport) {
      // The writer is about to acquire flock, after seeing the two disjoint
      // publications. Publish one more commit at that exact system boundary.
      await mkdir(join(repo, 'bin'));
      await write('bin/flock', `#!/bin/sh
set -eu
if [ "$#" -eq 2 ] && [ "$1" = -x ] && [ "$2" = 3 ] && [ ! -f late-winner ]; then
  GIT_INDEX_FILE="$PWD/.git/late-index" "$TEST_FLOCK" -x .git/p03-commit-partial.lock sh -ec '
    git read-tree HEAD
    printf "export const renamed = 3;\\n" > leaf.mjs
    git add leaf.mjs
    parent=$(git rev-parse HEAD)
    next=$(git commit-tree "$(git write-tree)" -p "$parent" -m "test: late producer change")
    git update-ref HEAD "$next" "$parent"
    printf "%s\\n" "$next" > late-winner
  '
fi
exec "$TEST_FLOCK" "$@"
`, { mode: 0o755 });
    }
    const env = { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: '1', TEST_OVERLAP: overlap ? 'yes' : '',
      TEST_BREAKS_IMPORT: breaksImport ? 'yes' : '',
      ...(breaksImport && {
        TEST_FLOCK: execFileSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).trim(),
        PATH: join(repo, 'bin') + ':' + process.env.PATH,
      }),
      P03_CP_PREPARE_OFF_QUEUE: String(offQueue),
      TEST_NODE: process.execPath, TEST_GATE: gate, TEST_PEERS: later.join(' '), TEST_REF: ref };
    const child = spawn(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + ref,
      '--packet=' + join(repo, 'packet'), '--message=' + join(repo, 'message')], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const [status] = await once(child, 'close');
    const winners = (await readFile(join(repo, 'winners'), 'utf8')).trim().split('\n');
    assert.equal(winners.length, 2);
    if (breaksImport) {
      assert.equal(status, COMMIT_GATE_EXIT.refused, output);
      assert.match(output, /local import closure/u);
      assert.match(output, /leaf/u);
      assert.equal(git('rev-parse', 'HEAD'), (await readFile(join(repo, 'late-winner'), 'utf8')).trim());
      return;
    }
    assert.equal(status, 0, output);
    const hold = JSON.parse(/commit gate: lock held \d+ ms (.+)$/mu.exec(output)[1]).hold;
    if (!overlap) {
      t.diagnostic(`exclusive lock held ${hold.elapsedMs} ms (publication checks ${hold.recheckMs} ms)`);
      const fullCheck = output.indexOf('publication local import closure:');
      assert.ok(fullCheck === -1 || fullCheck < output.indexOf('ref lock acquisition'), output);
    }
    if (overlap && offQueue) {
      assert.equal(await access(join(repo, 'published-during-recheck')).then(() => true, () => false), true,
        'three disjoint packets published before the retry returned');
      assert.equal(git('rev-parse', 'HEAD~4'), winners[1]);
      assert.equal(git('log', '-4', '--reverse', '--format=%s'),
        'test: later writer 1\ntest: later writer 2\ntest: later writer 3\ntest: selected');
      assert.match(output, /reused preparation after disjoint ref advance/u);
      assert.equal(git('show', 'HEAD:leaf.mjs'), 'export const leaf = 2;');
    } else {
      assert.equal(git('rev-parse', 'HEAD^'), winners[1]);
      assert.equal(git('show', overlap ? 'HEAD:leaf.mjs' : 'HEAD:unrelated.mjs'),
        overlap ? 'export const leaf = 2;' : 'export const unrelated = 2;');
    }
    assert.equal(git('show', 'HEAD:selected.mjs'), selected);
    assert.match(await readFile(join(repo, 'selected.mjs'), 'utf8'), /other lane working bytes/u);
    if (offQueue || !overlap) assert.equal(output.match(/(?:publication )?local import closure:/gu)?.length, overlap ? 2 : 1, output);
    assert.equal(await readFile(join(repo, 'admissions'), 'utf8'), overlap ? 'admitted\nadmitted\n' : 'admitted\n');
  });
}

for (const producer of ['website catalog', 'SDK DTO']) {
  test('replays a conflicting generated ' + producer + ' on the exact parent and refuses unsafe results',
    { skip: !hasFlock }, async t => {
    const { repo, git } = await writerFixture(t);
    const dto = producer === 'SDK DTO';
    const output = dto ? 'packages/plugin-sdk/src/actions/dtos/example.generated.ts'
      : 'apps/website/src/r11/generated/actions-catalog.js';
    const inputs = dto ? 'packages/plugin-sdk/src' : 'apps/ui/sources/keyboard';
    const script = dto ? 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs'
      : 'apps/website/scripts/generate-actions-catalog.mjs';
    const write = async (path, contents, options) => {
      await mkdir(dirname(join(repo, path)), { recursive: true });
      await writeFile(join(repo, path), contents, options);
    };
    await write('apps/stack/bin/hstack-exec',
      '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done; shift\nexec "$@"\n', { mode: 0o755 });
    await write('package.json', '{}\n');
    await write('pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
    await write('apps/website/package.json', '{"name":"@fixture/website"}\n');
    await write('packages/cli-common/package.json', '{"name":"@happier-dev/cli-common"}\n');
    await write('packages/cli-common/registerSourceRuntime.mjs', 'export {};\n');
    await write('packages/protocol/scripts/generate-embedded-feature-policies.mjs', 'export async function writeEmbeddedFeaturePolicies() {}\n');
    await write(inputs + '/ours.json', '0\n');
    await write(inputs + '/theirs.json', '0\n');
    if (dto) {
      await write('packages/plugin-sdk/package.json', '{"name":"@happier-dev/plugin-sdk"}\n');
      await write('packages/plugin-sdk/scripts/apiSurfaceCli.mjs', 'export {};\n');
    }
    await write(output, 'export const entries = [0,0];\n');
    await write(script, `
      import { readFileSync, writeFileSync } from 'node:fs';
      const workspace = process.env.HAPPIER_STACK_REPO_DIR;
      const target = workspace + '/' + ${JSON.stringify(output)};
      const input = name => Number(readFileSync(workspace + '/' + ${JSON.stringify(inputs)} + '/' + name + '.json', 'utf8'));
      const bytes = 'export const entries = ' + JSON.stringify(['ours', 'theirs'].map(input)) + ';\\n';
      if (${dto} ? !process.argv.includes('--write') : process.argv.includes('--check')) {
        if (readFileSync(target, 'utf8') !== bytes) {
          console.error('Error: Stale generated website data: src/r11/generated/actions-catalog.js. Run \`pnpm run generate:actions\`.');
          process.exitCode = 1;
        }
      } else {
        if (process.env.FIXTURE_GENERATOR_FAILURE === '1') throw new Error('injected generator failure');
        if (process.env.FIXTURE_GENERATOR_UNEXPECTED === '1') writeFileSync(workspace + '/authored.mjs', 'export {};');
        writeFileSync(target, bytes);
      }
    `);
    git('add', '.');
    git('commit', '-qm', 'test: generator inputs');
    const base = git('rev-parse', 'HEAD');
    await write(inputs + '/ours.json', '1\n');
    await write(output, 'export const entries = [1,0];\n');
    git('add', '.');
    const candidate = git('commit-tree', git('write-tree'), '-p', base, '-m', 'test: first input');
    await write(inputs + '/ours.json', '0\n');
    await write(inputs + '/theirs.json', '1\n');
    await write(output, 'export const entries = [0,1];\n');
    git('add', '.');
    git('commit', '-qm', 'test: intervening input');
    const parent = git('rev-parse', 'HEAD');
    const patch = join(repo, '.git', 'packet');
    const msg = join(repo, '.git', 'message');
    await writeFile(patch, git('diff', '--binary', base, candidate) + '\n');
    await writeFile(msg, 'test: first input\n\nLane: fixture\n');
    const publish = (env = {}) => spawnSync(process.execPath, [gate, '--candidate=' + candidate, '--ref=refs/heads/main',
      '--packet=' + patch, '--message=' + msg], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } });
    for (const [mode, reason] of [['FAILURE', 'injected generator failure'], ['UNEXPECTED', 'generator wrote an unexpected path: authored.mjs']]) {
      const rejected = publish({ ['FIXTURE_GENERATOR_' + mode]: '1' });
      const combined = rejected.stderr + rejected.stdout;
      assert.equal(rejected.status, COMMIT_GATE_EXIT.unavailable, combined);
      assert.ok(combined.includes('generated output replay') && combined.includes(reason), combined);
      assert.equal(git('rev-parse', 'HEAD'), parent);
    }
    const accepted = publish();
    assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
    assert.equal(git('rev-parse', 'HEAD^'), parent);
    assert.equal(git('show', 'HEAD:' + output), 'export const entries = [1,1];');
    const message = git('log', '-1', '--format=%B');
    assert.ok(message.includes('Generated outputs regenerated:\n- ' + output), message);
    assert.ok(message.endsWith('Lane: fixture'), message);

    await write(inputs + '/ours.json', '2\n');
    git('commit', '-qam', 'test: conflict in authored input');
    const conflicting = git('rev-parse', 'HEAD');
    const refused = publish();
    assert.equal(refused.status, COMMIT_GATE_EXIT.unavailable, refused.stdout + refused.stderr);
    assert.ok((refused.stderr + refused.stdout).includes('patch conflicts in: ' + inputs + '/ours.json'));
    assert.equal(git('rev-parse', 'HEAD'), conflicting);
  });
}

test('each writer is timed from the head of its attempt and alerts without changing publication order',
  { skip: !hasFlock, timeout: 5000 }, async t => {
  const { git, start } = await writerFixture(t);
  const observed = [];
  let releaseFirst;
  let releaseSecond;
  let firstAlert;
  let secondAlert;
  const firstWaits = new Promise(resolve => { releaseFirst = resolve; });
  const secondWaits = new Promise(resolve => { releaseSecond = resolve; });
  const firstReported = new Promise(resolve => { firstAlert = resolve; });
  const secondReported = new Promise(resolve => { secondAlert = resolve; });
  const control = (lane, alert) => ({
    lane, headAlertMs: 40,
    onQueueHead: event => {
      observed.push(event);
      if (event.event === 'alert') alert(event);
    },
  });
  const first = start(1, () => firstWaits, control('first', firstAlert));
  const second = start(2, () => secondWaits, control('second', secondAlert));
  try {
    assert.equal((await Promise.race([firstReported, delay(1500)]) )?.lane, 'first');
    assert.deepEqual(observed.map(({ event, lane }) => [event, lane]), [['head', 'first'], ['alert', 'first']]);
    releaseFirst();
    assert.equal(await first, 1);
    const alert = await Promise.race([secondReported, delay(1500)]);
    assert.equal(alert?.lane, 'second');
    assert.ok(Date.parse(alert.timestamp) - Date.parse(alert.headAt) >= 40);
    assert.deepEqual(observed.filter(event => event.event === 'alert').map(event => event.lane), ['first', 'second']);
  } finally {
    releaseFirst();
    releaseSecond();
    await Promise.all([first, second]);
  }
  assert.equal(git('log', '-2', '--reverse', '--format=%s'), 'writer 1\nwriter 2');
});

for (const signal of ['SIGSTOP', 'SIGKILL']) test(`a live ticket tolerates a pause and recovers at its original arrival after ${signal}`,
  { skip: process.platform !== 'linux' || !hasFlock, timeout: 15_000 }, async t => {
    const { repo, git, start } = await writerFixture(t);
    const base = git('rev-parse', 'HEAD');
    const message = 'recover this exact packet';
    await writeFile(join(repo, 'packet.txt'), 'frozen bytes\n');
    git('add', '--', 'packet.txt');
    const candidate = git('commit-tree', git('write-tree'), '-p', base, '-m', message);
    await writeFile(join(repo, 'message'), message + '\n');
    await writeFile(join(repo, 'packet.patch'), git('diff', '--binary', base, candidate) + '\n');
    const ledger = join(repo, '.project/tmp/commit-tree-gate');
    await mkdir(ledger, { recursive: true });
    await writeFile(join(ledger, 'holds.jsonl'), JSON.stringify({ queue: { publicationLockWaitMs: 20 } }) + '\n');

    const lockFile = commitGateLockPath(repo);
    const guard = spawn('flock', ['-x', lockFile, 'sh', '-c', 'echo locked; read release'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const guardClosed = once(guard, 'close');
    await once(guard.stdout, 'data');
    let released = false;
    const release = async () => {
      if (!released) {
        released = true;
        guard.stdin.end('release\n');
      }
      await guardClosed;
    };
    const pauseRecorded = join(repo, 'publication-pause');
    const preload = join(repo, 'publication-load.mjs');
    // Simulate a live writer blocked in synchronous work immediately after
    // entering publication-wait. Only the fixture writer receives this preload.
    await writeFile(preload, `
      import childProcess from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const original = childProcess.spawn;
      childProcess.spawn = function(command, args, options) {
        const child = original(command, args, options);
        if (command === 'flock' && args.join(' ') === '-x 3' && process.argv.includes('--writer-attempt')) {
          writeFileSync(${JSON.stringify(pauseRecorded)}, String(process.pid));
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 160);
        }
        return child;
      };
      syncBuiltinESMExports();
    `);
    const arrival = Date.now() - 1000;
    const gateWriter = spawn(process.execPath, ['--import', preload, gate, '--candidate=' + candidate, '--ref=' + git('symbolic-ref', 'HEAD'),
      '--packet=' + join(repo, 'packet.patch'), '--message=' + join(repo, 'message')], {
      cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival), P03_CP_PREPARE_OFF_QUEUE: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [gateWriter.stdout, gateWriter.stderr]) stream.on('data', chunk => { output += chunk; });
    const done = once(gateWriter, 'close');
    const waitFor = async (probe, failure) => {
      const until = performance.now() + 5000;
      do {
        const value = await probe();
        if (value) return value;
        await delay(25);
      } while (performance.now() < until);
      assert.fail(failure + '\n' + output);
    };
    let stopped;
    let later;
    try {
      const queue = lockFile + '.writers';
      const readPulses = async () => {
        const dirs = await readdir(queue).catch(() => []);
        return await Promise.all(dirs.map(name =>
          readFile(join(queue, name, 'heartbeat'), 'utf8').then(JSON.parse, () => undefined)));
      };
      const original = await waitFor(async () => (await readPulses()).find(pulse => pulse?.stage === 'publication-wait'),
        'the blocked ticket must expose its live publication-wait heartbeat');
      assert.equal(original.arrival, arrival);
      assert.equal(original.candidate, candidate);
      assert.equal(original.namespace, await readlink('/proc/self/ns/pid'));
      assert.match(original.processInstance, /^linux-proc:\d+$/u);
      assert.equal(original.measuredMaximumMs, 20);
      assert.equal(original.intervalMs, 1000);
      assert.equal(original.expiryMs, 4000);
      assert.equal(await waitFor(async () => readFile(pauseRecorded, 'utf8').then(Number, () => undefined),
        'publication must exercise the controlled synchronous pause'), original.pid);
      const renewed = await waitFor(async () => (await readPulses()).find(pulse => pulse?.pid === original.pid
        && pulse.monotonicMs - original.monotonicMs >= original.measuredMaximumMs),
        'a live writer must continue to renew its heartbeat beyond the stage maximum');
      assert.doesNotMatch(output, /heartbeat expired|exited unexpectedly/u);
      later = start(arrival + 1);
      const laterPrefix = String(arrival + 1).padStart(16, '0') + '-';
      await waitFor(async () => (await readdir(queue)).some(name => name.startsWith(laterPrefix)),
        'the successor must already hold its ticket before recovery');
      stopped = original.pid;
      process.kill(stopped, signal);
      const event = signal === 'SIGSTOP' ? 'heartbeat expired' : 'exited unexpectedly';
      await waitFor(() => output.includes(event), 'the gate must report the lost holder');
      if (signal === 'SIGSTOP') {
        assert.ok(Number(process.hrtime.bigint() / 1_000_000n) - renewed.monotonicMs >= original.expiryMs);
      }
      await waitFor(async () => (await readPulses()).find(pulse => pulse?.stage === 'publication-wait'
        && pulse.pid !== stopped && pulse.arrival === arrival && pulse.candidate === candidate),
        'the verified frozen packet must reattach at its original arrival');
      await release();
      assert.equal((await done)[0], 0, output);
      await later;
      assert.equal(git('log', '-2', '--reverse', '--format=%s'), message + '\nwriter ' + (arrival + 1));
      assert.equal(git('show', 'HEAD^:packet.txt'), 'frozen bytes');
      assert.equal((output.match(/^COMMITTED /gmu) ?? []).length, 1, output);
      stopped = undefined;
    } finally {
      if (stopped && signal === 'SIGSTOP') {
        try { process.kill(stopped, 'SIGCONT'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
      await release();
      if (gateWriter.exitCode === null && gateWriter.signalCode === null) gateWriter.kill();
      await Promise.allSettled([done, later]);
    }
  });

test('a stale publisher keeps the ref update it already made and completes the frozen packet once',
  { skip: process.platform !== 'linux' || !hasFlock, timeout: 15_000 }, async t => {
    const { repo, git } = await writerFixture(t);
    const base = git('rev-parse', 'HEAD');
    const subject = 'recover after the successful ref update';
    const patch = join(repo, 'packet.patch');
    const message = join(repo, 'message.txt');
    const preload = join(repo, 'stop-after-update.mjs');
    await writeFile(join(repo, 'committed.txt'), 'already published\n');
    git('add', '--', 'committed.txt');
    const candidate = git('commit-tree', git('write-tree'), '-p', base, '-m', subject);
    await writeFile(patch, git('diff', '--binary', base, candidate) + '\n');
    await writeFile(message, subject + '\n');
    const ledger = join(repo, '.project/tmp/commit-tree-gate');
    await mkdir(ledger, { recursive: true });
    await writeFile(join(ledger, 'holds.jsonl'), JSON.stringify({ hold: { elapsedMs: 1800 } }) + '\n');
    // Suspend the gate's fixture worker immediately after Git updates the ref.
    await writeFile(preload, `
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const exec = childProcess.execFileSync;
      childProcess.execFileSync = function(command, args, options) {
        const result = exec(command, args, options);
        if (command === 'git' && args[0] === 'update-ref' && args[1] === '-m'
          && process.argv.includes('--writer-attempt')) process.kill(process.pid, 'SIGSTOP');
        return result;
      };
      syncBuiltinESMExports();
    `);
    const supervisor = spawn(process.execPath, ['--import', preload, gate, '--candidate=' + candidate,
      '--ref=' + git('symbolic-ref', 'HEAD'), '--packet=' + patch, '--message=' + message], {
      cwd: repo, env: { ...process.env, P03_CP_PREPARE_OFF_QUEUE: 'false' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [supervisor.stdout, supervisor.stderr]) stream.on('data', chunk => { output += chunk; });
    const done = once(supervisor, 'close');
    t.after(async () => {
      if (supervisor.exitCode === null && supervisor.signalCode === null) supervisor.kill('SIGKILL');
      await done;
    });
    assert.equal((await done)[0], 0, output);
    assert.match(output, /heartbeat expired.+publication/u);
    assert.equal((output.match(/^COMMITTED /gmu) ?? []).length, 1, output);
    assert.equal(git('rev-list', '--count', base + '..HEAD'), '1');
    assert.equal(git('show', 'HEAD:committed.txt'), 'already published');
  });

for (const alreadyQueued of [false, true]) test(alreadyQueued
  ? 'a queued successor recovers its dead predecessor before taking the turn'
  : 'a later admission recovers a dead supervisor from Git-owned custody after temporary files disappear',
  { skip: process.platform !== 'linux' || !hasFlock, timeout: 20_000 }, async t => {
    const { repo, git } = await writerFixture(t);
    const baseline = Array.from({ length: 30 }, (_, index) => 'baseline line ' + index);
    await writeFile(join(repo, 'shared.txt'), baseline.join('\n') + '\n');
    git('add', '--', 'shared.txt');
    git('commit', '-qm', 'shared packet base');
    const base = git('rev-parse', 'HEAD');
    const lockFile = commitGateLockPath(repo);
    const queue = lockFile + '.writers';
    const transient = join(repo, 'transient');
    await mkdir(transient);
    const startPacket = async (name, arrival, directory = repo) => {
      const file = 'shared.txt';
      const lines = [...baseline];
      const line = { first: 1, second: 13, third: 26 }[name];
      lines[line] = name + ' frozen bytes';
      await writeFile(join(repo, file), lines.join('\n') + '\n');
      const blob = git('hash-object', '-w', file);
      git('read-tree', base);
      git('update-index', '--add', '--cacheinfo', '100644', blob, file);
      const candidate = git('commit-tree', git('write-tree'), '-p', base, '-m', name);
      const patch = join(directory, name + '.patch');
      const message = join(directory, name + '.msg');
      await writeFile(patch, git('diff', '--binary', base, candidate) + '\n');
      await writeFile(message, name + '\n');
      const child = spawn(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + git('symbolic-ref', 'HEAD'),
        '--packet=' + patch, '--message=' + message], {
        cwd: repo, env: { ...process.env, TMPDIR: directory, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
          P03_CP_PREPARE_OFF_QUEUE: 'false' }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const done = once(child, 'close');
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await done;
      });
      return { child, done, candidate, output: () => output };
    };
    const guard = spawn('flock', ['-x', lockFile, 'sh', '-c', 'echo locked; read release'],
      { stdio: ['pipe', 'pipe', 'inherit'] });
    const guardDone = once(guard, 'close');
    t.after(async () => { guard.stdin.end(); await guardDone; });
    await once(guard.stdout, 'data');
    const waitForPulse = async predicate => {
      const deadline = performance.now() + 7000;
      do {
        for (const dir of await readdir(queue).catch(() => [])) {
          const pulse = await readFile(join(queue, dir, 'heartbeat'), 'utf8').then(JSON.parse, () => undefined);
          if (predicate(pulse)) return pulse;
        }
        await delay(25);
      } while (performance.now() < deadline);
    };
    const first = await startPacket('first', 1, transient);
    const original = await waitForPulse(pulse => pulse?.candidate === first.candidate && pulse.stage === 'publication-wait');
    assert.ok(original, first.output());
    let second;
    let third;
    if (alreadyQueued) {
      second = await startPacket('second', 2);
      assert.ok(await waitForPulse(pulse => pulse?.candidate === second.candidate && pulse.stage === 'fifo'), second.output());
    }
    first.child.kill('SIGKILL');
    await first.done;
    await rm(transient, { recursive: true, force: true });
    if (!alreadyQueued) {
      // The restarted controller can discover the request even if the old queue ticket is already gone.
      await rm(queue, { recursive: true, force: true });
      second = await startPacket('second', 2);
      third = await startPacket('third', 3);
    }
    const restored = await waitForPulse(pulse => pulse?.stage === 'publication-wait' && pulse.pid !== original.pid);
    third ??= await startPacket('third', 3);
    guard.stdin.end('release\n');
    await guardDone;
    assert.equal(restored?.candidate, first.candidate, 'admission must re-execute the dead writer before its successor');
    assert.equal(restored.arrival, original.arrival);
    assert.notEqual(restored.pid, original.pid);
    assert.equal((await second.done)[0], 0, second.output());
    assert.equal((await third.done)[0], 0, third.output());
    const [recovered, ...successors] = git('log', '-3', '--reverse', '--format=%s').split('\n');
    assert.equal(recovered, 'first');
    assert.deepEqual(successors.sort(), ['second', 'third']);
    const shared = git('show', 'HEAD:shared.txt').split('\n');
    assert.equal(shared[1], 'first frozen bytes');
    assert.equal(shared[13], 'second frozen bytes');
    assert.equal(shared[26], 'third frozen bytes');
    assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/happier/commit-gate'), '');
  });
