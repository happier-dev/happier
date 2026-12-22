import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withJsonOwnerFileLock } from '../../apps/stack/scripts/utils/proc/jsonOwnerFileLock.mjs';
import { acquireCommitPreparation, commitGateLockPath, withCommitPreparation, projectionInspectionConcurrency, reserveRenderReplay } from './commitWriterLock.mjs';

test('preparation cleanup failure preserves the publication result and original refusal', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-release-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const dir = commitGateLockPath(repo) + '.prepare';
  const warnings = t.mock.method(console, 'error', () => {});
  const obstructRelease = () => {
    const marker = join(dir, readdirSync(dir).find(name => name.startsWith('active-')));
    rmSync(marker);
    mkdirSync(marker);
    return marker;
  };
  let marker;
  const published = await withCommitPreparation({ repo }, async () => {
    marker = obstructRelease();
    return { commit: 'published' };
  });
  assert.equal(published.commit, 'published');
  rmSync(marker, { recursive: true });
  const refusal = new Error('publication refused');
  await assert.rejects(withCommitPreparation({ repo }, async () => {
    obstructRelease();
    throw refusal;
  }), error => error === refusal);
  assert.equal(warnings.mock.callCount(), 2);
});

test('publication expands isolated inspectors only with both process and shared headroom', () => {
  const capacity = (cpus, sharedGiB, availableGiB) => projectionInspectionConcurrency({
    cpus, availableBytes: availableGiB * 1024 ** 3,
    readMemory: () => ({ availableMemoryKiB: sharedGiB * 1024 ** 2 }),
  });
  assert.equal(capacity(32, 24, 8), 4);
  assert.equal(capacity(32, 20, 8), 3);
  assert.equal(capacity(32, 24, 3), 1);
  assert.equal(capacity(32, 0, 8), 1);
  assert.equal(capacity(8, 24, 8), 2);
  assert.equal(capacity(1, NaN, 8), 1);
  assert.equal(capacity(32, 24, NaN), 2);
  assert.equal(projectionInspectionConcurrency({
    cpus: 32, availableBytes: 8 * 1024 ** 3, readMemory() { throw new Error('host measurement unavailable'); },
  }), 2);
});

test('publication preparation admits four packets and grants the next seat in arrival order', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-preparation-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const entered = [];
  const active = Array.from({ length: 6 }, () => Promise.withResolvers());
  const waiting = Array.from({ length: 6 }, () => Promise.withResolvers());
  const release = Array.from({ length: 6 }, () => Promise.withResolvers());
  const launch = id => withCommitPreparation({ repo, onWait: waiting[id].resolve }, async () => {
    entered.push(id);
    active[id].resolve();
    await release[id].promise;
  });
  const holders = Array.from({ length: 4 }, (_, id) => launch(id));
  await Promise.all(active.slice(0, 4).map(phase => phase.promise));
  const fifth = launch(4);
  const sixth = launch(5);
  try {
    assert.equal(await Promise.race([active[4].promise.then(() => 'entered'), waiting[4].promise.then(() => 'queued')]), 'queued');
    assert.equal(await Promise.race([active[5].promise.then(() => 'entered'), waiting[5].promise.then(() => 'queued')]), 'queued');
    assert.deepEqual(entered, [0, 1, 2, 3]);
    release[1].resolve();
    await active[4].promise;
    assert.deepEqual(entered, [0, 1, 2, 3, 4]);
    release[4].resolve();
    await active[5].promise;
    assert.deepEqual(entered, [0, 1, 2, 3, 4, 5]);
  } finally {
    release.forEach(phase => phase.resolve());
    await Promise.all([...holders, fifth, sixth]);
  }
});

test('a scoped repair with explicit priority takes the full render turn ahead of ordinary waiters', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-repair-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const release = await acquireCommitPreparation({ repo, render: true });
  const other = await acquireCommitPreparation({ repo, render: true });
  const borrowed = Promise.withResolvers();
  const finishBorrower = Promise.withResolvers();
  const borrower = withCommitPreparation({ repo, render: true, scoped: true }, async usesQuickSeat => {
    borrowed.resolve(usesQuickSeat);
    await finishBorrower.promise;
  });
  const order = [];
  const runs = [];
  try {
    assert.equal(await Promise.race([borrowed.promise, borrower]), true);
    for (const name of ['head', 'ordinary', 'repair']) {
      const waiting = Promise.withResolvers();
      const run = withCommitPreparation({
        repo, render: true, scoped: name === 'repair', queueFirst: name === 'repair', onWait: waiting.resolve,
      }, async () => { order.push(name); });
      runs.push(run);
      await Promise.race([waiting.promise, run]);
    }
    assert.deepEqual(order, []);
    release();
    await Promise.all(runs.slice(0, 2));
    finishBorrower.resolve();
    await Promise.all(runs);
    assert.deepEqual(order, ['head', 'repair', 'ordinary']);
  } finally {
    finishBorrower.resolve();
    release();
    other();
    await Promise.all([borrower, ...runs]);
  }
});

test('explicit priority takes the next quick turn after the existing head', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-quick-priority-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const holders = [];
  const runs = [];
  const order = [];
  try {
    for (;;) {
      const release = await acquireCommitPreparation({ repo, render: false, wait: false });
      if (!release) break;
      holders.push(release);
    }
    for (const name of ['head', 'ordinary', 'repair']) {
      const waiting = Promise.withResolvers();
      const run = withCommitPreparation({
        repo, render: false, queueFirst: name === 'repair', onWait: waiting.resolve,
      }, async () => { order.push(name); });
      runs.push(run);
      await Promise.race([waiting.promise, run]);
    }
    assert.deepEqual(order, []);
    holders.pop()();
    await Promise.all(runs);
    assert.deepEqual(order, ['head', 'repair', 'ordinary']);
  } finally {
    for (const release of holders) release();
    await Promise.allSettled(runs);
  }
});

test('the first corrected packet keeps its refused queue rank across an empty waiters queue', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-refusal-rank-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const refused = { gate: { verdict: 'refused', check: 'stale_base', findings: ['patch conflicts'] } };
  const packet = { lane: 'FIXTURE', subject: 'fix: correct the patch', paths: ['src/change.txt'], revision: 'original' };
  const order = [];
  const all = [];
  const launch = (label, identity, result) => {
    const entered = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const release = Promise.withResolvers();
    const task = withCommitPreparation({
      repo, render: true, packet: identity, onWait: waiting.resolve,
    }, async () => {
      order.push(label);
      entered.resolve(label);
      await release.promise;
      return result;
    });
    all.push({ task, release: release.resolve });
    return { task, entered: entered.promise, waiting: waiting.promise, release: release.resolve };
  };

  const incumbent = launch('incumbent');
  const predecessor = launch('predecessor');
  try {
    await Promise.all([incumbent.entered, predecessor.entered]);
    const original = launch('original', packet, refused);
    await original.waiting;
    predecessor.release();
    await original.entered;
    original.release();
    assert.equal(await original.task, refused);

    // Empty the waiters queue before the three newer arrivals. Keep both
    // render seats occupied so the head waiter has not received a seat.
    const refill = launch('refill');
    await refill.entered;
    const newer = [];
    for (const label of ['first newer', 'second newer', 'third newer']) {
      const arrival = launch(label);
      await arrival.waiting;
      newer.push(arrival);
    }
    const different = launch('different packet', { ...packet, paths: ['src/other.txt'] });
    await different.waiting;
    const corrected = launch('first correction', { ...packet, revision: 'corrected' }, refused);
    await corrected.waiting;
    assert.deepEqual(order, ['incumbent', 'predecessor', 'original', 'refill']);
    refill.release();
    const next = await Promise.race([...newer, different, corrected].map(arrival => arrival.entered));
    assert.equal(next, 'first correction', 'rank must precede even the newer head waiting for a seat');
    corrected.release();
    assert.equal(await corrected.task, refused);

    const repeated = launch('second correction', { ...packet, revision: 'corrected again' });
    await repeated.waiting;
    const pending = [...newer, different, repeated];
    for (const label of ['first newer', 'second newer', 'third newer', 'different packet', 'second correction']) {
      const next = await Promise.race(pending.map(arrival => arrival.entered));
      assert.equal(next, label);
      pending.shift().release();
    }
    assert.deepEqual(order.slice(4), [
      'first correction', 'first newer', 'second newer', 'third newer', 'different packet', 'second correction',
    ]);
  } finally {
    for (const arrival of all) arrival.release();
    await Promise.all(all.map(arrival => arrival.task));
  }
});

test('two blocked renders leave sixteen preparation seats for packets without a render', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-preparation-classes-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const release = Promise.withResolvers();
  const launch = render => {
    const entered = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const run = withCommitPreparation({ repo, render, onWait: () => waiting.resolve('queued') }, async () => {
      entered.resolve('entered');
      await release.promise;
    });
    return { entered: entered.promise, initial: Promise.race([entered.promise, waiting.promise]), run };
  };
  const renders = [launch(true), launch(true)];
  const pending = [];
  try {
    await Promise.all(renders.map(slot => slot.entered));
    pending.push(launch(true));
    assert.equal(await pending[0].initial, 'queued');
    for (let index = 0; index < 16; index++) {
      const slot = launch(false);
      pending.push(slot);
      assert.equal(await slot.initial, 'entered', `quick packet ${index + 1}`);
    }
    const seventeenth = launch(false);
    pending.push(seventeenth);
    assert.equal(await seventeenth.initial, 'queued');
  } finally {
    release.resolve();
    await Promise.all([...renders, ...pending].map(slot => slot.run));
  }
});

test('a scoped packet borrows when the full FIFO owns the opening between render holders', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-handoff-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const dir = commitGateLockPath(repo) + '.prepare';
  const first = Promise.withResolvers();
  let packet;
  const initial = await withJsonOwnerFileLock(async () => {
    packet = withCommitPreparation({ repo, render: true, scoped: true, onWait: () => first.resolve('queued') },
      async borrowed => { first.resolve('entered'); return borrowed; });
    return first.promise;
  }, { lockPath: join(dir, 'admission.lock') });
  const borrowed = await packet;
  assert.equal(initial, 'entered');
  assert.equal(borrowed, true);
});

test('a bundled replay drains scoped borrowers without occupying quick seats', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-replay-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const release = await acquireCommitPreparation({ repo, render: true });
  const finish = reserveRenderReplay(repo, { bundled: true });
  const first = Promise.withResolvers();
  const scoped = withCommitPreparation({ repo, render: true, scoped: true, pluginEdit: true, onWait: () => first.resolve('queued') },
    async borrowed => { first.resolve('entered'); return borrowed; });
  try {
    assert.equal(await first.promise, 'queued');
    assert.equal(await withCommitPreparation({ repo, render: true, scoped: true }, async borrowed => borrowed), true);
    await withCommitPreparation({ repo, render: false }, () => withCommitPreparation({ repo, render: false },
      () => assert.equal(readdirSync(commitGateLockPath(repo) + '.prepare').filter(name => name.endsWith('-0')).length, 2)));
  } finally {
    finish();
    release();
  }
  assert.equal(await scoped, true);
});

test('one scoped render can progress behind two full renders without blocking a non-render packet', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-scoped-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const jobs = [];
  function launch(render, scoped = false) {
    const entered = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const release = Promise.withResolvers();
    let notices = 0;
    const run = withCommitPreparation({ repo, render, scoped, onWait: () => {
      notices++;
      waiting.resolve('queued');
    } }, async () => {
      entered.resolve('entered');
      await release.promise;
    });
    const job = { notices: () => notices, first: Promise.race([entered.promise, waiting.promise]), entered: entered.promise, release, run };
    jobs.push(job);
    return job;
  }
  try {
    await Promise.all([launch(true).entered, launch(true).entered]);
    const first = launch(true, true);
    assert.equal(await first.first, 'entered');
    const next = launch(true, true);
    assert.equal(await next.first, 'queued');
    const quick = Array.from({ length: 15 }, () => launch(false));
    await Promise.all(quick.map(job => job.entered));
    const earlier = launch(false);
    assert.equal(await earlier.first, 'queued');
    first.release.resolve();
    await earlier.entered;
    // Keep every quick seat occupied until the scoped borrower is waiting
    // inside quick admission as well as having waited on the scoped lock.
    const dir = commitGateLockPath(repo) + '.prepare';
    const waiters = join(dir, 'quick-admission.lock.waiters');
    if (!existsSync(waiters) || !readdirSync(waiters).some(name => name.startsWith('exclusive-'))) {
      const borrowed = Promise.withResolvers();
      const link = fs.linkSync;
      const hook = t.mock.method(fs, 'linkSync', (from, to) => {
        link(from, to);
        if (String(to).startsWith(join(waiters, 'exclusive-'))) borrowed.resolve();
      });
      syncBuiltinESMExports();
      try {
        await borrowed.promise;
      } finally {
        hook.mock.restore();
        syncBuiltinESMExports();
      }
    }
    quick[0].release.resolve();
    await next.entered;
    assert.equal(next.notices(), 1, 'a scoped packet reports the same wait once across both admission locks');
  } finally {
    jobs.forEach(job => job.release.resolve());
    await Promise.all(jobs.map(job => job.run));
  }
});

test('legacy render holders cannot occupy reserved seats during upgrade', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-preparation-legacy-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const release = Promise.withResolvers();
  const legacy = Array.from({ length: 4 }, () => {
    const entered = Promise.withResolvers();
    const run = withCommitPreparation({ repo }, async () => {
      entered.resolve();
      await release.promise;
    });
    return { entered: entered.promise, run };
  });
  await Promise.all(legacy.map(slot => slot.entered));
  const result = Promise.withResolvers();
  const quick = withCommitPreparation({ repo, render: false, onWait: () => result.resolve('queued') },
    () => result.resolve('entered'));
  try {
    assert.equal(await result.promise, 'entered');
  } finally {
    release.resolve();
    await Promise.all([...legacy.map(slot => slot.run), quick]);
  }
});

test('closed cutover refuses new preparations and replay preserves full FIFO despite scoped eligibility', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-cutover-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const lock = commitGateLockPath(repo);
  const marker = lock + '.cutover';
  const env = process.env.HAPPIER_COMMIT_REPLAY;
  t.after(() => {
    if (env === undefined) delete process.env.HAPPIER_COMMIT_REPLAY;
    else process.env.HAPPIER_COMMIT_REPLAY = env;
  });
  const releases = [];
  t.after(() => releases.splice(0).forEach(release => release()));
  for (let i = 0; i < 2; i++) releases.push(await acquireCommitPreparation({ repo, render: true }));
  let replay;
  try {
    fs.writeFileSync(marker, '123');
    delete process.env.HAPPIER_COMMIT_REPLAY;
    const refusal = { code: 'publication_intake_closed', cutover: '123' };
    await assert.rejects(withCommitPreparation({ repo, render: false }, async () => {}), refusal);
    process.env.HAPPIER_COMMIT_REPLAY = `${process.ppid}:122:admission`;
    await assert.rejects(withCommitPreparation({ repo, render: true, scoped: true }, async () => {}), refusal);
    // A rolling follow-up inherits the environment but has a different parent.
    process.env.HAPPIER_COMMIT_REPLAY = `${process.pid}:123:admission`;
    await assert.rejects(withCommitPreparation({ repo, render: false }, async () => {}), refusal);
    process.env.HAPPIER_COMMIT_REPLAY = `${process.ppid}:123:admission`;
    const initial = Promise.withResolvers();
    replay = withCommitPreparation({ repo, render: true, scoped: true, onWait: () => initial.resolve('queued') },
      async borrowed => { initial.resolve('entered'); return Boolean(borrowed); });
    assert.equal(await initial.promise, 'queued');
  } finally {
    releases.splice(0).forEach(release => release());
  }
  assert.equal(await replay, false);
  rmSync(marker);
  delete process.env.HAPPIER_COMMIT_REPLAY;
  assert.equal(await withCommitPreparation({ repo, render: false }, async () => 'open'), 'open');
});
